import dns from "node:dns";
import fs from "node:fs";
import http from "node:http";
import net from "node:net";
import path from "node:path";
import dotenv from "dotenv";
import { getClerkPublicConfig, verifyAdminRequest } from "./clerkAuth";
import { ADMIN_ONLY_TOOL_NAMES, ChatTurnMessage, runGeminiMcpAgent } from "./geminiAgent";
import { GraftMcpClient } from "./mcpClient";

dns.setDefaultResultOrder("ipv4first");
net.setDefaultAutoSelectFamily(false);

dotenv.config({ path: path.resolve(__dirname, "../../.env") });

const MCP_URL = (process.env.GRAFTCODE_MCP_URL || "http://localhost:8080/mcp").trim();
const PORT = Number(process.env.PORT || process.env.AGENT_UI_PORT || 3000);
const PUBLIC_DIR = path.resolve(__dirname, "../public");
const CLERK_DIST_DIR = path.resolve(__dirname, "../node_modules/@clerk/clerk-js/dist");

const mcpClient = new GraftMcpClient(MCP_URL);

const MIME_TYPES: Record<string, string> = {
  ".html": "text/html; charset=utf-8",
  ".css": "text/css; charset=utf-8",
  ".js": "application/javascript; charset=utf-8",
  ".json": "application/json; charset=utf-8",
  ".svg": "image/svg+xml",
  ".map": "application/json; charset=utf-8",
};

function sendJson(res: http.ServerResponse, status: number, payload: unknown): void {
  res.writeHead(status, { "Content-Type": "application/json; charset=utf-8" });
  res.end(JSON.stringify(payload));
}

function sortTicketsRecentFirst(tickets: unknown): unknown {
  if (!Array.isArray(tickets)) return tickets;
  return [...tickets].sort((a: Record<string, unknown>, b: Record<string, unknown>) => {
    const timeA = a.createdAtIso ? new Date(String(a.createdAtIso)).getTime() : 0;
    const timeB = b.createdAtIso ? new Date(String(b.createdAtIso)).getTime() : 0;
    if (timeB !== timeA) return timeB - timeA;
    const numA = parseInt(String(a.id || "").replace(/\D/g, ""), 10) || 0;
    const numB = parseInt(String(b.id || "").replace(/\D/g, ""), 10) || 0;
    return numB - numA;
  });
}

async function readJsonBody(req: http.IncomingMessage): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  for await (const chunk of req) {
    chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk));
  }
  const raw = Buffer.concat(chunks).toString("utf8").trim();
  if (!raw) return {};
  return JSON.parse(raw) as Record<string, unknown>;
}

function serveFileFromDir(baseDir: string, relPath: string, res: http.ServerResponse): void {
  const resolved = path.resolve(baseDir, `.${relPath}`);
  if (!resolved.startsWith(baseDir) || !fs.existsSync(resolved) || fs.statSync(resolved).isDirectory()) {
    sendJson(res, 404, { error: "Not found" });
    return;
  }
  const ext = path.extname(resolved);
  res.writeHead(200, { "Content-Type": MIME_TYPES[ext] || "application/octet-stream" });
  fs.createReadStream(resolved).pipe(res);
}

const server = http.createServer(async (req, res) => {
  const reqUrl = new URL(req.url || "/", `http://${req.headers.host || "localhost"}`);
  const pathname = reqUrl.pathname;

  try {
    // Public auth config for Clerk browser SDK
    if (req.method === "GET" && pathname === "/api/auth/config") {
      sendJson(res, 200, getClerkPublicConfig());
      return;
    }

    // Serve local @clerk/clerk-js browser bundle & chunks
    if (req.method === "GET" && pathname.startsWith("/vendor/clerk/")) {
      const rel = pathname.slice("/vendor/clerk".length);
      serveFileFromDir(CLERK_DIST_DIR, rel, res);
      return;
    }

    // Public Operator Command Deck health & state
    if (req.method === "GET" && pathname === "/api/health") {
      try {
        const tools = await mcpClient.listTools();
        sendJson(res, 200, {
          ok: true,
          mcpConnected: true,
          mcpUrl: MCP_URL,
          geminiConfigured: Boolean((process.env.GEMINI_API_KEY || "").trim()),
          geminiModel: (process.env.GEMINI_MODEL || "gemini-3.8-flash").trim(),
          ...getClerkPublicConfig(),
          tools,
        });
      } catch (err) {
        sendJson(res, 200, {
          ok: false,
          mcpConnected: false,
          mcpUrl: MCP_URL,
          geminiConfigured: Boolean((process.env.GEMINI_API_KEY || "").trim()),
          geminiModel: (process.env.GEMINI_MODEL || "gemini-3.8-flash").trim(),
          ...getClerkPublicConfig(),
          tools: [],
          error: err instanceof Error ? err.message : String(err),
        });
      }
      return;
    }

    if (req.method === "GET" && pathname === "/api/state") {
      const statusFilter = reqUrl.searchParams.get("status") || "all";
      const severityFilter = reqUrl.searchParams.get("severity") || "all";

      const [metricsTrace, ticketsTrace, slaTrace, engineersTrace] = await Promise.all([
        mcpClient.callTool("getOpsDashboardMetrics", {}),
        mcpClient.callTool("listTickets", { statusFilter, severityFilter }),
        mcpClient.callTool("checkSlaBreaches", {}),
        mcpClient.callTool("listOnCallEngineers", {}),
      ]);

      sendJson(res, 200, {
        ok: metricsTrace.ok && ticketsTrace.ok && slaTrace.ok && engineersTrace.ok,
        metrics: metricsTrace.result,
        tickets: sortTicketsRecentFirst(ticketsTrace.result),
        slaReport: slaTrace.result,
        engineers: engineersTrace.result,
        traces: [metricsTrace, ticketsTrace, slaTrace, engineersTrace],
      });
      return;
    }

    if (req.method === "GET" && pathname.startsWith("/api/tickets/")) {
      const ticketId = decodeURIComponent(pathname.slice("/api/tickets/".length));
      const trace = await mcpClient.callTool("getTicketDetails", { ticketId });
      sendJson(res, trace.ok ? 200 : 404, { ok: trace.ok, detail: trace.result, trace, error: trace.error });
      return;
    }

    if (req.method === "POST" && pathname === "/api/mcp/call") {
      const body = await readJsonBody(req);
      const toolName = String(body.toolName || "").trim();
      const args = (body.args && typeof body.args === "object" ? body.args : {}) as Record<string, unknown>;
      if (!toolName) {
        sendJson(res, 400, { ok: false, error: "toolName is required" });
        return;
      }

      // Security / RBAC check: Status modification tools are restricted to authenticated admins
      if (ADMIN_ONLY_TOOL_NAMES.has(toolName)) {
        const auth = await verifyAdminRequest(req);
        if (!auth.ok) {
          sendJson(res, 403, {
            ok: false,
            error: `Access Denied: Tool '${toolName}' modifies ticket status and is restricted to authenticated Administrators. Please log in at /admin to perform this action.`,
          });
          return;
        }
      }

      const trace = await mcpClient.callTool(toolName, args);
      sendJson(res, trace.ok ? 200 : 500, { ok: trace.ok, trace });
      return;
    }

    if (req.method === "POST" && pathname === "/api/chat") {
      const body = await readJsonBody(req);
      const message = String(body.message || "").trim();
      const history = Array.isArray(body.history) ? (body.history as ChatTurnMessage[]) : [];
      if (!message) {
        sendJson(res, 400, { ok: false, error: "message is required" });
        return;
      }
      const result = await runGeminiMcpAgent(mcpClient, message, history);
      sendJson(res, 200, { ok: true, ...result });
      return;
    }

    // Clerk-authenticated Admin Dashboard API (/api/admin/*)
    if (pathname.startsWith("/api/admin/")) {
      const auth = await verifyAdminRequest(req);
      if (!auth.ok) {
        sendJson(res, auth.status, { ok: false, error: auth.error });
        return;
      }

      if (req.method === "GET" && pathname === "/api/admin/overview") {
        const [metricsTrace, ticketsTrace, slaTrace, engineersTrace, auditTrace] = await Promise.all([
          mcpClient.callTool("getOpsDashboardMetrics", {}),
          mcpClient.callTool("listTickets", { statusFilter: "all", severityFilter: "all" }),
          mcpClient.callTool("checkSlaBreaches", {}),
          mcpClient.callTool("listOnCallEngineers", {}),
          mcpClient.callTool("listAuditEvents", { limit: "60" }),
        ]);

        sendJson(res, 200, {
          ok: metricsTrace.ok && ticketsTrace.ok && slaTrace.ok && engineersTrace.ok,
          admin: auth.admin,
          metrics: metricsTrace.result,
          tickets: sortTicketsRecentFirst(ticketsTrace.result),
          slaReport: slaTrace.result,
          engineers: engineersTrace.result,
          auditEvents: auditTrace.result || [],
          traces: [metricsTrace, ticketsTrace, slaTrace, engineersTrace, auditTrace],
        });
        return;
      }

      if (req.method === "POST" && pathname === "/api/admin/tickets") {
        const body = await readJsonBody(req);
        const trace = await mcpClient.callTool("createTicket", {
          title: String(body.title || ""),
          description: String(body.description || ""),
          reporterEmail: String(body.reporterEmail || auth.admin.email || "admin@ops.local"),
          serviceName: String(body.serviceName || ""),
          requestedSeverity: String(body.requestedSeverity || "P2"),
        });
        sendJson(res, trace.ok ? 201 : 400, { ok: trace.ok, ticket: trace.result, trace, error: trace.error });
        return;
      }

      const ticketMatch = pathname.match(/^\/api\/admin\/tickets\/([^/]+)(?:\/(triage|escalate|resolve))?$/);
      if (ticketMatch) {
        const ticketId = decodeURIComponent(ticketMatch[1]);
        const action = ticketMatch[2] || "";

        if (req.method === "PATCH" && !action) {
          const body = await readJsonBody(req);
          const trace = await mcpClient.callTool("updateTicket", {
            ticketId,
            title: String(body.title || ""),
            description: String(body.description ?? ""),
            serviceName: String(body.serviceName || ""),
            severity: String(body.severity || ""),
            status: String(body.status || ""),
            assigneeEngineer: String(body.assigneeEngineer ?? ""),
            escalationTier: String(body.escalationTier || ""),
          });
          sendJson(res, trace.ok ? 200 : 400, { ok: trace.ok, ticket: trace.result, trace, error: trace.error });
          return;
        }

        if (req.method === "DELETE" && !action) {
          const body = await readJsonBody(req).catch(() => ({} as Record<string, unknown>));
          const trace = await mcpClient.callTool("deleteTicket", {
            ticketId,
            reason: String(body.reason || `Deleted by ${auth.admin.email || auth.admin.userId}`),
          });
          sendJson(res, trace.ok ? 200 : 400, { ok: trace.ok, result: trace.result, trace, error: trace.error });
          return;
        }

        if (req.method === "POST" && action === "triage") {
          const body = await readJsonBody(req);
          const trace = await mcpClient.callTool("triageAndAssign", {
            ticketId,
            severity: String(body.severity || "P2"),
            assigneeEngineer: String(body.assigneeEngineer || ""),
            triageNotes: String(body.triageNotes || `Triaged by ${auth.admin.email}`),
          });
          sendJson(res, trace.ok ? 200 : 400, { ok: trace.ok, ticket: trace.result, trace, error: trace.error });
          return;
        }

        if (req.method === "POST" && action === "escalate") {
          const body = await readJsonBody(req);
          const trace = await mcpClient.callTool("escalateTicket", {
            ticketId,
            escalationReason: String(body.escalationReason || `Escalated by ${auth.admin.email}`),
            targetTier: String(body.targetTier || "L2"),
          });
          sendJson(res, trace.ok ? 200 : 400, { ok: trace.ok, ticket: trace.result, trace, error: trace.error });
          return;
        }

        if (req.method === "POST" && action === "resolve") {
          const body = await readJsonBody(req);
          const trace = await mcpClient.callTool("resolveTicket", {
            ticketId,
            rootCause: String(body.rootCause || "Confirmed mitigation"),
            resolutionSummary: String(body.resolutionSummary || ""),
          });
          sendJson(res, trace.ok ? 200 : 400, { ok: trace.ok, ticket: trace.result, trace, error: trace.error });
          return;
        }
      }

      sendJson(res, 404, { ok: false, error: "Unknown admin endpoint" });
      return;
    }

    // Static pages: / -> index.html, /admin -> admin.html
    if (req.method === "GET") {
      if (pathname === "/" || pathname === "/index.html") {
        serveFileFromDir(PUBLIC_DIR, "/index.html", res);
        return;
      }
      if (pathname === "/admin" || pathname === "/admin/") {
        serveFileFromDir(PUBLIC_DIR, "/admin.html", res);
        return;
      }
      serveFileFromDir(PUBLIC_DIR, pathname, res);
      return;
    }

    sendJson(res, 405, { error: "Method not allowed" });
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    const isMissingGemini = message.includes("GEMINI_API_KEY is not set");
    sendJson(res, isMissingGemini ? 400 : 500, {
      ok: false,
      errorCode: isMissingGemini ? "MISSING_GEMINI_API_KEY" : "SERVER_ERROR",
      error: message,
    });
  }
});

server.listen(PORT, () => {
  console.log(`OpsPulse AI Command UI running at http://localhost:${PORT}`);
  console.log(`OpsPulse Admin Dashboard running at http://localhost:${PORT}/admin`);
  console.log(`Connected MCP endpoint: ${MCP_URL}`);
});

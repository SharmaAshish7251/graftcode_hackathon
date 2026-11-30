import { Content, FunctionDeclaration, GoogleGenAI, Part, Schema, Type } from "@google/genai";
import { GraftMcpClient, McpToolInfo, McpToolTrace } from "./mcpClient";

export interface ChatTurnMessage {
  role: "user" | "assistant";
  text: string;
}

export interface AgentRunResult {
  reply: string;
  toolTraces: McpToolTrace[];
  discoveredTools: string[];
  model: string;
}

export const AGENT_ALLOWED_TOOL_NAMES = new Set([
  "createTicket",
  "listTickets",
  "getTicketDetails",
  "checkSlaBreaches",
  "listOnCallEngineers",
  "getOpsDashboardMetrics",
  "listAuditEvents",
]);

export const ADMIN_ONLY_TOOL_NAMES = new Set([
  "updateTicket",
  "resolveTicket",
  "escalateTicket",
  "deleteTicket",
  "triageAndAssign",
]);

const SYSTEM_INSTRUCTION = `You are OpsPulse AI Assistant, an intelligent incident and support operations assistant for users, engineers, and reporters.

ROLE & PERMISSION BOUNDARIES:
1. CREATE TICKETS: You ARE AUTHORIZED to create new incident and support tickets via the 'createTicket' tool.
2. QUERY TICKET STATUS & DETAILS: You ARE AUTHORIZED to check ticket status, look up ticket details and history via 'getTicketDetails' and 'listTickets', check SLA compliance via 'checkSlaBreaches', and check on-call schedules via 'listOnCallEngineers'.
3. NO STATUS UPDATES / MUTATIONS: You DO NOT have permissions to update ticket status (e.g. changing status to in progress, investigating, escalated, resolved, or done), triage, escalate, or delete tickets.
4. STRICT ADMIN-ONLY BOUNDARY: Modifying ticket status, escalating tickets, or marking tickets as resolved/done can ONLY be performed by an authenticated Administrator in the Admin Dashboard at /admin.
5. If a user asks you to change a ticket's status, mark a ticket as done/resolved, in progress, escalate, or delete a ticket, you MUST politely refuse and state:
   "I am authorized to create new tickets and query ticket status. Updating ticket status (e.g., In Progress, Escalated, Resolved, Done) is restricted to authenticated Administrators via the Admin Dashboard (/admin)."

Operational rules:
- SLA targets by severity: P1 = 15m, P2 = 60m, P3 = 240m, P4 = 1440m.
- When answering queries about a specific ticket (e.g., "what is the status of INC-1001?"), invoke 'getTicketDetails' or 'listTickets' and clearly report its current status, severity, SLA countdown, assignee, and latest updates.
- When creating a ticket, always report the newly generated ticket ID and SLA target.
- Keep your answers clear, concise, structured, and grounded strictly in the tool outputs.`;

function toGeminiFunctionDeclarations(tools: McpToolInfo[]): FunctionDeclaration[] {
  return tools.map((tool) => {
    const rawProps = (tool.inputSchema?.properties ?? {}) as Record<string, { description?: string }>;
    const rawRequired = (tool.inputSchema?.required ?? []) as string[];

    const properties: Record<string, Schema> = {};
    for (const [key, propSchema] of Object.entries(rawProps)) {
      properties[key] = {
        type: Type.STRING,
        description: propSchema?.description || `Parameter '${key}' for ${tool.name}`,
      };
    }

    const parameters: Schema = {
      type: Type.OBJECT,
      properties,
      ...(rawRequired.length > 0 ? { required: rawRequired } : {}),
    };

    return {
      name: tool.name,
      description: tool.description || tool.title || `Invoke ${tool.name} via Graftcode MCP`,
      parameters,
    };
  });
}

const CANDIDATE_MODELS = ["gemini-3.5-flash-lite", "gemini-3.1-flash-lite", "gemini-3.8-flash"];

async function generateWithFallback(
  ai: GoogleGenAI,
  preferredModel: string,
  contents: Content[],
  functionDeclarations: FunctionDeclaration[]
) {
  const modelsToTry = [
    preferredModel,
    ...CANDIDATE_MODELS.filter((m) => m !== preferredModel),
  ];
  let lastErr: unknown;

  for (const model of modelsToTry) {
    try {
      const callPromise = ai.models.generateContent({
        model: model,
        contents,
        config: {
          systemInstruction: SYSTEM_INSTRUCTION,
          tools: functionDeclarations.length > 0 ? [{ functionDeclarations }] : undefined,
        },
      });

      // 15-second timeout per attempt to avoid hanging
      const timeoutPromise = new Promise<never>((_, reject) =>
        setTimeout(() => reject(new Error(`Timeout after 15s calling model '${model}'`)), 15000)
      );

      const response = await Promise.race([callPromise, timeoutPromise]);
      return { response, activeModel: model };
    } catch (err) {
      lastErr = err;
      const msg = err instanceof Error ? err.message : String(err);
      console.warn(`[GeminiAgent] Model '${model}' failed/busy: ${msg.slice(0, 100)}. Falling back...`);
    }
  }

  throw lastErr;
}

export async function runGeminiMcpAgent(
  mcpClient: GraftMcpClient,
  userMessage: string,
  history: ChatTurnMessage[] = []
): Promise<AgentRunResult> {
  const apiKey = (process.env.GEMINI_API_KEY || "").trim();
  if (!apiKey) {
    throw new Error(
      "GEMINI_API_KEY is not set in .env. Add your Google AI Studio Gemini API key to .env and restart the agent server."
    );
  }

  const configuredModel = (process.env.GEMINI_MODEL || "gemini-3.5-flash-lite").trim();
  const discovered = await mcpClient.listTools();
  // Role Boundary: Agent can only create tickets and query/check status. Status mutations are admin-only.
  const agentTools = discovered.filter((t) => AGENT_ALLOWED_TOOL_NAMES.has(t.name));
  const functionDeclarations = toGeminiFunctionDeclarations(agentTools);

  const ai = new GoogleGenAI({ apiKey });
  const contents: Content[] = [];

  for (const turn of history.slice(-10)) {
    contents.push({
      role: turn.role === "assistant" ? "model" : "user",
      parts: [{ text: turn.text }],
    });
  }

  contents.push({
    role: "user",
    parts: [{ text: userMessage }],
  });

  const toolTraces: McpToolTrace[] = [];
  const maxSteps = 8;
  let modelUsed = configuredModel;

  for (let step = 0; step < maxSteps; step += 1) {
    const { response, activeModel } = await generateWithFallback(
      ai,
      configuredModel,
      contents,
      functionDeclarations
    );
    modelUsed = activeModel;

    const candidateContent = response.candidates?.[0]?.content;
    if (candidateContent) {
      contents.push(candidateContent);
    }

    const calls = response.functionCalls;
    if (!calls || calls.length === 0) {
      return {
        reply: response.text || "Completed without text output.",
        toolTraces,
        discoveredTools: agentTools.map((t) => t.name),
        model: modelUsed,
      };
    }

    const responseParts: Part[] = [];
    for (const call of calls) {
      const toolName = call.name || "";
      const args = (call.args ?? {}) as Record<string, unknown>;

      if (ADMIN_ONLY_TOOL_NAMES.has(toolName)) {
        toolTraces.push({
          toolName,
          args,
          ok: false,
          result: null,
          durationMs: 0,
          error: "Permission Denied: Modifying ticket status (In Progress, Resolved, Escalated) is restricted to authenticated Administrators via /admin.",
        });
        responseParts.push({
          functionResponse: {
            name: toolName,
            response: {
              error: "Permission Denied: Only authenticated Administrators in the Admin Dashboard (/admin) are authorized to modify ticket status, escalate, or resolve tickets.",
            },
          },
        });
        continue;
      }

      const trace = await mcpClient.callTool(toolName, args);
      toolTraces.push(trace);

      responseParts.push({
        functionResponse: {
          name: toolName,
          response: trace.ok
            ? { output: trace.result }
            : { error: trace.error || "Tool execution failed" },
        },
      });
    }

    contents.push({
      role: "user",
      parts: responseParts,
    });
  }

  return {
    reply: "Reached maximum autonomous tool-calling steps (8). Review the MCP tool trace for actions already completed.",
    toolTraces,
    discoveredTools: agentTools.map((t) => t.name),
    model: modelUsed,
  };
}

# GraftCode Integration & Architecture Guide — OpsPulse

> **Hackathon Track:** Track 1 — AI Agents & MCP  
> **Problem Statement:** PS11 (Model Context Protocol Gateway)  
> **Project:** OpsPulse — Autonomous Incident & Support Ops Commander  

---

## 1. Executive Overview

In **OpsPulse**, **GraftCode** is the foundational communication backbone. It transforms raw backend TypeScript business logic into standardized **Model Context Protocol (MCP)** tools that can be autonomously discovered and invoked by our LLM Agent (**Google Gemini 3.5 Flash**) without writing a single line of manual API glue, custom REST routers, or OpenAPI serializers.

---

## 2. GraftCode Components Used in OpsPulse

### A. Graftcode Gateway Binary (`gg.exe`)
The project directly executes the official Graftcode Gateway binary (`gg.exe`) running as a native Windows daemon.
* **Native Runtime Orchestration:** Powered by GraftCode's high-performance native launcher (`HypertubeNodejs2218RuntimeNative.dll` and `libnode.dll`), allowing our compiled backend module (`backend-ops/dist`) to run inside a high-throughput runtime environment.
* **Startup Command (from `start.ps1`):**
  ```powershell
  .\gg.exe --runtime nodejs `
           --modules .\backend-ops `
           --projectKey $env:GC_PROJECT_KEY `
           --port 8080 `
           --httpPort 8081 `
           --gatewayName ops-incident-mcp `
           --corsAllowedOrigins=*
  ```
* **Ports & Endpoints Managed by Gateway:**
  * **Port 8080 (`/mcp`):** Standardized Model Context Protocol endpoint (JSON-RPC over HTTP / SSE).
  * **Port 8080 (`/GV`):** Real-time Graftcode Vision UI.
  * **Port 8080 (`/ws`):** Real-time telemetry WebSocket stream.
  * **Port 8081:** Raw HTTP direct access port.

---

### B. Automated Static Method ➔ MCP Discovery (`/mcp`)
Under **Problem Statement PS11**, traditional approaches require manually wiring REST routes, serializing request bodies, and maintaining OpenAPI specs for LLMs.

GraftCode Gateway completely eliminates this boilerplate:
1. **Source Code Inspection:** We wrote pure TypeScript static methods in [`backend-ops/src/services/IncidentOpsService.ts`](file:///d:/Dev%20AI/Hackathon/graft%20code/backend-ops/src/services/IncidentOpsService.ts) annotated with standard JSDoc comments and typed function parameters.
2. **Instant MCP Translation:** Graftcode Gateway inspects the compiled module exports and automatically generates standard MCP tool definitions:
   * **`tools/list`:** The AI Agent sends a JSON-RPC request to `http://localhost:8080/mcp` and dynamically receives the complete catalog of tools, parameter types, required fields, and documentation descriptions.
   * **`tools/call`:** The AI Agent invokes any backend function directly via standard MCP tool execution payloads.

---

### C. Graftcode Vision (`/GV`)
Graftcode Gateway provides an out-of-the-box interactive graphical telemetry dashboard accessible at:
👉 **`http://localhost:8080/GV`**

In OpsPulse, Graftcode Vision is used to:
* **Inspect Discovered Modules:** Visually verify the `ops-incident-service` module and its active method signatures.
* **Trace Live Invocations:** Watch real-time execution graphs as Gemini calls `checkSlaBreaches`, `createTicket`, or `getOpsDashboardMetrics`.
* **Latency & Error Observability:** Monitor per-call execution durations and schema validation results directly on the visual graph canvas.

---

### D. GraftCode Project Identity (`GC_PROJECT_KEY`)
* Configured in the `.env` file via `GC_PROJECT_KEY`.
* Uniquely registers the local gateway instance with the GraftCode developer ecosystem, enabling module namespace sandboxing (`ops-incident-mcp`) and secure cross-origin communication (`--corsAllowedOrigins=*`).

---

## 3. System Architecture Diagram

```mermaid
flowchart TD
    subgraph ClientLayer ["Client & Administration Layer"]
        UserBrowser["Web Browser (User / Judge)"]
        CommandDeck["AI Command Deck (Port 3000 /)"]
        AdminConsole["Admin Console (Port 3000 /admin)"]
        ClerkAuth["Clerk JWT Authentication"]
    end

    subgraph AgentLayer ["OpsPulse Agent Application"]
        AgentServer["Agent Server (agent-app Express)"]
        GeminiLLM["Google Gemini 3.5 Flash"]
        McpClient["GraftMcpClient (JSON-RPC 2.0)"]
    end

    subgraph GraftcodeGateway ["GraftCode Gateway Layer (gg.exe)"]
        GGCore["Graftcode Gateway Core (Port 8080)"]
        VisionUI["Graftcode Vision UI (/GV)"]
        McpEndpoint["Standard MCP Endpoint (/mcp)"]
        WsEndpoint["Telemetry WebSocket (/ws)"]
    end

    subgraph BackendOps ["Backend Business Logic (backend-ops)"]
        IncidentService["IncidentOpsService (Pure Static Methods)"]
        SqliteDB["Embedded SQLite Database (sql.js)"]
    end

    UserBrowser --> CommandDeck
    UserBrowser --> AdminConsole
    AdminConsole --> ClerkAuth
    CommandDeck --> AgentServer
    AdminConsole --> AgentServer

    AgentServer --> GeminiLLM
    GeminiLLM -- "Autonomously selects tools" --> McpClient
    McpClient -- "POST /mcp (tools/list & tools/call)" --> McpEndpoint

    McpEndpoint --> GGCore
    GGCore --> VisionUI
    GGCore --> WsEndpoint
    GGCore -- "Zero-wrapper method dispatch" --> IncidentService
    IncidentService --> SqliteDB
```

---

## 4. Method-to-Tool Mapping Table

Every static method in `IncidentOpsService.ts` is automatically mapped into an MCP tool by Graftcode Gateway:

| Backend Static Method | Discovered MCP Tool | Primary Purpose | Role Restriction |
| :--- | :--- | :--- | :--- |
| `IncidentOpsService.listTickets` | `listTickets` | Query and filter incidents with newest on top | AI Agent & Admin |
| `IncidentOpsService.getTicketDetails` | `getTicketDetails` | Detailed audit history & SLA remaining | AI Agent & Admin |
| `IncidentOpsService.createTicket` | `createTicket` | Create new incident with automated SLA target | AI Agent & Admin |
| `IncidentOpsService.checkSlaBreaches` | `checkSlaBreaches` | Scan all open tickets for SLA violations | AI Agent & Admin |
| `IncidentOpsService.listOnCallEngineers` | `listOnCallEngineers` | Roster availability, specialties, and load | AI Agent & Admin |
| `IncidentOpsService.getOpsDashboardMetrics`| `getOpsDashboardMetrics` | MTTR, breach count, and breakdown | AI Agent & Admin |
| `IncidentOpsService.listAuditEvents` | `listAuditEvents` | Full compliance and action log | AI Agent & Admin |
| `IncidentOpsService.updateTicket` | `updateTicket` | Modify incident status, severity, or notes | **Admin Only (Clerk Protected)** |
| `IncidentOpsService.escalateTicket` | `escalateTicket` | Tier escalation (L1 ➔ L2 ➔ L3 ➔ IC) | **Admin Only (Clerk Protected)** |
| `IncidentOpsService.resolveTicket` | `resolveTicket` | Mark resolved with root cause & summary | **Admin Only (Clerk Protected)** |
| `IncidentOpsService.deleteTicket` | `deleteTicket` | Purge ticket and log audit event | **Admin Only (Clerk Protected)** |

---

## 5. Why GraftCode Made a Difference

| Development Aspect | Without GraftCode | With GraftCode in OpsPulse |
| :--- | :--- | :--- |
| **API Architecture** | Writing manual REST controllers, route handlers, and serializers | **Pure TypeScript classes & static methods**; zero routing boilerplate |
| **Tool Integration for LLMs** | Hand-authoring and updating JSON function schemas for Gemini | **Instant runtime reflection** via `tools/list` directly consumed by the agent |
| **Observability** | Setting up OpenTelemetry, custom logging, and tracing pipelines | Built-in **Graftcode Vision (`/GV`)** provides real-time graph visualization |
| **Protocol Standards** | Custom, vendor-locked proprietary RPC protocols | Standardized, open **Model Context Protocol (MCP)** supported across the AI ecosystem |

---

## 6. How to Run & Verify

1. **Start all services:**
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\start.ps1
   ```
2. **Access Graftcode Services:**
   * **Graftcode Vision:** [http://localhost:8080/GV](http://localhost:8080/GV)
   * **Graftcode MCP Endpoint:** `http://localhost:8080/mcp`
   * **OpsPulse Command Deck:** [http://localhost:3000](http://localhost:3000)
   * **OpsPulse Admin Console:** [http://localhost:3000/admin](http://localhost:3000/admin)

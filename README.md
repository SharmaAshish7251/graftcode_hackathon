# OpsPulse — AI Incident & Support Ops Commander

**Hackathon:** Build with GraftCode  
**Track:** Track 1 — AI Agents & MCP (**Problem Statement PS11**)  
**Live Demo:** https://graftcode-hackathon.onrender.com/ (Admin Console: https://graftcode-hackathon.onrender.com/admin)

OpsPulse is an autonomous SRE Incident & Support Operations application powered by **Graftcode Gateway (`gg`)**. Plain TypeScript/Node.js static methods in `backend-ops/` are hosted directly by Graftcode Gateway, which automatically discovers them and exposes a live **Model Context Protocol (`/mcp`)** server—with **zero custom MCP tool wrappers, zero REST controllers, and zero OpenAPI glue**.

> 📖 **Deep-Dive Documentation:** See **[`GRAFTCODE_features_used_in_project.md`](GRAFTCODE_features_used_in_project.md)** for a dedicated breakdown of how GraftCode powers this project, including architecture diagrams, binary runtime specs, and method-to-tool mappings.

---

## 🚀 Quickstart & Usage Guide (How Anyone Can Run This)

If you want to clone, run, and evaluate OpsPulse, follow these 3 simple steps:

### 1. Prerequisites
- **Node.js** (v18+ or v20+) — [nodejs.org](https://nodejs.org/)
- **Graftcode Gateway CLI (`gg.exe`)**
  - Windows (PowerShell): `iwr https://grft.dev/get | iex`
  - Linux/macOS: `curl -fsSL https://grft.dev/get | bash`
- **API Keys:**
  - `GC_PROJECT_KEY` from [portal.graftcode.com](https://portal.graftcode.com/)
  - `GEMINI_API_KEY` (Free) from [aistudio.google.com](https://aistudio.google.com/)
  - `CLERK_PUBLISHABLE_KEY` & `CLERK_SECRET_KEY` from [dashboard.clerk.com](https://dashboard.clerk.com/)

### 2. Setup & Launch (One-Command Startup)
1. **Clone & configure environment:**
   ```bash
   git clone <repo-url>
   cd "graft code"
   cp .env.example .env
   # Edit .env and paste your GC_PROJECT_KEY and GEMINI_API_KEY
   ```
2. **Launch all services:**
   ```powershell
   powershell -ExecutionPolicy Bypass -File .\start.ps1
   ```
   *This automatically installs dependencies, builds TypeScript modules, starts Graftcode Gateway (`gg.exe`) on port 8080/8081, and launches the OpsPulse Web App on port 3000.*

### 3. Explore the 3 Interfaces
- **AI Command Deck (`http://localhost:3000`)**: Autonomous incident assistant powered by Gemini. Ask it to check SLA breaches, query tickets, or create P1 incidents. Watch live tool calls on the **MCP Wire** tab.
- **Admin Console (`http://localhost:3000/admin`)**: Authenticated incident management. Click **"⚡ 1-Click Instant Demo Login"** (or use `admin@opspulse.dev` / `OpsPulseAdmin2026!`) to triage, escalate (L1 ➔ L2 ➔ L3 ➔ IC), resolve, and audit incidents.
- **Graftcode Vision (`http://localhost:8080/GV`)**: Real-time interactive graph of discovered backend static methods, schemas, and live execution telemetry.

---

## Architecture

```text
+-----------------------------------+        Streamable HTTP (/mcp)       +----------------------------------------+
|  agent-app (OpsPulse UI + Agent)  | <---------------------------------> |  Graftcode Gateway (gg.exe)            |
|  - Gemini AI (@google/genai)      |   tools/list  &  tools/call         |  - Hosts ./backend-ops (Node 22.18)    |
|  - Official MCP Client SDK        |                                     |  - Auto-generates /mcp & Vision (/GV)  |
|  - Command Deck UI (:3000)        |                                     |  - Authenticated via GC_PROJECT_KEY    |
|  - Clerk Admin Dashboard (/admin) |                                     +-------------------+--------------------+
+-----------------------------------+                                                         |
                                                                                              v
                                                                          +----------------------------------------+
                                                                          |  backend-ops (IncidentOpsService)      |
                                                                          |  - 12 public static methods            |
                                                                          |  - SQLite persistence (sql.js)         |
                                                                          |  - SLA engine + audit event timeline   |
                                                                          +----------------------------------------+
```

### How Graftcode Eliminates Boilerplate
1. **[`backend-ops/src/services/IncidentOpsService.ts`](backend-ops/src/services/IncidentOpsService.ts)** defines 12 plain `static` methods backed by persistent SQLite storage (`backend-ops/data/ops.sqlite` via `sql.js`):
   - `createTicket` — creates an incident, assigns SLA target (`P1=15m`, `P2=60m`, `P3=240m`, `P4=1440m`), logs audit event
   - `listTickets` — filters incidents by status and severity, sorted newest created first
   - `getTicketDetails` — returns ticket state + chronological audit timeline
   - `triageAndAssign` — updates confirmed severity/SLA, assigns an on-call engineer, records triage notes
   - `checkSlaBreaches` — scans active tickets for `BREACHED` and `AT_RISK` (`<= 15m`) deadlines
   - `escalateTicket` — escalates to `L2`, `L3`, or `IC` (Incident Commander)
   - `resolveTicket` — closes ticket with root cause & resolution summary
   - `updateTicket` — admin update of ticket fields, status, severity, tier, and assignee
   - `deleteTicket` — removes a ticket and its audit timeline
   - `listAuditEvents` — fetches recent audit trail events across all tickets
   - `listOnCallEngineers` — lists on-call roster, service specialties, and active workload
   - `getOpsDashboardMetrics` — computes live KPIs and average MTTR
2. **Graftcode Gateway (`gg`)** analyzes `backend-ops` and automatically exposes all 12 methods at `POST /mcp` (Streamable HTTP) and in **Graftcode Vision** (`/GV`).
3. **[`agent-app/src/mcpClient.ts`](agent-app/src/mcpClient.ts)** & **[`agent-app/src/geminiAgent.ts`](agent-app/src/geminiAgent.ts)** connect to `/mcp`, discover tools dynamically via `tools/list`, convert authorized tools into Gemini function declarations at runtime, and execute autonomous multi-step workflows via `tools/call`.

---

## Role-Based Access Control (RBAC)

OpsPulse enforces strict security boundaries between end-user operations and administrative mutations:

| Capability | AI Agent / User (`/`) | Authenticated Admin (`/admin`) |
|---|:---:|:---:|
| **Create Incident Tickets** (`createTicket`) | ✅ **Allowed** | ✅ **Allowed** |
| **Query Status & Incident History** (`getTicketDetails`, `listTickets`) | ✅ **Allowed** | ✅ **Allowed** |
| **Check SLA Deadlines & Breaches** (`checkSlaBreaches`) | ✅ **Allowed** | ✅ **Allowed** |
| **View On-Call Engineers** (`listOnCallEngineers`) | ✅ **Allowed** | ✅ **Allowed** |
| **View Operational KPIs** (`getOpsDashboardMetrics`) | ✅ **Allowed** | ✅ **Allowed** |
| **Update Status** (`Open`, `In Progress`, `Escalated`, `Resolved`) | ❌ **Blocked** | ✅ **Allowed** |
| **Resolve Tickets with Root Cause** (`resolveTicket`) | ❌ **Blocked** | ✅ **Allowed** |
| **Escalate Incident Tier** (`escalateTicket`) | ❌ **Blocked** | ✅ **Allowed** |
| **Delete Tickets** (`deleteTicket`) | ❌ **Blocked** | ✅ **Allowed** |

- **Agent Guardrail:** Status mutation tools (`updateTicket`, `resolveTicket`, `escalateTicket`, `deleteTicket`, `triageAndAssign`) are stripped from the AI agent's tool catalog. If asked to change status or resolve a ticket, the agent explains that status updates are restricted to authenticated Admins at `/admin`.
- **Server Guardrail:** Any direct unauthenticated call to `/api/mcp/call` attempting to invoke mutation tools is blocked with **`403 Forbidden`**. Only requests authenticated via Clerk session tokens (`verifyAdminRequest`) can mutate ticket state.

---

## Prerequisites

- **Node.js 22+** and **npm**
- **Graftcode Gateway (`gg.exe` on Windows or `gg` on macOS/Linux)**
- **Graftcode Project Key (`GC_PROJECT_KEY`)** from [portal.graftcode.com](https://portal.graftcode.com)
- **Gemini API Key (`GEMINI_API_KEY`)** from [Google AI Studio](https://aistudio.google.com)
- **Clerk Keys (`CLERK_PUBLISHABLE_KEY`, `CLERK_SECRET_KEY`)** from [dashboard.clerk.com](https://dashboard.clerk.com) for `/admin`

---

## Local Setup & Quickstart

### 1. Install Graftcode Gateway (`gg`)
On Windows (PowerShell):
```powershell
iwr https://grft.dev/get | iex
```
Choose **Graftcode Gateway** (or run `get gg`) so `gg.exe` is placed in the project root.

On macOS / Linux:
```bash
curl -fsSL https://grft.dev/get/gg | sh
```

### 2. Configure Environment Variables
Copy `.env.example` to `.env` and fill in your keys (`.env` is gitignored):
```powershell
Copy-Item .env.example .env
```
Key configuration in `.env`:
```env
GC_PROJECT_KEY=your_graftcode_project_key_here
GEMINI_API_KEY=your_gemini_api_key_here
GEMINI_MODEL=gemini-3.5-flash-lite
GG_PORT=8080
GG_HTTP_PORT=8081
GRAFTCODE_MCP_URL=http://localhost:8080/mcp
AGENT_UI_PORT=3000
CLERK_PUBLISHABLE_KEY=pk_test_...
CLERK_SECRET_KEY=sk_test_...
```

### 3. Build Both Packages
```powershell
cd backend-ops
npm install
npm run build

cd ..\agent-app
npm install
npm run build
cd ..
```

### 4. Start Everything (Single Command)
```powershell
.\start.ps1
```
This automatically verifies `.env`, launches Graftcode Gateway (`gg.exe`) on port `8080`, waits for `/status`, and starts the OpsPulse Agent & Admin UI on port `3000`.

---

## How to Use OpsPulse

### 1. AI Command Deck (`http://localhost:3000`)
The main Command Deck is the operational hub for incident tracking and AI queries:

- **Incident Queue (Left Panel):**
  - Click any incident card to inspect its real-time SLA countdown, severity badge, service name, and complete audit history.
  - Filter incidents by status (`Open`, `Investigating`, `Escalated`, `Resolved`) or severity (`P1`, `P2`, `P3`, `P4`).
- **On-Call Roster (Bottom Left):**
  - View on-call engineers, their tier (`L1`, `L2`, `L3`, `IC`), service specialty, and active ticket workload.
- **Gemini MCP Agent (Right Panel):**
  - Ask natural language questions; the agent dynamically invokes Graftcode MCP tools to answer:
    - *"What is the status and SLA deadline of ticket INC-1001?"*
    - *"Check all SLA breaches right now and summarize active risks."*
    - *"Create a P2 incident for 'Database connection pool exhausted' reported by alerts@ops.local for service postgres."*
    - *"Who is the on-call engineer for checkout issues?"*
  - **Try Prompt Chips:** Click any of the pre-built prompt pills above the chat box for instant execution.
  - **Status Update Guardrail:** If you ask the agent *"Change INC-1001 to resolved"*, the agent will inform you that ticket status modifications are restricted to authenticated Admins at `/admin`.
- **MCP Wire Tab:**
  - Switch to the **MCP Wire** tab to view raw tool call payloads and execute any discovered MCP tool directly.

---

### 2. Clerk-Authenticated Admin Dashboard (`http://localhost:3000/admin`)
The Admin Console is the secured control plane where authorized administrators manage ticket lifecycles and SLAs:

#### Signing In (Evaluation Credentials)
An evaluation admin account is pre-provisioned and verified in Clerk:
- **Admin Email:** `admin@opspulse.dev`
- **Password:** `OpsPulseAdmin2026!`
- **⚡ Auto-Fill:** Click the **⚡ Auto-Fill** button on the credentials card below the sign-in form to automatically fill your credentials into Clerk with zero manual typing or OTP requirements.

#### Admin Dashboard Capabilities
- **Overview Tab:**
  - High-level KPI summary: Total tickets, Active P1s, SLA Breached, SLA At-Risk, Escalated, and Average MTTR.
  - Severity breakdown progress bars and immediate attention alerts.
- **All Tickets Tab:**
  - Full tabular view of all incidents with live SLA badges (`BREACHED`, `AT RISK`, `OK`, `MET`).
  - **Create Ticket:** Click **+ New Ticket** to log an incident with title, service, severity, and description.
  - **Edit Ticket / Update Status:** Click **Edit** on any ticket row to change its status (`Open`, `Investigating`, `Escalated`, `Resolved`), assign an engineer, or adjust severity/tier.
  - **Resolve Ticket:** Click **Resolve** to record the confirmed root cause and resolution summary, marking the ticket resolved and stopping the SLA clock.
  - **Escalate:** Click **Escalate** to immediately escalate an urgent incident to L2, L3, or Incident Commander (IC).
  - **Delete Ticket:** Remove false alarms or test tickets from the database.
- **SLA Monitor Tab:**
  - Dedicated watchlist sorted by SLA urgency.
  - **Escalate Breached to IC:** One-click bulk escalation of all breached tickets directly to the Incident Commander.
- **On-Call Engineers Tab:**
  - Interactive engineer cards displaying active ticket counts, specialties, and on-call availability.
- **Audit Trail Tab:**
  - Complete, immutable audit log detailing every action, actor, timestamp, and payload across all tickets.

---

### 3. Graftcode Vision (`http://localhost:8080/GV`)
Graftcode Gateway provides an interactive visual explorer:
- Navigate to `http://localhost:8080/GV` to see all 12 discovered methods from `IncidentOpsService.ts`.
- Inspect input schemas, parameter types, and test calls live through the gateway.

---

## Connecting External MCP Clients (Cursor / Claude Desktop)

### Cursor
Add to [`.cursor/mcp.json`](.cursor/mcp.json):
```json
{
  "mcpServers": {
    "opspulse-incident-service": {
      "url": "http://localhost:8080/mcp"
    }
  }
}
```

### Claude Desktop
Bridge via `mcp-remote`:
```json
{
  "mcpServers": {
    "opspulse-incident-service": {
      "command": "npx",
      "args": ["-y", "mcp-remote", "http://localhost:8080/mcp"]
    }
  }
}
```

---

## Deploying to Render

OpsPulse includes [`start.sh`](start.sh), [`Dockerfile`](Dockerfile), and [`render.yaml`](render.yaml) for cloud deployment on Render (either **Node** runtime or **Docker / Blueprint**).

### Option A: Render Web Service (Node Runtime)
- **Language:** `Node`
- **Build Command:**
  ```bash
  npm --prefix backend-ops install && npm --prefix backend-ops run build && npm --prefix agent-app install && npm --prefix agent-app run build
  ```
- **Start Command:**
  ```bash
  bash ./start.sh
  ```
- **Health Check Path:** `/api/health`

[`start.sh`](start.sh) automatically downloads the Linux `gg` binary from `grft-dev/graftcode-gateway` releases (non-interactively, with no `/dev/tty` dependency), starts Graftcode Gateway on port `8080`, and launches `agent-app` immediately on Render's injected `$PORT`.

### Option B: Render Blueprint / Docker
- Choose **New → Blueprint** in Render (uses [`render.yaml`](render.yaml) and [`Dockerfile`](Dockerfile)), or set **Language** to `Docker`.

### Required Render Environment Variables
- `GC_PROJECT_KEY`
- `GEMINI_API_KEY`
- `GEMINI_MODEL` = `gemini-3.5-flash-lite`
- `CLERK_PUBLISHABLE_KEY`
- `CLERK_SECRET_KEY`
- `GRAFTCODE_MCP_URL` = `http://127.0.0.1:8080/mcp`
- *(Optional)* `OPSPULSE_DATA_DIR` = `/var/data` (if using a Render Persistent Disk for `ops.sqlite`)
- *(Optional)* `ADMIN_ALLOWED_EMAILS` = comma-separated admin emails

After deploying, add your `https://<your-app>.onrender.com` URL to your **Clerk Dashboard** allowed origins / redirect URLs so `/admin` authentication works on the live domain.

---

## Security Notes
- `.env`, `key.txt`, `gg.exe`, `.graftcode/`, and `*.sqlite` are gitignored.
- Never commit `GC_PROJECT_KEY`, `GEMINI_API_KEY`, or `CLERK_SECRET_KEY` to public repositories.
- All `/api/admin/*` endpoints strictly enforce server-side JWT verification using `@clerk/backend`.

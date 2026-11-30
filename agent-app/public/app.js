const state = {
  selectedTicketId: null,
  tools: [],
  chatHistory: [],
  wireTraces: [],
};

const el = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatSlaLabel(ticket) {
  if (ticket.status === "resolved") return "SLA MET";
  if (ticket.slaRemainingMinutes < 0) {
    return `BREACHED ${Math.abs(ticket.slaRemainingMinutes)}m ago`;
  }
  return `${ticket.slaRemainingMinutes}m left (${ticket.slaState})`;
}

async function fetchJson(url, options) {
  const res = await fetch(url, options);
  const data = await res.json();
  if (!res.ok && !data.errorCode) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function appendWireTraces(traces) {
  if (!Array.isArray(traces) || traces.length === 0) return;
  state.wireTraces = [...traces, ...state.wireTraces].slice(0, 30);
  el("wire-count").textContent = String(state.wireTraces.length);
  renderWireLog();
}

function renderWireLog() {
  const container = el("wire-log");
  if (state.wireTraces.length === 0) {
    container.innerHTML = `<p class="muted">No tool calls recorded yet.</p>`;
    return;
  }
  container.innerHTML = state.wireTraces
    .map((t) => {
      const statusPill = t.ok
        ? `<span class="badge sla-OK">OK · ${t.durationMs}ms</span>`
        : `<span class="badge sev-P1">ERR · ${t.durationMs}ms</span>`;
      const preview = JSON.stringify(t.ok ? t.result : t.error, null, 2);
      return `
        <div class="trace-item">
          <div class="trace-head">
            <span class="mono">${escapeHtml(t.toolName)}(${escapeHtml(JSON.stringify(t.args))})</span>
            ${statusPill}
          </div>
          <pre class="trace-pre mono">${escapeHtml(preview)}</pre>
        </div>
      `;
    })
    .join("");
}

function populateToolRunner(tools) {
  const tags = el("discovered-tools");
  const select = el("runner-tool");
  tags.innerHTML = tools
    .map((t) => `<span class="tool-tag mono" title="${escapeHtml(t.description || "")}">${escapeHtml(t.name)}</span>`)
    .join("");

  select.innerHTML = tools
    .map((t) => `<option value="${escapeHtml(t.name)}">${escapeHtml(t.name)}</option>`)
    .join("");

  updateRunnerDefaultArgs();
}

function updateRunnerDefaultArgs() {
  const toolName = el("runner-tool").value;
  const tool = state.tools.find((t) => t.name === toolName);
  const props = tool?.inputSchema?.properties || {};
  const sample = {};
  for (const key of Object.keys(props)) {
    if (key === "statusFilter" || key === "severityFilter") sample[key] = "all";
    else if (key === "ticketId") sample[key] = state.selectedTicketId || "INC-1001";
    else if (key === "limit") sample[key] = "50";
    else sample[key] = "";
  }
  el("runner-args").value = JSON.stringify(sample, null, 2);
}

async function loadHealth() {
  const health = await fetchJson("/api/health");
  const mcpPill = el("mcp-pill");
  const toolsPill = el("tools-pill");
  const geminiPill = el("gemini-pill");

  if (health.mcpConnected) {
    mcpPill.textContent = `MCP: Connected (${health.mcpUrl})`;
    mcpPill.className = "pill pill-ok";
  } else {
    mcpPill.textContent = `MCP: Offline`;
    mcpPill.className = "pill pill-bad";
  }

  state.tools = health.tools || [];
  toolsPill.textContent = `${state.tools.length} Tools Discovered`;
  toolsPill.className = state.tools.length > 0 ? "pill pill-ok" : "pill pill-warn";
  populateToolRunner(state.tools);

  if (health.geminiConfigured) {
    geminiPill.textContent = `Gemini: ${health.geminiModel}`;
    geminiPill.className = "pill pill-ok";
    el("gemini-warning").classList.add("hidden");
  } else {
    geminiPill.textContent = "Gemini: Key Missing";
    geminiPill.className = "pill pill-warn";
    el("gemini-warning").classList.remove("hidden");
  }
}

async function loadState() {
  const status = el("filter-status").value;
  const severity = el("filter-severity").value;
  const data = await fetchJson(`/api/state?status=${encodeURIComponent(status)}&severity=${encodeURIComponent(severity)}`);

  if (data.metrics) {
    el("kpi-p1").textContent = data.metrics.p1ActiveCount;
    el("kpi-breached").textContent = data.metrics.slaBreachedCount;
    el("kpi-risk").textContent = data.metrics.slaAtRiskCount;
    el("kpi-active").textContent = data.metrics.openCount + data.metrics.investigatingCount;
    el("kpi-escalated").textContent = data.metrics.escalatedCount;
    el("kpi-mttr").textContent = `${data.metrics.averageMttrMinutes}m`;
  }

  renderTickets(Array.isArray(data.tickets) ? data.tickets : []);
  renderEngineers(Array.isArray(data.engineers) ? data.engineers : []);

  if (state.selectedTicketId) {
    await loadTicketDetail(state.selectedTicketId);
  }
}

function renderTickets(tickets) {
  const list = el("ticket-list");
  if (!tickets || tickets.length === 0) {
    list.innerHTML = `<div class="empty-state muted">No incidents match the active filters.</div>`;
    return;
  }

  // Sort most recent tickets on top (newest creation time first, or ID descending)
  const sorted = [...tickets].sort((a, b) => {
    const timeA = a.createdAtIso ? new Date(a.createdAtIso).getTime() : 0;
    const timeB = b.createdAtIso ? new Date(b.createdAtIso).getTime() : 0;
    if (timeB !== timeA) return timeB - timeA;
    const numA = parseInt(String(a.id || "").replace(/\D/g, ""), 10) || 0;
    const numB = parseInt(String(b.id || "").replace(/\D/g, ""), 10) || 0;
    return numB - numA;
  });

  list.innerHTML = sorted
    .map((t) => {
      const selected = t.id === state.selectedTicketId ? "selected" : "";
      const assignee = t.assigneeEngineer ? `Assigned: ${escapeHtml(t.assigneeEngineer)}` : "Unassigned";
      return `
        <div class="ticket-card ${selected}" data-id="${escapeHtml(t.id)}">
          <div class="ticket-top">
            <span class="ticket-id mono">${escapeHtml(t.id)} · ${escapeHtml(t.serviceName)}</span>
            <div class="badges">
              <span class="badge sev-${escapeHtml(t.severity)}">${escapeHtml(t.severity)}</span>
              <span class="badge sla-${escapeHtml(t.slaState)}">${escapeHtml(formatSlaLabel(t))}</span>
            </div>
          </div>
          <div class="ticket-title">${escapeHtml(t.title)}</div>
          <div class="ticket-meta">
            <span>Status: <strong>${escapeHtml(t.status)}</strong></span>
            <span>Tier: <strong>${escapeHtml(t.escalationTier)}</strong></span>
            <span>${assignee}</span>
          </div>
        </div>
      `;
    })
    .join("");

  list.querySelectorAll(".ticket-card").forEach((card) => {
    card.addEventListener("click", () => {
      state.selectedTicketId = card.dataset.id;
      renderTickets(tickets);
      loadTicketDetail(state.selectedTicketId);
    });
  });
}

async function loadTicketDetail(ticketId) {
  const container = el("ticket-detail");
  el("detail-id-badge").textContent = ticketId;
  try {
    const data = await fetchJson(`/api/tickets/${encodeURIComponent(ticketId)}`);
    if (!data.ok || !data.detail) {
      container.innerHTML = `<p class="muted">${escapeHtml(data.error || "Could not load ticket.")}</p>`;
      return;
    }
    const { ticket, auditEvents } = data.detail;
    const resolutionHtml = ticket.resolutionSummary
      ? `<p class="detail-desc"><strong>Root Cause:</strong> ${escapeHtml(ticket.rootCause)}<br /><strong>Resolution:</strong> ${escapeHtml(ticket.resolutionSummary)}</p>`
      : "";

    container.innerHTML = `
      <p class="detail-desc">${escapeHtml(ticket.description)}</p>
      ${resolutionHtml}
      <div class="ticket-meta">
        <span>Reporter: ${escapeHtml(ticket.reporterEmail)}</span>
        <span>SLA Target: ${ticket.slaMinutes}m</span>
      </div>
      <div class="timeline">
        ${(auditEvents || [])
          .map(
            (ev) => `
          <div class="timeline-item">
            <strong>${escapeHtml(ev.action)}</strong> · <span class="mono">${escapeHtml(ev.actor)}</span>
            <div>${escapeHtml(ev.details)}</div>
          </div>
        `
          )
          .join("")}
      </div>
    `;
  } catch (err) {
    container.innerHTML = `<p class="muted">${escapeHtml(err.message)}</p>`;
  }
}

function renderEngineers(engineers) {
  const container = el("engineer-list");
  if (engineers.length === 0) {
    container.innerHTML = `<p class="muted">No engineers found.</p>`;
    return;
  }
  container.innerHTML = engineers
    .map(
      (eng) => `
      <div class="eng-card">
        <div class="eng-top">
          <span>${escapeHtml(eng.name)} (${escapeHtml(eng.tier)})</span>
          <span class="mono">${eng.activeTicketCount} active</span>
        </div>
        <div class="eng-sub">${escapeHtml(eng.role)} · ${escapeHtml(eng.specialty)}</div>
      </div>
    `
    )
    .join("");
}

function appendChatMessage(role, text, toolTraces = []) {
  const box = el("chat-messages");
  const node = document.createElement("div");
  node.className = `msg msg-${role}`;
  const meta = role === "user" ? "You" : "OpsPulse Gemini Agent";

  let traceHtml = "";
  if (toolTraces.length > 0) {
    traceHtml = `
      <div class="trace-block">
        <div class="muted">Executed ${toolTraces.length} MCP tool call(s) on Graftcode Gateway:</div>
        ${toolTraces
          .map(
            (t) => `
          <div class="trace-item">
            <div class="trace-head">
              <span class="mono">${escapeHtml(t.toolName)}(${escapeHtml(JSON.stringify(t.args))})</span>
              <span class="badge ${t.ok ? "sla-OK" : "sev-P1"}">${t.ok ? "OK" : "ERR"} · ${t.durationMs}ms</span>
            </div>
          </div>
        `
          )
          .join("")}
      </div>
    `;
  }

  node.innerHTML = `
    <div class="msg-meta">${meta}</div>
    <div class="msg-body">${escapeHtml(text)}</div>
    ${traceHtml}
  `;
  box.appendChild(node);
  box.scrollTop = box.scrollHeight;
}

async function sendChatPrompt(message) {
  const input = el("chat-input");
  const sendBtn = el("chat-send-btn");
  if (!message || !message.trim()) return;

  const promptText = message.trim();
  appendChatMessage("user", promptText);
  input.value = "";
  input.disabled = true;
  sendBtn.disabled = true;
  sendBtn.innerHTML = `<span class="btn-spinner"></span> Running...`;

  const box = el("chat-messages");
  const thinkingNode = document.createElement("div");
  thinkingNode.id = "agent-thinking-indicator";
  thinkingNode.className = "msg msg-assistant thinking-msg";
  thinkingNode.innerHTML = `
    <div class="msg-meta">OpsPulse Agent</div>
    <div class="thinking-bubble">
      <span class="typing-dot"></span>
      <span class="typing-dot"></span>
      <span class="typing-dot"></span>
      <span class="thinking-text">Analyzing query with Graftcode MCP...</span>
    </div>
  `;
  box.appendChild(thinkingNode);
  box.scrollTop = box.scrollHeight;

  const abortController = new AbortController();
  const timeoutId = setTimeout(() => {
    abortController.abort();
  }, 25000);

  try {
    const res = await fetchJson("/api/chat", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ message: promptText, history: state.chatHistory }),
      signal: abortController.signal,
    });

    clearTimeout(timeoutId);
    thinkingNode.remove();

    if (!res.ok) {
      appendChatMessage("assistant", res.error || "Agent request failed.");
      return;
    }

    appendChatMessage("assistant", res.reply, res.toolTraces || []);
    appendWireTraces(res.toolTraces || []);
    state.chatHistory.push({ role: "user", text: promptText }, { role: "assistant", text: res.reply });
    await loadState();
  } catch (err) {
    clearTimeout(timeoutId);
    thinkingNode?.remove();
    if (err.name === "AbortError") {
      appendChatMessage("assistant", "⚠️ Agent query timed out after 25s. The model was busy or delayed. Please try again.");
    } else {
      appendChatMessage("assistant", `⚠️ Error: ${err.message}`);
    }
  } finally {
    clearTimeout(timeoutId);
    if (thinkingNode.parentNode) {
      thinkingNode.remove();
    }
    sendBtn.disabled = false;
    sendBtn.innerHTML = "Run Agent";
    input.disabled = false;
    input.focus();
  }
}

document.querySelectorAll(".tab-btn").forEach((btn) => {
  btn.addEventListener("click", () => {
    document.querySelectorAll(".tab-btn").forEach((b) => b.classList.remove("active"));
    document.querySelectorAll(".tab-pane").forEach((p) => p.classList.remove("active"));
    btn.classList.add("active");
    el(`tab-${btn.dataset.tab}`).classList.add("active");
  });
});

document.querySelectorAll(".chip").forEach((chip) => {
  chip.addEventListener("click", () => {
    sendChatPrompt(chip.dataset.prompt);
  });
});

el("chat-form").addEventListener("submit", (e) => {
  e.preventDefault();
  sendChatPrompt(el("chat-input").value);
});

el("filter-status").addEventListener("change", loadState);
el("filter-severity").addEventListener("change", loadState);
el("refresh-btn").addEventListener("click", () => {
  loadHealth();
  loadState();
});

el("runner-tool").addEventListener("change", updateRunnerDefaultArgs);
el("runner-exec").addEventListener("click", async () => {
  const toolName = el("runner-tool").value;
  let args = {};
  try {
    args = JSON.parse(el("runner-args").value || "{}");
  } catch (err) {
    alert("Invalid JSON in arguments: " + err.message);
    return;
  }
  const res = await fetchJson("/api/mcp/call", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ toolName, args }),
  });
  appendWireTraces([res.trace]);
  await loadState();
});

const modal = el("new-ticket-modal");
el("new-ticket-btn").addEventListener("click", () => modal.showModal());
el("close-modal-btn").addEventListener("click", () => modal.close());
el("cancel-modal-btn").addEventListener("click", () => modal.close());

el("new-ticket-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const fd = new FormData(e.target);
  const args = Object.fromEntries(fd.entries());
  const res = await fetchJson("/api/mcp/call", {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ toolName: "createTicket", args }),
  });
  appendWireTraces([res.trace]);
  if (res.ok && res.trace?.result?.id) {
    state.selectedTicketId = res.trace.result.id;
  }
  modal.close();
  e.target.reset();
  await loadState();
});

(async function init() {
  await loadHealth();
  await loadState();
})();

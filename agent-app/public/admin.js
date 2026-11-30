const adminState = {
  clerk: null,
  section: "overview",
  metrics: null,
  tickets: [],
  slaReport: null,
  engineers: [],
  auditEvents: [],
};

const el = (id) => document.getElementById(id);

function escapeHtml(str) {
  return String(str ?? "")
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function formatSla(t) {
  if (t.status === "resolved") return "SLA MET";
  const mins = t.slaRemainingMinutes;
  if (mins < 0) return `BREACHED ${Math.abs(mins)}m ago`;
  return `${mins}m left (${t.slaState})`;
}

function showToast(message, isError = false) {
  const toast = el("admin-toast");
  toast.textContent = message;
  toast.classList.toggle("error", isError);
  toast.classList.remove("hidden");
  clearTimeout(toast._timer);
  toast._timer = setTimeout(() => toast.classList.add("hidden"), 4500);
}

async function adminFetch(url, options = {}) {
  const token = await adminState.clerk?.session?.getToken();
  if (!token) {
    throw new Error("Missing Clerk session token. Please sign in again.");
  }

  const res = await fetch(url, {
    ...options,
    headers: {
      "Content-Type": "application/json",
      ...(options.headers || {}),
      Authorization: `Bearer ${token}`,
    },
  });

  const data = await res.json();
  if (!res.ok) {
    throw new Error(data.error || `Request failed (${res.status})`);
  }
  return data;
}

function setSection(section) {
  adminState.section = section;
  const titles = {
    overview: "Overview",
    tickets: "All Tickets",
    sla: "SLA Monitor",
    engineers: "On-Call Engineers",
    audit: "Audit Trail",
  };
  el("section-title").textContent = titles[section] || "Overview";
  document.querySelectorAll(".side-link").forEach((b) => {
    b.classList.toggle("active", b.dataset.section === section);
  });
  document.querySelectorAll(".admin-section").forEach((s) => {
    s.classList.toggle("active", s.id === `section-${section}`);
  });
}

async function loadAdminOverview() {
  const data = await adminFetch("/api/admin/overview");
  adminState.metrics = data.metrics;
  adminState.tickets = Array.isArray(data.tickets) ? data.tickets : [];
  adminState.slaReport = data.slaReport;
  adminState.engineers = Array.isArray(data.engineers) ? data.engineers : [];
  adminState.auditEvents = Array.isArray(data.auditEvents) ? data.auditEvents : [];

  if (data.admin) {
    el("admin-user-label").textContent = data.admin.email || data.admin.fullName;
  }

  renderOverview();
  renderTicketsTable();
  renderSlaTable();
  renderEngineers();
  renderAuditLists();
  populateAssigneeDropdown();
}

function renderOverview() {
  const m = adminState.metrics;
  if (!m) return;
  el("ov-total").textContent = m.totalTickets;
  el("ov-p1").textContent = m.p1ActiveCount;
  el("ov-breached").textContent = m.slaBreachedCount;
  el("ov-risk").textContent = m.slaAtRiskCount;
  el("ov-escalated").textContent = m.escalatedCount;
  el("ov-mttr").textContent = `${m.averageMttrMinutes}m`;

  const total = Math.max(1, adminState.tickets.length);
  const sevCounts = { P1: 0, P2: 0, P3: 0, P4: 0 };
  for (const t of adminState.tickets) {
    sevCounts[t.severity] = (sevCounts[t.severity] || 0) + 1;
  }

  const rows = [
    ["P1 Critical", sevCounts.P1, "crimson"],
    ["P2 High", sevCounts.P2, "amber"],
    ["P3 Medium", sevCounts.P3, ""],
    ["Open", m.openCount, "amber"],
    ["Investigating", m.investigatingCount, ""],
    ["Resolved", m.resolvedCount, "emerald"],
  ];

  el("breakdown-bars").innerHTML = rows
    .map(([label, count, color]) => {
      const pct = Math.round((count / total) * 100);
      return `
        <div class="bar-row">
          <span>${escapeHtml(label)}</span>
          <div class="bar-track"><div class="bar-fill ${color}" style="width:${pct}%"></div></div>
          <strong class="mono">${count}</strong>
        </div>
      `;
    })
    .join("");

  const urgent = adminState.tickets.filter(
    (t) => t.status !== "resolved" && (t.slaState === "BREACHED" || t.slaState === "AT_RISK")
  );
  el("ov-sla-list").innerHTML = urgent.length
    ? urgent
        .map(
          (t) => `
        <div class="mini-item">
          <div>
            <strong class="mono">${escapeHtml(t.id)}</strong> · ${escapeHtml(t.title)}
            <div class="muted">${escapeHtml(t.serviceName)} · Tier ${escapeHtml(t.escalationTier)}</div>
          </div>
          <span class="badge sla-${escapeHtml(t.slaState)}">${escapeHtml(formatSla(t))}</span>
        </div>
      `
        )
        .join("")
    : `<p class="muted">All active tickets are within healthy SLA windows.</p>`;
}

function formatStatus(status) {
  const map = {
    open: { label: "Open", icon: "●", cls: "status-open" },
    investigating: { label: "Investigating", icon: "●", cls: "status-investigating" },
    escalated: { label: "Escalated", icon: "▲", cls: "status-escalated" },
    resolved: { label: "Resolved", icon: "✓", cls: "status-resolved" },
  };
  const s = map[status] || { label: status, icon: "●", cls: "status-open" };
  return `<span class="badge ${s.cls}"><span class="status-dot-icon">${s.icon}</span> ${escapeHtml(s.label)}</span>`;
}

function renderTicketsTable() {
  const search = el("ticket-search").value.trim().toLowerCase();
  const statusF = el("ticket-status-filter").value;
  const sevF = el("ticket-severity-filter").value;

  const filtered = adminState.tickets.filter((t) => {
    if (statusF !== "all" && t.status !== statusF) return false;
    if (sevF !== "all" && t.severity !== sevF) return false;
    if (search) {
      const hay = `${t.id} ${t.title} ${t.serviceName} ${t.assigneeEngineer} ${t.reporterEmail}`.toLowerCase();
      if (!hay.includes(search)) return false;
    }
    return true;
  });

  // Always show the most recently created tickets on top
  filtered.sort((a, b) => {
    const timeA = a.createdAtIso ? new Date(a.createdAtIso).getTime() : 0;
    const timeB = b.createdAtIso ? new Date(b.createdAtIso).getTime() : 0;
    if (timeB !== timeA) return timeB - timeA;
    const numA = parseInt(String(a.id || "").replace(/\D/g, ""), 10) || 0;
    const numB = parseInt(String(b.id || "").replace(/\D/g, ""), 10) || 0;
    return numB - numA;
  });

  const tbody = el("tickets-tbody");
  if (filtered.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="muted text-center" style="padding: 32px 16px;">No matching incidents found.</td></tr>`;
    return;
  }

  tbody.innerHTML = filtered
    .map((t) => {
      const resolved = t.status === "resolved";
      return `
        <tr>
          <td class="col-id mono"><span class="id-badge">${escapeHtml(t.id)}</span></td>
          <td class="col-incident">
            <div class="incident-title">${escapeHtml(t.title)}</div>
            <div class="incident-meta">
              <span class="meta-pill meta-service-pill">
                <span class="meta-k">service:</span>
                <strong class="meta-v mono">${escapeHtml(t.serviceName)}</strong>
              </span>
              <span class="meta-sep">&middot;</span>
              <span class="meta-pill meta-reporter-pill">
                <span class="meta-k">reporter:</span>
                <span class="meta-v">${escapeHtml(t.reporterEmail)}</span>
              </span>
            </div>
          </td>
          <td class="col-sev"><span class="badge sev-${escapeHtml(t.severity)}">${escapeHtml(t.severity)}</span></td>
          <td class="col-status">${formatStatus(t.status)}</td>
          <td class="col-sla"><span class="badge sla-${escapeHtml(t.slaState)}">${escapeHtml(formatSla(t))}</span></td>
          <td class="col-tier"><span class="tier-pill mono">${escapeHtml(t.escalationTier)}</span></td>
          <td class="col-assignee">${t.assigneeEngineer ? `<span class="assignee-pill">${escapeHtml(t.assigneeEngineer)}</span>` : '<span class="muted">Unassigned</span>'}</td>
          <td class="col-actions">
            <div class="row-actions">
              <button class="btn btn-secondary btn-xs act-edit" data-id="${escapeHtml(t.id)}" type="button" title="Edit Ticket">Edit</button>
              ${!resolved ? `<button class="btn btn-warn btn-xs act-escalate" data-id="${escapeHtml(t.id)}" type="button" title="Escalate to higher tier">Escalate</button>` : ""}
              ${!resolved ? `<button class="btn btn-primary btn-xs act-resolve" data-id="${escapeHtml(t.id)}" type="button" title="Resolve incident">Resolve</button>` : ""}
              <button class="btn btn-danger btn-xs act-delete" data-id="${escapeHtml(t.id)}" type="button" title="Delete ticket">Delete</button>
            </div>
          </td>
        </tr>
      `;
    })
    .join("");

  tbody.querySelectorAll(".act-edit").forEach((b) => b.addEventListener("click", () => openEditModal(b.dataset.id)));
  tbody.querySelectorAll(".act-escalate").forEach((b) => b.addEventListener("click", () => escalateTicket(b.dataset.id)));
  tbody.querySelectorAll(".act-resolve").forEach((b) => b.addEventListener("click", () => openResolveModal(b.dataset.id)));
  tbody.querySelectorAll(".act-delete").forEach((b) => b.addEventListener("click", () => deleteTicket(b.dataset.id)));
}

function renderSlaTable() {
  const items = adminState.slaReport?.items || [];
  const tbody = el("sla-tbody");
  if (items.length === 0) {
    tbody.innerHTML = `<tr><td colspan="8" class="muted text-center" style="padding: 32px 16px;">No active incidents.</td></tr>`;
    return;
  }

  tbody.innerHTML = items
    .map(
      (i) => `
      <tr>
        <td class="col-id mono"><span class="id-badge">${escapeHtml(i.ticketId)}</span></td>
        <td class="col-incident"><strong>${escapeHtml(i.title)}</strong></td>
        <td><span class="mono">${escapeHtml(i.serviceName)}</span></td>
        <td class="col-sev"><span class="badge sev-${escapeHtml(i.severity)}">${escapeHtml(i.severity)}</span></td>
        <td class="col-tier"><span class="tier-pill mono">${escapeHtml(i.escalationTier)}</span></td>
        <td class="col-assignee">${i.assigneeEngineer ? `<span class="assignee-pill">${escapeHtml(i.assigneeEngineer)}</span>` : '<span class="muted">Unassigned</span>'}</td>
        <td class="col-sla"><span class="badge sla-${escapeHtml(i.slaState)}">${i.slaRemainingMinutes < 0 ? `BREACHED ${Math.abs(i.slaRemainingMinutes)}m ago` : `${i.slaRemainingMinutes}m left (${i.slaState})`}</span></td>
        <td class="col-actions"><button class="btn btn-warn btn-xs sla-esc-btn" data-id="${escapeHtml(i.ticketId)}" type="button">Escalate</button></td>
      </tr>
    `
    )
    .join("");

  tbody.querySelectorAll(".sla-esc-btn").forEach((b) => b.addEventListener("click", () => escalateTicket(b.dataset.id)));
}

function renderEngineers() {
  el("engineers-grid").innerHTML = adminState.engineers
    .map(
      (eng) => `
      <div class="eng-card">
        <div class="panel-head">
          <strong>${escapeHtml(eng.name)}</strong>
          <span class="badge sev-P3">${escapeHtml(eng.tier)}</span>
        </div>
        <div class="muted">${escapeHtml(eng.role)}</div>
        <div class="muted" style="margin-top:6px;">Specialties: <code>${escapeHtml(eng.specialty)}</code></div>
        <div style="margin-top:10px;font-size:0.84rem;">Active tickets: <strong class="mono">${eng.activeTicketCount}</strong></div>
      </div>
    `
    )
    .join("");
}

function renderAuditLists() {
  const renderRows = (events) =>
    events.length
      ? events
          .map(
            (ev) => `
          <div class="audit-row">
            <div>
              <strong class="mono">${escapeHtml(ev.ticketId)}</strong> · <strong>${escapeHtml(ev.action)}</strong>
              <div>${escapeHtml(ev.details)}</div>
            </div>
            <div class="muted mono">${escapeHtml(ev.actor)}</div>
          </div>
        `
          )
          .join("")
      : `<p class="muted">No audit events yet.</p>`;

  el("ov-audit-list").innerHTML = renderRows(adminState.auditEvents.slice(0, 6));
  el("full-audit-list").innerHTML = renderRows(adminState.auditEvents);
}

function populateAssigneeDropdown() {
  const select = el("edit-assignee");
  select.innerHTML = ['<option value="">Unassigned</option>']
    .concat(adminState.engineers.map((e) => `<option value="${escapeHtml(e.name)}">${escapeHtml(e.name)} (${escapeHtml(e.tier)})</option>`))
    .join("");
}

function openEditModal(ticketId) {
  const t = adminState.tickets.find((x) => x.id === ticketId);
  if (!t) return;
  const f = el("edit-form");
  el("edit-id-label").textContent = t.id;
  f.elements.ticketId.value = t.id;
  f.elements.title.value = t.title;
  f.elements.serviceName.value = t.serviceName;
  f.elements.severity.value = t.severity;
  f.elements.status.value = t.status;
  f.elements.escalationTier.value = t.escalationTier;
  f.elements.assigneeEngineer.value = t.assigneeEngineer || "";
  f.elements.description.value = t.description;
  el("edit-modal").showModal();
}

function openResolveModal(ticketId) {
  const f = el("resolve-form");
  el("resolve-id-label").textContent = ticketId;
  f.elements.ticketId.value = ticketId;
  f.elements.rootCause.value = "";
  f.elements.resolutionSummary.value = "";
  el("resolve-modal").showModal();
}

async function escalateTicket(ticketId) {
  const t = adminState.tickets.find((x) => x.id === ticketId);
  const nextTier = t?.escalationTier === "L1" ? "L2" : t?.escalationTier === "L2" ? "L3" : "IC";
  try {
    await adminFetch(`/api/admin/tickets/${encodeURIComponent(ticketId)}/escalate`, {
      method: "POST",
      body: JSON.stringify({ targetTier: nextTier, escalationReason: "Admin dashboard escalation" }),
    });
    showToast(`Escalated ${ticketId} to ${nextTier}.`);
    await loadAdminOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function deleteTicket(ticketId) {
  if (!window.confirm(`Permanently delete ticket ${ticketId}?`)) return;
  try {
    await adminFetch(`/api/admin/tickets/${encodeURIComponent(ticketId)}`, {
      method: "DELETE",
      body: JSON.stringify({ reason: "Removed by admin" }),
    });
    showToast(`Deleted ticket ${ticketId}.`);
    await loadAdminOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

async function bulkEscalateBreached() {
  const breached = adminState.tickets.filter((t) => t.status !== "resolved" && t.slaState === "BREACHED");
  if (breached.length === 0) {
    showToast("No active SLA-breached tickets to escalate.");
    return;
  }
  try {
    for (const t of breached) {
      await adminFetch(`/api/admin/tickets/${encodeURIComponent(t.id)}/escalate`, {
        method: "POST",
        body: JSON.stringify({ targetTier: "IC", escalationReason: "Bulk SLA breach escalation" }),
      });
    }
    showToast(`Escalated ${breached.length} breached ticket(s) to IC.`);
    await loadAdminOverview();
  } catch (err) {
    showToast(err.message, true);
  }
}

function loadScript(src, attrs = {}) {
  return new Promise((resolve, reject) => {
    const script = document.createElement("script");
    script.src = src;
    script.async = true;
    for (const [k, v] of Object.entries(attrs)) {
      if (k === "crossOrigin") script.crossOrigin = v;
      else script.setAttribute(k, v);
    }
    script.onload = () => resolve();
    script.onerror = () => reject(new Error(`Failed to load script: ${src}`));
    document.head.appendChild(script);
  });
}

async function loadClerkWithUi(publishableKey) {
  const clerkDomain = atob(publishableKey.split("_")[2]).slice(0, -1);

  if (!window.__internal_ClerkUICtor) {
    await loadScript(`https://${clerkDomain}/npm/@clerk/ui@1/dist/ui.browser.js`, {
      crossOrigin: "anonymous",
    });
  }

  if (!window.Clerk) {
    window.__clerk_publishable_key = publishableKey;
    await loadScript("/vendor/clerk/clerk.browser.js", {
      "data-clerk-publishable-key": publishableKey,
    });
  }

  const clerk = typeof window.Clerk === "function" ? new window.Clerk(publishableKey) : window.Clerk;
  await clerk.load({
    ui: { ClerkUI: window.__internal_ClerkUICtor },
  });
  return clerk;
}

async function initAuthAndDashboard() {
  const cfg = await (await fetch("/api/auth/config")).json();
  if (!cfg.clerkEnabled || !cfg.publishableKey) {
    el("clerk-setup-missing").classList.remove("hidden");
    return;
  }

  try {
    const clerk = await loadClerkWithUi(cfg.publishableKey);
    adminState.clerk = clerk;

    let lastSignedIn = null;
    const renderAuthState = async () => {
      const signedIn = Boolean(clerk.isSignedIn);
      if (signedIn === lastSignedIn) return;
      lastSignedIn = signedIn;

      if (signedIn) {
        el("auth-gate").classList.add("hidden");
        el("admin-shell").classList.remove("hidden");
        el("clerk-sign-in").innerHTML = "";
        clerk.mountUserButton(el("clerk-user-button"), { afterSignOutUrl: "/admin" });
        try {
          await loadAdminOverview();
        } catch (err) {
          el("admin-shell").classList.add("hidden");
          el("auth-gate").classList.remove("hidden");
          el("clerk-auth-error").textContent = err.message;
          el("clerk-auth-error").classList.remove("hidden");
        }
      } else {
        el("admin-shell").classList.add("hidden");
        el("auth-gate").classList.remove("hidden");
        el("clerk-user-button").innerHTML = "";
        clerk.mountSignIn(el("clerk-sign-in"), {
          forceRedirectUrl: "/admin",
          fallbackRedirectUrl: "/admin",
        });
      }
    };

    await renderAuthState();
    clerk.addListener(() => {
      renderAuthState();
    });
  } catch (err) {
    el("clerk-auth-error").textContent = err.message;
    el("clerk-auth-error").classList.remove("hidden");
  }
}

document.querySelectorAll(".side-link").forEach((btn) => {
  btn.addEventListener("click", () => setSection(btn.dataset.section));
});

document.querySelectorAll("[data-close]").forEach((btn) => {
  btn.addEventListener("click", () => el(btn.dataset.close).close());
});

el("admin-refresh-btn").addEventListener("click", () => loadAdminOverview().catch((e) => showToast(e.message, true)));
el("admin-create-btn").addEventListener("click", () => el("create-modal").showModal());
el("ov-bulk-escalate").addEventListener("click", bulkEscalateBreached);
el("tickets-bulk-escalate").addEventListener("click", bulkEscalateBreached);
el("sla-bulk-escalate").addEventListener("click", bulkEscalateBreached);

el("ticket-search").addEventListener("input", renderTicketsTable);
el("ticket-status-filter").addEventListener("change", renderTicketsTable);
el("ticket-severity-filter").addEventListener("change", renderTicketsTable);

el("create-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    const res = await adminFetch("/api/admin/tickets", { method: "POST", body: JSON.stringify(payload) });
    el("create-modal").close();
    e.target.reset();
    showToast(`Created ${res.ticket?.id || "ticket"}.`);
    await loadAdminOverview();
  } catch (err) {
    showToast(err.message, true);
  }
});

el("edit-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    await adminFetch(`/api/admin/tickets/${encodeURIComponent(payload.ticketId)}`, {
      method: "PATCH",
      body: JSON.stringify(payload),
    });
    el("edit-modal").close();
    showToast(`Updated ${payload.ticketId}.`);
    await loadAdminOverview();
  } catch (err) {
    showToast(err.message, true);
  }
});

el("resolve-form").addEventListener("submit", async (e) => {
  e.preventDefault();
  const payload = Object.fromEntries(new FormData(e.target).entries());
  try {
    await adminFetch(`/api/admin/tickets/${encodeURIComponent(payload.ticketId)}/resolve`, {
      method: "POST",
      body: JSON.stringify(payload),
    });
    el("resolve-modal").close();
    showToast(`Resolved ${payload.ticketId}.`);
    await loadAdminOverview();
  } catch (err) {
    showToast(err.message, true);
  }
});

function setupCopyButtons() {
  document.querySelectorAll(".btn-copy").forEach((btn) => {
    btn.addEventListener("click", async () => {
      const targetId = btn.getAttribute("data-target");
      const targetInput = document.getElementById(targetId);
      if (!targetInput) return;
      const textToCopy = targetInput.value || targetInput.textContent || "";
      try {
        await navigator.clipboard.writeText(textToCopy);
      } catch (err) {
        targetInput.focus();
        targetInput.select?.();
        document.execCommand("copy");
      }
      const label = btn.querySelector(".copy-lbl");
      const icon = btn.querySelector(".copy-icon");
      const origText = label ? label.textContent : "Copy";
      if (label) label.textContent = "Copied!";
      if (icon) icon.textContent = "✓";
      btn.classList.add("copied");
      setTimeout(() => {
        if (label) label.textContent = origText;
        if (icon) icon.textContent = "⎘";
        btn.classList.remove("copied");
      }, 2000);
    });
  });
}

function setReactInputValue(input, value) {
  const nativeSetter = Object.getOwnPropertyDescriptor(window.HTMLInputElement.prototype, "value")?.set;
  if (nativeSetter) {
    nativeSetter.call(input, value);
  } else {
    input.value = value;
  }
  input.dispatchEvent(new Event("input", { bubbles: true }));
  input.dispatchEvent(new Event("change", { bubbles: true }));
}

function setupAutoFillButtons() {
  const fillEmailBtn = el("btn-fill-email");
  const fillPassBtn = el("btn-fill-pass");

  if (fillEmailBtn) {
    fillEmailBtn.addEventListener("click", () => {
      const emailVal = el("demo-email-val")?.value || "admin@opspulse.dev";
      const targetInput = document.querySelector("#clerk-sign-in input[name='identifier'], #clerk-sign-in input[type='email'], #clerk-sign-in input");
      if (targetInput) {
        setReactInputValue(targetInput, emailVal);
        targetInput.focus();
        const lbl = fillEmailBtn.querySelector(".fill-lbl");
        const icon = fillEmailBtn.querySelector(".fill-icon");
        if (lbl) lbl.textContent = "Filled!";
        if (icon) icon.textContent = "✓";
        fillEmailBtn.classList.add("filled");
        setTimeout(() => {
          if (lbl) lbl.textContent = "Auto-Fill";
          if (icon) icon.textContent = "⚡";
          fillEmailBtn.classList.remove("filled");
        }, 1500);
      } else {
        navigator.clipboard?.writeText(emailVal);
      }
    });
  }

  if (fillPassBtn) {
    fillPassBtn.addEventListener("click", () => {
      const passVal = el("demo-pass-val")?.value || "OpsPulseAdmin2026!";
      const targetInput = document.querySelector("#clerk-sign-in input[name='password'], #clerk-sign-in input[type='password']");
      if (targetInput) {
        setReactInputValue(targetInput, passVal);
        targetInput.focus();
        const lbl = fillPassBtn.querySelector(".fill-lbl");
        const icon = fillPassBtn.querySelector(".fill-icon");
        if (lbl) lbl.textContent = "Filled!";
        if (icon) icon.textContent = "✓";
        fillPassBtn.classList.add("filled");
        setTimeout(() => {
          if (lbl) lbl.textContent = "Auto-Fill";
          if (icon) icon.textContent = "⚡";
          fillPassBtn.classList.remove("filled");
        }, 1500);
      } else {
        navigator.clipboard?.writeText(passVal);
      }
    });
  }
}

function setupOneClickDemoLogin() {
  const btn = el("btn-one-click-login");
  if (!btn) return;

  btn.addEventListener("click", async () => {
    const origHtml = btn.innerHTML;
    btn.disabled = true;
    btn.innerHTML = `<span class="btn-one-click-icon">⏳</span><span>Authenticating as Admin...</span>`;

    const emailVal = el("demo-email-val")?.value || "admin@opspulse.dev";
    const passVal = el("demo-pass-val")?.value || "OpsPulseAdmin2026!";

    // Strategy 1: Attempt direct Clerk SDK signIn
    try {
      const clerk = adminState.clerk || window.Clerk;
      if (clerk && clerk.client && typeof clerk.client.signIn?.create === "function") {
        const res = await clerk.client.signIn.create({
          identifier: emailVal,
          password: passVal,
        });
        if (res.status === "complete" && res.createdSessionId) {
          await clerk.setActive({ session: res.createdSessionId });
          btn.innerHTML = `<span class="btn-one-click-icon">✓</span><span>Welcome, Admin! Entering...</span>`;
          return;
        }
      }
    } catch (sdkErr) {
      console.warn("Clerk direct programmatic sign-in:", sdkErr);
    }

    // Strategy 2: If Clerk is displaying an input on the current step, inject and auto-click
    try {
      const passInput = document.querySelector("#clerk-sign-in input[name='password'], #clerk-sign-in input[type='password']");
      if (passInput) {
        setReactInputValue(passInput, passVal);
        passInput.focus();
        const submitBtn = document.querySelector("#clerk-sign-in button[type='submit'], #clerk-sign-in .cl-formButtonPrimary");
        if (submitBtn) {
          submitBtn.click();
          btn.innerHTML = `<span class="btn-one-click-icon">✓</span><span>Submitting Password...</span>`;
          return;
        }
      }

      const idInput = document.querySelector("#clerk-sign-in input[name='identifier'], #clerk-sign-in input[type='email'], #clerk-sign-in input");
      if (idInput) {
        setReactInputValue(idInput, emailVal);
        idInput.focus();
        const submitBtn = document.querySelector("#clerk-sign-in button[type='submit'], #clerk-sign-in .cl-formButtonPrimary");
        if (submitBtn) {
          submitBtn.click();
          btn.innerHTML = `<span class="btn-one-click-icon">✓</span><span>Email Injected! Click Again for Password</span>`;
          setTimeout(() => {
            btn.disabled = false;
            btn.innerHTML = `<span class="btn-one-click-icon">⚡</span><span>1-Click: Inject Password &amp; Submit</span>`;
          }, 1200);
          return;
        }
      }

      await navigator.clipboard?.writeText(emailVal);
      btn.innerHTML = `<span class="btn-one-click-icon">✓</span><span>Email Copied! Paste in Form</span>`;
    } catch (e) {
      console.error("Auto-inject error:", e);
      btn.innerHTML = `<span class="btn-one-click-icon">ℹ</span><span>Use Copy Buttons Below</span>`;
    } finally {
      setTimeout(() => {
        if (btn.disabled) {
          btn.disabled = false;
          btn.innerHTML = origHtml;
        }
      }, 3500);
    }
  });
}

setupCopyButtons();
setupAutoFillButtons();
setupOneClickDemoLogin();

initAuthAndDashboard();

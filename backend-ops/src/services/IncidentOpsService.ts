import { getDb, rowsToObjects, saveDb } from "../internal/db";

interface Ticket {
  id: string;
  title: string;
  description: string;
  serviceName: string;
  reporterEmail: string;
  severity: string;
  status: string;
  assigneeEngineer: string;
  escalationTier: string;
  slaMinutes: number;
  slaDeadlineIso: string;
  slaRemainingMinutes: number;
  slaState: string;
  createdAtIso: string;
  updatedAtIso: string;
  resolvedAtIso: string;
  rootCause: string;
  resolutionSummary: string;
}

interface AuditEvent {
  id: number;
  ticketId: string;
  action: string;
  actor: string;
  details: string;
  createdAtIso: string;
}

interface Engineer {
  id: string;
  name: string;
  role: string;
  specialty: string;
  tier: string;
  onCall: boolean;
  email: string;
  activeTicketCount: number;
}

interface RawTicketRow {
  id: string;
  title: string;
  description: string;
  service_name: string;
  reporter_email: string;
  severity: string;
  status: string;
  assignee_engineer: string;
  escalation_tier: string;
  sla_minutes: number;
  sla_deadline_iso: string;
  created_at_iso: string;
  updated_at_iso: string;
  resolved_at_iso: string;
  root_cause: string;
  resolution_summary: string;
}

interface RawAuditRow {
  id: number;
  ticket_id: string;
  action: string;
  actor: string;
  details: string;
  created_at_iso: string;
}

interface RawEngineerRow {
  id: string;
  name: string;
  role: string;
  specialty: string;
  tier: string;
  on_call: number;
  email: string;
}

const SLA_BY_SEVERITY: Record<string, number> = {
  P1: 15,
  P2: 60,
  P3: 240,
  P4: 1440,
};

const VALID_SEVERITIES = new Set(["P1", "P2", "P3", "P4"]);
const VALID_STATUSES = new Set(["open", "investigating", "escalated", "resolved"]);
const VALID_TIERS = new Set(["L1", "L2", "L3", "IC"]);

function normalizeSeverity(input: string): string {
  const norm = (input || "P3").trim().toUpperCase();
  if (!VALID_SEVERITIES.has(norm)) {
    throw new Error(`Invalid severity '${input}'. Allowed values: P1, P2, P3, P4.`);
  }
  return norm;
}

function computeSla(slaDeadlineIso: string, status: string): { remainingMinutes: number; slaState: string } {
  if (status === "resolved") {
    return { remainingMinutes: 0, slaState: "MET" };
  }
  const diffMs = Date.parse(slaDeadlineIso) - Date.now();
  const remainingMinutes = Math.round(diffMs / 60_000);
  if (remainingMinutes < 0) {
    return { remainingMinutes, slaState: "BREACHED" };
  }
  if (remainingMinutes <= 15) {
    return { remainingMinutes, slaState: "AT_RISK" };
  }
  return { remainingMinutes, slaState: "OK" };
}

function mapTicket(row: RawTicketRow): Ticket {
  const { remainingMinutes, slaState } = computeSla(row.sla_deadline_iso, row.status);
  return {
    id: row.id,
    title: row.title,
    description: row.description,
    serviceName: row.service_name,
    reporterEmail: row.reporter_email,
    severity: row.severity,
    status: row.status,
    assigneeEngineer: row.assignee_engineer,
    escalationTier: row.escalation_tier,
    slaMinutes: Number(row.sla_minutes),
    slaDeadlineIso: row.sla_deadline_iso,
    slaRemainingMinutes: remainingMinutes,
    slaState,
    createdAtIso: row.created_at_iso,
    updatedAtIso: row.updated_at_iso,
    resolvedAtIso: row.resolved_at_iso,
    rootCause: row.root_cause,
    resolutionSummary: row.resolution_summary,
  };
}

function mapAudit(row: RawAuditRow): AuditEvent {
  return {
    id: Number(row.id),
    ticketId: row.ticket_id,
    action: row.action,
    actor: row.actor,
    details: row.details,
    createdAtIso: row.created_at_iso,
  };
}

/**
 * Incident & Support Ops backend service.
 * Public static methods are automatically discovered and exposed as MCP tools by Graftcode Gateway (gg).
 * Methods return JSON strings so Graftcode Gateway's MCP endpoint serializes full structured payloads cleanly.
 */
export class IncidentOpsService {
  /**
   * Create a new incident or support ticket, compute its SLA deadline, and record an audit event. Returns JSON ticket object.
   */
  static async createTicket(
    title: string,
    description: string,
    reporterEmail: string,
    serviceName: string,
    requestedSeverity: string
  ): Promise<string> {
    if (!title || !title.trim()) {
      throw new Error("Ticket title is required.");
    }
    if (!serviceName || !serviceName.trim()) {
      throw new Error("Service name is required.");
    }

    const severity = normalizeSeverity(requestedSeverity);
    const slaMinutes = SLA_BY_SEVERITY[severity];
    const nowMs = Date.now();
    const nowIso = new Date(nowMs).toISOString();
    const deadlineIso = new Date(nowMs + slaMinutes * 60_000).toISOString();

    const db = await getDb();
    const maxRows = rowsToObjects<{ maxNum: number }>(
      db,
      "SELECT COALESCE(MAX(CAST(REPLACE(id, 'INC-', '') AS INTEGER)), 1000) AS maxNum FROM tickets"
    );
    const nextNum = Number(maxRows[0]?.maxNum ?? 1000) + 1;
    const ticketId = `INC-${nextNum}`;

    db.run(
      `INSERT INTO tickets (
        id, title, description, service_name, reporter_email, severity, status,
        assignee_engineer, escalation_tier, sla_minutes, sla_deadline_iso,
        created_at_iso, updated_at_iso, resolved_at_iso, root_cause, resolution_summary
      ) VALUES (?, ?, ?, ?, ?, ?, 'open', '', 'L1', ?, ?, ?, ?, '', '', '')`,
      [
        ticketId,
        title.trim(),
        (description || "").trim(),
        serviceName.trim().toLowerCase(),
        (reporterEmail || "unknown@ops.local").trim(),
        severity,
        slaMinutes,
        deadlineIso,
        nowIso,
        nowIso,
      ]
    );

    db.run(
      "INSERT INTO audit_events (ticket_id, action, actor, details, created_at_iso) VALUES (?, 'CREATED', ?, ?, ?)",
      [
        ticketId,
        (reporterEmail || "unknown@ops.local").trim(),
        `Ticket opened as ${severity} (${slaMinutes}m SLA) for service ${serviceName.trim().toLowerCase()}.`,
        nowIso,
      ]
    );

    saveDb(db);
    const created = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [ticketId]);
    return JSON.stringify(mapTicket(created[0]));
  }

  /**
   * List incident tickets filtered by status ('all', 'open', 'investigating', 'escalated', 'resolved') and severity ('all', 'P1', 'P2', 'P3', 'P4'). Returns JSON array.
   */
  static async listTickets(statusFilter: string, severityFilter: string): Promise<string> {
    const db = await getDb();
    const statusNorm = (statusFilter || "all").trim().toLowerCase();
    const sevNorm = (severityFilter || "all").trim().toUpperCase();

    const conditions: string[] = [];
    const params: string[] = [];

    if (statusNorm !== "all" && statusNorm !== "") {
      if (!VALID_STATUSES.has(statusNorm)) {
        throw new Error(`Invalid statusFilter '${statusFilter}'. Use 'all', 'open', 'investigating', 'escalated', or 'resolved'.`);
      }
      conditions.push("status = ?");
      params.push(statusNorm);
    }

    if (sevNorm !== "ALL" && sevNorm !== "") {
      if (!VALID_SEVERITIES.has(sevNorm)) {
        throw new Error(`Invalid severityFilter '${severityFilter}'. Use 'all', 'P1', 'P2', 'P3', or 'P4'.`);
      }
      conditions.push("severity = ?");
      params.push(sevNorm);
    }

    const where = conditions.length > 0 ? `WHERE ${conditions.join(" AND ")}` : "";
    const rows = rowsToObjects<RawTicketRow>(
      db,
      `SELECT * FROM tickets ${where} ORDER BY CASE severity WHEN 'P1' THEN 1 WHEN 'P2' THEN 2 WHEN 'P3' THEN 3 ELSE 4 END, created_at_iso DESC`,
      params
    );

    return JSON.stringify(rows.map(mapTicket));
  }

  /**
   * Retrieve complete details and chronological audit timeline for a specific ticket ID (e.g. 'INC-1001'). Returns JSON object.
   */
  static async getTicketDetails(ticketId: string): Promise<string> {
    const db = await getDb();
    const id = (ticketId || "").trim().toUpperCase();
    const rows = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    if (rows.length === 0) {
      throw new Error(`Ticket '${ticketId}' was not found.`);
    }

    const events = rowsToObjects<RawAuditRow>(
      db,
      "SELECT * FROM audit_events WHERE ticket_id = ? ORDER BY id ASC",
      [id]
    );

    return JSON.stringify({
      ticket: mapTicket(rows[0]),
      auditEvents: events.map(mapAudit),
    });
  }

  /**
   * Triage a ticket by setting its confirmed severity (P1-P4), assigning an on-call engineer, and recording triage notes. Returns JSON ticket object.
   */
  static async triageAndAssign(
    ticketId: string,
    severity: string,
    assigneeEngineer: string,
    triageNotes: string
  ): Promise<string> {
    const db = await getDb();
    const id = (ticketId || "").trim().toUpperCase();
    const existing = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    if (existing.length === 0) {
      throw new Error(`Ticket '${ticketId}' was not found.`);
    }
    if (existing[0].status === "resolved") {
      throw new Error(`Ticket '${id}' is already resolved and cannot be re-triaged.`);
    }

    const confirmedSeverity = normalizeSeverity(severity);
    const slaMinutes = SLA_BY_SEVERITY[confirmedSeverity];
    const createdMs = Date.parse(existing[0].created_at_iso);
    const updatedDeadlineIso = new Date(createdMs + slaMinutes * 60_000).toISOString();
    const nowIso = new Date().toISOString();

    const engMatches = rowsToObjects<RawEngineerRow>(
      db,
      "SELECT * FROM engineers WHERE LOWER(name) = LOWER(?)",
      [(assigneeEngineer || "").trim()]
    );
    const resolvedEngineerName = engMatches[0]?.name ?? (assigneeEngineer || "").trim();
    if (!resolvedEngineerName) {
      throw new Error("assigneeEngineer is required when triaging a ticket.");
    }

    const nextStatus = existing[0].status === "escalated" ? "escalated" : "investigating";

    db.run(
      `UPDATE tickets
       SET severity = ?, sla_minutes = ?, sla_deadline_iso = ?, assignee_engineer = ?, status = ?, updated_at_iso = ?
       WHERE id = ?`,
      [confirmedSeverity, slaMinutes, updatedDeadlineIso, resolvedEngineerName, nextStatus, nowIso, id]
    );

    db.run(
      "INSERT INTO audit_events (ticket_id, action, actor, details, created_at_iso) VALUES (?, 'TRIAGED', 'ops-agent', ?, ?)",
      [
        id,
        `Severity set to ${confirmedSeverity}; assigned to ${resolvedEngineerName}. Notes: ${(triageNotes || "None").trim()}`,
        nowIso,
      ]
    );

    saveDb(db);
    const updated = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    return JSON.stringify(mapTicket(updated[0]));
  }

  /**
   * Scan all active (non-resolved) tickets for SLA breaches or at-risk deadlines (<= 15 minutes remaining). Returns JSON SLA report.
   */
  static async checkSlaBreaches(): Promise<string> {
    const db = await getDb();
    const rows = rowsToObjects<RawTicketRow>(
      db,
      "SELECT * FROM tickets WHERE status != 'resolved' ORDER BY sla_deadline_iso ASC"
    );

    let breachedCount = 0;
    let atRiskCount = 0;
    let healthyCount = 0;

    const items = rows.map((row) => {
      const mapped = mapTicket(row);
      if (mapped.slaState === "BREACHED") breachedCount += 1;
      else if (mapped.slaState === "AT_RISK") atRiskCount += 1;
      else healthyCount += 1;

      return {
        ticketId: mapped.id,
        title: mapped.title,
        serviceName: mapped.serviceName,
        severity: mapped.severity,
        status: mapped.status,
        assigneeEngineer: mapped.assigneeEngineer,
        escalationTier: mapped.escalationTier,
        slaState: mapped.slaState,
        slaRemainingMinutes: mapped.slaRemainingMinutes,
        slaDeadlineIso: mapped.slaDeadlineIso,
      };
    });

    return JSON.stringify({
      checkedAtIso: new Date().toISOString(),
      totalActive: items.length,
      breachedCount,
      atRiskCount,
      healthyCount,
      items,
    });
  }

  /**
   * Escalate an active ticket to a higher response tier ('L2', 'L3', or 'IC' for Incident Commander). Returns JSON ticket object.
   */
  static async escalateTicket(
    ticketId: string,
    escalationReason: string,
    targetTier: string
  ): Promise<string> {
    const db = await getDb();
    const id = (ticketId || "").trim().toUpperCase();
    const existing = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    if (existing.length === 0) {
      throw new Error(`Ticket '${ticketId}' was not found.`);
    }
    if (existing[0].status === "resolved") {
      throw new Error(`Ticket '${id}' is already resolved and cannot be escalated.`);
    }

    const tier = (targetTier || "L2").trim().toUpperCase();
    if (!VALID_TIERS.has(tier)) {
      throw new Error(`Invalid targetTier '${targetTier}'. Allowed values: L1, L2, L3, IC.`);
    }

    const nowIso = new Date().toISOString();
    const nextSeverity = tier === "IC" && existing[0].severity !== "P1" ? "P1" : existing[0].severity;

    db.run(
      `UPDATE tickets
       SET status = 'escalated', escalation_tier = ?, severity = ?, updated_at_iso = ?
       WHERE id = ?`,
      [tier, nextSeverity, nowIso, id]
    );

    db.run(
      "INSERT INTO audit_events (ticket_id, action, actor, details, created_at_iso) VALUES (?, 'ESCALATED', 'ops-agent', ?, ?)",
      [
        id,
        `Escalated to ${tier}${nextSeverity !== existing[0].severity ? ` (promoted to ${nextSeverity})` : ""}. Reason: ${(escalationReason || "SLA risk").trim()}`,
        nowIso,
      ]
    );

    saveDb(db);
    const updated = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    return JSON.stringify(mapTicket(updated[0]));
  }

  /**
   * Resolve a ticket with root cause analysis and resolution summary. Returns JSON ticket object.
   */
  static async resolveTicket(
    ticketId: string,
    rootCause: string,
    resolutionSummary: string
  ): Promise<string> {
    const db = await getDb();
    const id = (ticketId || "").trim().toUpperCase();
    const existing = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    if (existing.length === 0) {
      throw new Error(`Ticket '${ticketId}' was not found.`);
    }
    if (existing[0].status === "resolved") {
      throw new Error(`Ticket '${id}' is already resolved.`);
    }
    if (!resolutionSummary || !resolutionSummary.trim()) {
      throw new Error("resolutionSummary is required to resolve a ticket.");
    }

    const nowIso = new Date().toISOString();
    db.run(
      `UPDATE tickets
       SET status = 'resolved', root_cause = ?, resolution_summary = ?, resolved_at_iso = ?, updated_at_iso = ?
       WHERE id = ?`,
      [(rootCause || "Confirmed mitigation").trim(), resolutionSummary.trim(), nowIso, nowIso, id]
    );

    db.run(
      "INSERT INTO audit_events (ticket_id, action, actor, details, created_at_iso) VALUES (?, 'RESOLVED', 'ops-agent', ?, ?)",
      [
        id,
        `Resolved. Root cause: ${(rootCause || "Confirmed mitigation").trim()}. Summary: ${resolutionSummary.trim()}`,
        nowIso,
      ]
    );

    saveDb(db);
    const updated = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    return JSON.stringify(mapTicket(updated[0]));
  }

  /**
   * List all engineers on the on-call roster along with their specialty services, tier, and current active ticket load. Returns JSON array.
   */
  static async listOnCallEngineers(): Promise<string> {
    const db = await getDb();
    const engineers = rowsToObjects<RawEngineerRow>(db, "SELECT * FROM engineers ORDER BY tier DESC, name ASC");
    const activeCounts = rowsToObjects<{ assignee_engineer: string; cnt: number }>(
      db,
      "SELECT assignee_engineer, COUNT(*) AS cnt FROM tickets WHERE status != 'resolved' AND assignee_engineer != '' GROUP BY assignee_engineer"
    );
    const countMap = new Map<string, number>();
    for (const row of activeCounts) {
      countMap.set(row.assignee_engineer.toLowerCase(), Number(row.cnt));
    }

    const list: Engineer[] = engineers.map((eng) => ({
      id: eng.id,
      name: eng.name,
      role: eng.role,
      specialty: eng.specialty,
      tier: eng.tier,
      onCall: Number(eng.on_call) === 1,
      email: eng.email,
      activeTicketCount: countMap.get(eng.name.toLowerCase()) ?? 0,
    }));

    return JSON.stringify(list);
  }

  /**
   * Compute live operational KPIs including ticket counts by status, SLA risk/breach totals, and average MTTR. Returns JSON object.
   */
  static async getOpsDashboardMetrics(): Promise<string> {
    const db = await getDb();
    const rows = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets");
    const tickets = rows.map(mapTicket);

    let openCount = 0;
    let investigatingCount = 0;
    let escalatedCount = 0;
    let resolvedCount = 0;
    let p1ActiveCount = 0;
    let slaBreachedCount = 0;
    let slaAtRiskCount = 0;
    let mttrSum = 0;

    for (const t of tickets) {
      if (t.status === "open") openCount += 1;
      else if (t.status === "investigating") investigatingCount += 1;
      else if (t.status === "escalated") escalatedCount += 1;
      else if (t.status === "resolved") resolvedCount += 1;

      if (t.status !== "resolved" && t.severity === "P1") p1ActiveCount += 1;
      if (t.slaState === "BREACHED") slaBreachedCount += 1;
      if (t.slaState === "AT_RISK") slaAtRiskCount += 1;

      if (t.status === "resolved" && t.resolvedAtIso) {
        const diffMin = Math.max(0, Math.round((Date.parse(t.resolvedAtIso) - Date.parse(t.createdAtIso)) / 60_000));
        mttrSum += diffMin;
      }
    }

    return JSON.stringify({
      totalTickets: tickets.length,
      openCount,
      investigatingCount,
      escalatedCount,
      resolvedCount,
      p1ActiveCount,
      slaBreachedCount,
      slaAtRiskCount,
      averageMttrMinutes: resolvedCount > 0 ? Math.round(mttrSum / resolvedCount) : 0,
    });
  }

  /**
   * Admin update of ticket fields (title, description, serviceName, severity, status, assigneeEngineer, escalationTier). Returns JSON ticket object.
   */
  static async updateTicket(
    ticketId: string,
    title: string,
    description: string,
    serviceName: string,
    severity: string,
    status: string,
    assigneeEngineer: string,
    escalationTier: string
  ): Promise<string> {
    const db = await getDb();
    const id = (ticketId || "").trim().toUpperCase();
    const existing = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    if (existing.length === 0) {
      throw new Error(`Ticket '${ticketId}' was not found.`);
    }

    const row = existing[0];
    const nextTitle = (title || row.title).trim();
    const nextDesc = (description !== undefined ? description : row.description).trim();
    const nextService = (serviceName || row.service_name).trim().toLowerCase();
    const nextSeverity = normalizeSeverity(severity || row.severity);
    const nextStatus = (status || row.status).trim().toLowerCase();
    if (!VALID_STATUSES.has(nextStatus)) {
      throw new Error(`Invalid status '${status}'. Allowed: open, investigating, escalated, resolved.`);
    }
    const nextTier = (escalationTier || row.escalation_tier).trim().toUpperCase();
    if (!VALID_TIERS.has(nextTier)) {
      throw new Error(`Invalid escalationTier '${escalationTier}'. Allowed: L1, L2, L3, IC.`);
    }

    const nextAssignee = (assigneeEngineer !== undefined ? assigneeEngineer : row.assignee_engineer).trim();
    const slaMinutes = SLA_BY_SEVERITY[nextSeverity];
    const slaDeadlineIso = new Date(Date.parse(row.created_at_iso) + slaMinutes * 60_000).toISOString();
    const nowIso = new Date().toISOString();
    const nextResolvedAt =
      nextStatus === "resolved" ? row.resolved_at_iso || nowIso : "";

    db.run(
      `UPDATE tickets
       SET title = ?, description = ?, service_name = ?, severity = ?, status = ?,
           assignee_engineer = ?, escalation_tier = ?, sla_minutes = ?, sla_deadline_iso = ?,
           resolved_at_iso = ?, updated_at_iso = ?
       WHERE id = ?`,
      [
        nextTitle,
        nextDesc,
        nextService,
        nextSeverity,
        nextStatus,
        nextAssignee,
        nextTier,
        slaMinutes,
        slaDeadlineIso,
        nextResolvedAt,
        nowIso,
        id,
      ]
    );

    db.run(
      "INSERT INTO audit_events (ticket_id, action, actor, details, created_at_iso) VALUES (?, 'ADMIN_UPDATED', 'admin-panel', ?, ?)",
      [
        id,
        `Updated fields: status=${nextStatus}, severity=${nextSeverity}, tier=${nextTier}, assignee=${nextAssignee || "Unassigned"}.`,
        nowIso,
      ]
    );

    saveDb(db);
    const updated = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    return JSON.stringify(mapTicket(updated[0]));
  }

  /**
   * Permanently delete a ticket and its audit timeline by ticket ID. Returns JSON confirmation object.
   */
  static async deleteTicket(ticketId: string, reason: string): Promise<string> {
    const db = await getDb();
    const id = (ticketId || "").trim().toUpperCase();
    const existing = rowsToObjects<RawTicketRow>(db, "SELECT * FROM tickets WHERE id = ?", [id]);
    if (existing.length === 0) {
      throw new Error(`Ticket '${ticketId}' was not found.`);
    }

    db.run("DELETE FROM audit_events WHERE ticket_id = ?", [id]);
    db.run("DELETE FROM tickets WHERE id = ?", [id]);
    saveDb(db);

    return JSON.stringify({
      deleted: true,
      ticketId: id,
      reason: (reason || "Removed by admin").trim(),
      deletedAtIso: new Date().toISOString(),
    });
  }

  /**
   * List recent chronological audit events across all tickets for the Admin Dashboard. Returns JSON array.
   */
  static async listAuditEvents(limit: string): Promise<string> {
    const db = await getDb();
    const parsedLimit = Math.min(200, Math.max(1, Number.parseInt(limit || "50", 10) || 50));
    const rows = rowsToObjects<RawAuditRow>(
      db,
      "SELECT * FROM audit_events ORDER BY id DESC LIMIT ?",
      [parsedLimit]
    );
    return JSON.stringify(rows.map(mapAudit));
  }
}

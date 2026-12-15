import fs from "node:fs";
import path from "node:path";
import initSqlJs, { Database, SqlValue } from "sql.js";

const DATA_DIR = process.env.OPSPULSE_DATA_DIR
  ? path.resolve(process.env.OPSPULSE_DATA_DIR)
  : path.resolve(__dirname, "../../data");
const DB_FILE = path.join(DATA_DIR, "ops.sqlite");

let dbInstance: Database | null = null;
let initPromise: Promise<Database> | null = null;

function ensureDataDir(): void {
  if (!fs.existsSync(DATA_DIR)) {
    fs.mkdirSync(DATA_DIR, { recursive: true });
  }
}

export function saveDb(db: Database): void {
  ensureDataDir();
  const data = db.export();
  fs.writeFileSync(DB_FILE, Buffer.from(data));
}

function createSchema(db: Database): void {
  db.run(`
    CREATE TABLE IF NOT EXISTS engineers (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      role TEXT NOT NULL,
      specialty TEXT NOT NULL,
      tier TEXT NOT NULL,
      on_call INTEGER NOT NULL DEFAULT 1,
      email TEXT NOT NULL
    );

    CREATE TABLE IF NOT EXISTS tickets (
      id TEXT PRIMARY KEY,
      title TEXT NOT NULL,
      description TEXT NOT NULL,
      service_name TEXT NOT NULL,
      reporter_email TEXT NOT NULL,
      severity TEXT NOT NULL,
      status TEXT NOT NULL,
      assignee_engineer TEXT NOT NULL DEFAULT '',
      escalation_tier TEXT NOT NULL DEFAULT 'L1',
      sla_minutes INTEGER NOT NULL,
      sla_deadline_iso TEXT NOT NULL,
      created_at_iso TEXT NOT NULL,
      updated_at_iso TEXT NOT NULL,
      resolved_at_iso TEXT NOT NULL DEFAULT '',
      root_cause TEXT NOT NULL DEFAULT '',
      resolution_summary TEXT NOT NULL DEFAULT ''
    );

    CREATE TABLE IF NOT EXISTS audit_events (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      ticket_id TEXT NOT NULL,
      action TEXT NOT NULL,
      actor TEXT NOT NULL,
      details TEXT NOT NULL,
      created_at_iso TEXT NOT NULL
    );
  `);
}

function seedInitialData(db: Database): void {
  const countRes = db.exec("SELECT COUNT(*) AS cnt FROM tickets");
  const count = Number(countRes[0]?.values[0]?.[0] ?? 0);
  if (count > 0) return;

  const now = Date.now();
  const isoOffset = (minutesOffset: number) =>
    new Date(now + minutesOffset * 60_000).toISOString();

  const engineers = [
    ["ENG-01", "Maya Lin", "Principal SRE", "payments,checkout,gateway", "L3", 1, "maya.lin@ops.local"],
    ["ENG-02", "Arjun Patel", "Staff Auth Engineer", "auth,identity,sso", "L2", 1, "arjun.patel@ops.local"],
    ["ENG-03", "Elena Rostova", "Database Reliability Engineer", "postgres,redis,analytics", "L3", 1, "elena.r@ops.local"],
    ["ENG-04", "Samir Khan", "Platform Support Engineer", "billing,notifications,webhooks", "L1", 1, "samir.khan@ops.local"],
  ];

  for (const eng of engineers) {
    db.run(
      "INSERT INTO engineers (id, name, role, specialty, tier, on_call, email) VALUES (?, ?, ?, ?, ?, ?, ?)",
      eng as SqlValue[]
    );
  }

  const tickets = [
    [
      "INC-1001",
      "Checkout gateway 502 spike in EU-West",
      "Customers see intermittent 502 Bad Gateway errors during Stripe webhook confirmation on checkout-api.",
      "checkout",
      "alerts@ops.local",
      "P1",
      "open",
      "",
      "L1",
      15,
      isoOffset(-4), // already breached by 4 mins
      isoOffset(-19),
      isoOffset(-19),
      "",
      "",
      "",
    ],
    [
      "INC-1002",
      "Auth token refresh latency exceeding 3.5s",
      "OAuth2 refresh token endpoint p95 latency jumped from 120ms to 3600ms after key rotation.",
      "auth",
      "sre-bot@ops.local",
      "P2",
      "open",
      "",
      "L1",
      60,
      isoOffset(9), // at risk (<15m left)
      isoOffset(-51),
      isoOffset(-51),
      "",
      "",
      "",
    ],
    [
      "INC-1003",
      "Redis session cache eviction storm",
      "Cluster node redis-prod-02 reached 98% memory and started evicting active session keys.",
      "redis",
      "infra-monitor@ops.local",
      "P2",
      "investigating",
      "Elena Rostova",
      "L2",
      60,
      isoOffset(35),
      isoOffset(-25),
      isoOffset(-12),
      "",
      "",
      "",
    ],
    [
      "INC-1004",
      "Monthly billing PDF export returning empty table",
      "Enterprise accounts downloading Q4 invoice PDFs receive 0-row line item summaries.",
      "billing",
      "support@acme.io",
      "P3",
      "open",
      "",
      "L1",
      240,
      isoOffset(195),
      isoOffset(-45),
      isoOffset(-45),
      "",
      "",
      "",
    ],
    [
      "INC-1005",
      "Webhook delivery retry delay on notifications worker",
      "Outbound Slack webhook queue lagged by 90 seconds during morning traffic burst; recovered automatically.",
      "notifications",
      "alerts@ops.local",
      "P4",
      "resolved",
      "Samir Khan",
      "L1",
      1440,
      isoOffset(1100),
      isoOffset(-340),
      isoOffset(-295),
      isoOffset(-295),
      "Worker pool autoscaler cooldown was too conservative (180s).",
      "Lowered cooldown to 45s and drained backlog; verified 0 pending jobs.",
    ],
  ];

  for (const t of tickets) {
    db.run(
      `INSERT INTO tickets (
        id, title, description, service_name, reporter_email, severity, status,
        assignee_engineer, escalation_tier, sla_minutes, sla_deadline_iso,
        created_at_iso, updated_at_iso, resolved_at_iso, root_cause, resolution_summary
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      t as SqlValue[]
    );
  }

  const events = [
    ["INC-1001", "CREATED", "alerts@ops.local", "Ticket opened as P1 (15m SLA) for service checkout.", isoOffset(-19)],
    ["INC-1002", "CREATED", "sre-bot@ops.local", "Ticket opened as P2 (60m SLA) for service auth.", isoOffset(-51)],
    ["INC-1003", "CREATED", "infra-monitor@ops.local", "Ticket opened as P2 (60m SLA) for service redis.", isoOffset(-25)],
    ["INC-1003", "TRIAGED", "oncall-lead", "Assigned to Elena Rostova (L2) to inspect memory fragmentation.", isoOffset(-12)],
    ["INC-1004", "CREATED", "support@acme.io", "Ticket opened as P3 (240m SLA) for service billing.", isoOffset(-45)],
    ["INC-1005", "CREATED", "alerts@ops.local", "Ticket opened as P4 (1440m SLA) for service notifications.", isoOffset(-340)],
    ["INC-1005", "RESOLVED", "Samir Khan", "Resolved in 45m after autoscaler cooldown tuning.", isoOffset(-295)],
  ];

  for (const ev of events) {
    db.run(
      "INSERT INTO audit_events (ticket_id, action, actor, details, created_at_iso) VALUES (?, ?, ?, ?, ?)",
      ev as SqlValue[]
    );
  }

  saveDb(db);
}

export async function getDb(): Promise<Database> {
  if (dbInstance) return dbInstance;
  if (initPromise) return initPromise;

  initPromise = (async () => {
    const wasmPath = require.resolve("sql.js/dist/sql-wasm.wasm");
    const SQL = await initSqlJs({
      locateFile: () => wasmPath,
    });

    ensureDataDir();
    const db = fs.existsSync(DB_FILE)
      ? new SQL.Database(fs.readFileSync(DB_FILE))
      : new SQL.Database();

    createSchema(db);
    seedInitialData(db);
    dbInstance = db;
    return db;
  })();

  return initPromise;
}

export function rowsToObjects<T>(db: Database, sql: string, params: SqlValue[] = []): T[] {
  const stmt = db.prepare(sql);
  try {
    stmt.bind(params);
    const results: T[] = [];
    while (stmt.step()) {
      results.push(stmt.getAsObject() as T);
    }
    return results;
  } finally {
    stmt.free();
  }
}

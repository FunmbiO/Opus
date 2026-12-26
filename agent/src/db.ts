import { DatabaseSync, type StatementSync } from "node:sqlite";
import { mkdirSync } from "node:fs";
import { dirname } from "node:path";
import { config } from "./config.js";

export type Category = "jaded" | "school" | "bills" | "personal" | "junk";
export const CATEGORIES: Category[] = ["jaded", "school", "bills", "personal", "junk"];

mkdirSync(dirname(config.dbPath), { recursive: true });
export const db = new DatabaseSync(config.dbPath);

db.exec(`
PRAGMA journal_mode = WAL;
PRAGMA synchronous = NORMAL;
PRAGMA busy_timeout = 4000;

CREATE TABLE IF NOT EXISTS threads (
  id TEXT PRIMARY KEY,
  subject TEXT NOT NULL,
  sender TEXT NOT NULL,
  received_at TEXT NOT NULL,
  category TEXT NOT NULL,
  needs_reply INTEGER NOT NULL DEFAULT 0,
  reason TEXT NOT NULL DEFAULT '',
  decided_by TEXT NOT NULL DEFAULT 'rule',
  triaged_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS drafts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT NOT NULL,
  gmail_draft_id TEXT,
  subject TEXT NOT NULL DEFAULT '',
  sender TEXT NOT NULL DEFAULT '',
  category TEXT NOT NULL DEFAULT 'personal',
  body TEXT NOT NULL,
  view_url TEXT,
  status TEXT NOT NULL DEFAULT 'waiting',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS senders (
  addr TEXT PRIMARY KEY,
  kind TEXT NOT NULL DEFAULT 'unknown',      -- subscription: never needs a reply | person: a real correspondent | unknown
  source TEXT NOT NULL DEFAULT 'opus',       -- you | opus
  reason TEXT NOT NULL DEFAULT '',
  seen INTEGER NOT NULL DEFAULT 0,           -- threads from them that Opus has sorted
  quiet INTEGER NOT NULL DEFAULT 0,          -- of those, how many needed no reply
  replied INTEGER,                           -- 1 you have written to them before, 0 never, NULL not checked yet
  checked_at TEXT,
  skipped INTEGER NOT NULL DEFAULT 0,        -- reply drafts you dismissed for them
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS subscriptions (
  id TEXT PRIMARY KEY,
  name TEXT NOT NULL,
  plan TEXT NOT NULL DEFAULT '',
  billing TEXT NOT NULL DEFAULT 'unknown',
  amount REAL,
  cycle TEXT NOT NULL DEFAULT 'unknown',
  monthly_equivalent REAL,
  next_charge TEXT,
  last_seen TEXT,
  status TEXT NOT NULL DEFAULT 'active',
  verdict TEXT NOT NULL DEFAULT 'unclear',
  reason TEXT NOT NULL DEFAULT '',
  source TEXT NOT NULL DEFAULT 'agent',
  updated_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS briefs (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,          -- morning | weekly
  day TEXT NOT NULL,           -- local date it was made for
  ts TEXT NOT NULL,
  title TEXT NOT NULL,
  text TEXT NOT NULL,
  UNIQUE (kind, day)
);

CREATE TABLE IF NOT EXISTS captures (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  via TEXT NOT NULL,           -- shortcut | dashboard
  text TEXT NOT NULL,
  result TEXT NOT NULL DEFAULT ''
);

CREATE TABLE IF NOT EXISTS approvals (
  id TEXT PRIMARY KEY,
  kind TEXT NOT NULL,
  title TEXT NOT NULL,
  reason TEXT NOT NULL,
  subscription_id TEXT,
  status TEXT NOT NULL DEFAULT 'pending',
  result TEXT,
  created_at TEXT NOT NULL,
  decided_at TEXT
);

CREATE TABLE IF NOT EXISTS sessions (
  id TEXT PRIMARY KEY,          -- sha256 of the session token; the token itself is never stored
  created_at TEXT NOT NULL,
  last_seen TEXT NOT NULL,
  expires_at TEXT NOT NULL,
  ip TEXT,
  agent TEXT
);

CREATE TABLE IF NOT EXISTS alerts (
  id TEXT PRIMARY KEY,
  severity TEXT NOT NULL,
  title TEXT NOT NULL,
  detail TEXT NOT NULL,
  dismissed INTEGER NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS activity (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,          -- tool | model | system
  job TEXT NOT NULL,
  tool TEXT,
  summary TEXT NOT NULL,
  model TEXT,
  input_tokens INTEGER NOT NULL DEFAULT 0,
  output_tokens INTEGER NOT NULL DEFAULT 0,
  cost_usd REAL NOT NULL DEFAULT 0
);

CREATE TABLE IF NOT EXISTS inquiries (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  thread_id TEXT UNIQUE,
  source TEXT NOT NULL DEFAULT 'gmail',      -- gmail | web
  name TEXT NOT NULL DEFAULT '',
  email TEXT NOT NULL DEFAULT '',
  phone TEXT NOT NULL DEFAULT '',
  service TEXT NOT NULL DEFAULT '',          -- package id, or empty if unclear
  event_date TEXT,
  venue TEXT NOT NULL DEFAULT '',
  guests INTEGER,
  message TEXT NOT NULL DEFAULT '',
  summary TEXT NOT NULL DEFAULT '',
  outcome TEXT,                              -- booked | declined, set by you
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS contracts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  inquiry_id INTEGER NOT NULL UNIQUE,
  client_name TEXT NOT NULL DEFAULT '',
  client_email TEXT NOT NULL DEFAULT '',
  client_phone TEXT NOT NULL DEFAULT '',
  event_type TEXT NOT NULL DEFAULT 'Wedding',
  event_date TEXT,
  venue TEXT NOT NULL DEFAULT '',
  items TEXT NOT NULL DEFAULT '[]',          -- JSON: [{label, amount}]
  discount REAL NOT NULL DEFAULT 0,
  tax_rate REAL NOT NULL DEFAULT 0,
  deposit_pct REAL NOT NULL DEFAULT 30,
  notes TEXT NOT NULL DEFAULT '',
  terms TEXT NOT NULL,
  cover_subject TEXT NOT NULL DEFAULT '',
  cover_body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',      -- draft | sent
  sent_at TEXT,
  sent_to TEXT,
  message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Invoices. The sums are never stored: they are worked out from the lines each time (invoices.ts).
CREATE TABLE IF NOT EXISTS invoices (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  number TEXT NOT NULL UNIQUE,               -- JM-2026-001
  kind TEXT NOT NULL DEFAULT 'custom',       -- retainer | balance | full | custom
  inquiry_id INTEGER,                        -- the client, when they are on your list
  client_name TEXT NOT NULL DEFAULT '',
  client_email TEXT NOT NULL DEFAULT '',
  client_address TEXT NOT NULL DEFAULT '',
  event TEXT NOT NULL DEFAULT '',
  event_date TEXT,
  venue TEXT NOT NULL DEFAULT '',
  items TEXT NOT NULL DEFAULT '[]',          -- JSON: [{label, detail, qty, rate}]
  discount REAL NOT NULL DEFAULT 0,
  tax_rate REAL NOT NULL DEFAULT 0,
  tax_fixed REAL,                            -- the tax inside a total agreed first; null: worked out from the rate
  credit REAL NOT NULL DEFAULT 0,            -- received before this invoice, like a retainer
  paid REAL NOT NULL DEFAULT 0,
  paid_at TEXT,
  issue_date TEXT NOT NULL,
  due_date TEXT NOT NULL,
  notes TEXT NOT NULL DEFAULT '',
  cover_subject TEXT NOT NULL DEFAULT '',    -- empty: the standard wording
  cover_body TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'draft',      -- draft | sent
  sent_at TEXT,
  sent_to TEXT,
  message_id TEXT,
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);

-- Every charge on a bill or receipt you gave Opus (history). Recurring ones link to a subscription.
CREATE TABLE IF NOT EXISTS charges (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  amount REAL NOT NULL,
  charged TEXT,
  posted TEXT,
  subscription_id TEXT,
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  UNIQUE (name, amount, charged)
);

-- Your monthly budget: income, planned spending, planned saving. Fixed costs come from subscriptions and bills.
CREATE TABLE IF NOT EXISTS budget_lines (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  kind TEXT NOT NULL,                        -- income | expense | saving
  name TEXT NOT NULL,
  amount REAL NOT NULL DEFAULT 0,            -- per month
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS goals (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  target REAL NOT NULL DEFAULT 0,
  saved REAL NOT NULL DEFAULT 0,
  monthly REAL NOT NULL DEFAULT 0,           -- planned contribution per month
  due TEXT,
  created_at TEXT NOT NULL
);

-- What you actually set aside for a goal each month. "planned" is what the plan asked for that month.
CREATE TABLE IF NOT EXISTS goal_contributions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  goal_id INTEGER NOT NULL,
  month TEXT NOT NULL,                       -- YYYY-MM
  planned REAL NOT NULL DEFAULT 0,
  amount REAL NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  UNIQUE (goal_id, month)
);

-- Things you told Opus about yourself, so it can use them next time. You can see and delete every one.
CREATE TABLE IF NOT EXISTS notes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'you',        -- you | chat
  created_at TEXT NOT NULL
);

-- Files Opus made, and files you attached in chat. The bytes live in data/files.
CREATE TABLE IF NOT EXISTS files (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  kind TEXT NOT NULL,                        -- extension: docx, xlsx, pdf, csv, ...
  size INTEGER NOT NULL DEFAULT 0,
  source TEXT NOT NULL,                      -- opus | upload
  path TEXT NOT NULL,
  created_at TEXT NOT NULL
);

-- A bank login you linked through Plaid. The access token is sealed (encrypted) before it is stored.
CREATE TABLE IF NOT EXISTS bank_items (
  id TEXT PRIMARY KEY,                       -- Plaid item id
  institution TEXT NOT NULL DEFAULT '',
  access_token TEXT NOT NULL,
  cursor TEXT,
  last_sync TEXT,
  error TEXT,
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS bank_accounts (
  id TEXT PRIMARY KEY,                       -- Plaid account id
  item_id TEXT NOT NULL,
  name TEXT NOT NULL DEFAULT '',
  mask TEXT NOT NULL DEFAULT '',             -- last 4 digits, as Plaid gives them
  type TEXT NOT NULL DEFAULT '',             -- credit | depository
  subtype TEXT NOT NULL DEFAULT '',
  tracked INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL
);

-- Card transactions. amount > 0 is money out (a purchase), amount < 0 is money in (a refund or payment).
CREATE TABLE IF NOT EXISTS transactions (
  id TEXT PRIMARY KEY,
  account_id TEXT NOT NULL,
  date TEXT NOT NULL,                        -- the day you made the purchase (YYYY-MM-DD)
  amount REAL NOT NULL,
  merchant TEXT NOT NULL,                    -- cleaned-up vendor name
  raw_name TEXT NOT NULL DEFAULT '',         -- exactly what the bank sent
  category TEXT NOT NULL DEFAULT 'Other',
  category_source TEXT NOT NULL DEFAULT 'rule',  -- you | rule | bank | ai
  pending INTEGER NOT NULL DEFAULT 0,
  plaid_category TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  updated_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS tx_date ON transactions (date);

-- "Always call this vendor that": learned from your edits (you) or guessed by Opus (ai).
CREATE TABLE IF NOT EXISTS merchant_rules (
  merchant_key TEXT PRIMARY KEY,
  category TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'you',
  created_at TEXT NOT NULL
);

CREATE TABLE IF NOT EXISTS kv (key TEXT PRIMARY KEY, value TEXT NOT NULL);

-- Every alert Opus raises, kept so the bell in the dashboard can show history even if a push was missed.
CREATE TABLE IF NOT EXISTS notifications (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  ts TEXT NOT NULL,
  kind TEXT NOT NULL,          -- approval | client | money | security | system
  title TEXT NOT NULL,
  body TEXT NOT NULL DEFAULT '',
  tab TEXT,                    -- which page opens when you tap it
  urgent INTEGER NOT NULL DEFAULT 0,
  read_at TEXT
);
CREATE INDEX IF NOT EXISTS notifications_ts ON notifications (id DESC);

-- Shops you told Opus to always or never alert you about. Your word beats Opus's own judgement.
CREATE TABLE IF NOT EXISTS money_rules (
  merchant_key TEXT PRIMARY KEY,
  label TEXT NOT NULL,
  level TEXT NOT NULL,         -- never | always
  created_at TEXT NOT NULL
);

-- One row per phone or browser that said yes to push. The endpoint is the address of that device's push service.
CREATE TABLE IF NOT EXISTS push_subscriptions (
  endpoint TEXT PRIMARY KEY,
  p256dh TEXT NOT NULL,
  auth TEXT NOT NULL,
  label TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL,
  last_ok_at TEXT
);

-- Time at work. A shift opens when your phone says you arrived and closes when it says you left. Nothing counts toward pay
-- until you confirm it. status: open (still there) | pending (waiting for you) | confirmed | rejected.
CREATE TABLE IF NOT EXISTS shifts (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  start_at TEXT NOT NULL,
  end_at TEXT,
  status TEXT NOT NULL,
  source TEXT NOT NULL DEFAULT 'phone',   -- phone | you
  edited INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL,
  decided_at TEXT
);
CREATE INDEX IF NOT EXISTS shifts_start ON shifts (start_at);

-- Days that do not pay your usual rate, because you said so: double time, a different rate, one flat amount, or money on top.
-- At most one of mult, rate and amount is set. It counts for that day whether the shift is in yet or not.
CREATE TABLE IF NOT EXISTS pay_days (
  date TEXT PRIMARY KEY,                  -- YYYY-MM-DD, the day the shift started
  mult REAL,                              -- 2 is double time
  rate REAL,                              -- dollars an hour, instead of your usual rate
  amount REAL,                            -- the whole day pays this, whatever the hours
  extra REAL,                             -- dollars on top of whatever the day comes to
  note TEXT NOT NULL DEFAULT '',
  created_at TEXT NOT NULL
);

-- What your paystubs say, read from your email. One row per paystub PDF.
CREATE TABLE IF NOT EXISTS paystubs (
  id TEXT PRIMARY KEY,                    -- <thread id>:<attachment number>
  thread_id TEXT NOT NULL,
  filename TEXT NOT NULL,
  pay_date TEXT NOT NULL,
  period_start TEXT,
  period_end TEXT,
  hours REAL,
  rate REAL,
  gross REAL NOT NULL,
  net REAL NOT NULL,
  created_at TEXT NOT NULL
);

-- Things you asked Opus to remind you about. They are only created after you approve them in the queue.
CREATE TABLE IF NOT EXISTS reminders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  text TEXT NOT NULL,
  due_at TEXT NOT NULL,
  status TEXT NOT NULL DEFAULT 'waiting',   -- waiting | fired | cancelled
  created_at TEXT NOT NULL,
  fired_at TEXT
);
CREATE INDEX IF NOT EXISTS reminders_due ON reminders (status, due_at);

-- "When this happens, tell me that." The trigger and the action are fixed shapes checked in automations.ts.
CREATE TABLE IF NOT EXISTS automations (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  name TEXT NOT NULL,
  trigger TEXT NOT NULL,
  action TEXT NOT NULL,
  enabled INTEGER NOT NULL DEFAULT 1,
  created_at TEXT NOT NULL,
  last_fired TEXT,
  fired INTEGER NOT NULL DEFAULT 0,
  seen TEXT NOT NULL DEFAULT '[]',          -- what it already fired for, so each thing fires once
  fails INTEGER NOT NULL DEFAULT 0,
  last_error TEXT
);
`);

/** Adds a column to an existing table if it is not there yet (CREATE TABLE IF NOT EXISTS never changes an old table). */
function addColumn(table: string, column: string, ddl: string) {
  const have = (db.prepare(`PRAGMA table_info(${table})`).all() as unknown as { name: string }[]).some((c) => c.name === column);
  if (!have) db.exec(`ALTER TABLE ${table} ADD COLUMN ${column} ${ddl}`);
}
addColumn("notifications", "why", "TEXT");     // one line on why Opus decided this was (or was not) worth a buzz
addColumn("notifications", "ref", "TEXT");     // the shop this is about, so you can say "stop telling me about this one"
addColumn("notifications", "ref_label", "TEXT");
addColumn("notifications", "level", "TEXT");   // urgent | notify | quiet (money alerts only)
addColumn("notes", "kind", "TEXT NOT NULL DEFAULT 'fact'");   // fact | preference | rule
addColumn("notes", "updated_at", "TEXT");
addColumn("activity", "ms", "INTEGER NOT NULL DEFAULT 0");   // how long a model call took, for the Models panel
addColumn("drafts", "to_addr", "TEXT NOT NULL DEFAULT ''");
addColumn("drafts", "kind", "TEXT NOT NULL DEFAULT 'reply'");       // reply | compose
addColumn("drafts", "gmail_message_id", "TEXT");   // the Gmail copy as Opus last saw it: a different id means you changed it there
addColumn("drafts", "gmail_thread_id", "TEXT");
addColumn("drafts", "gmail_version", "TEXT");      // the version of this draft that Gmail holds. Empty: the first one
addColumn("drafts", "gmail_files", "INTEGER NOT NULL DEFAULT 0");   // attachments or a Cc you added in Gmail
addColumn("drafts", "tainted", "INTEGER NOT NULL DEFAULT 0");        // Opus read outside text while writing it: check every line
addColumn("drafts", "updated_at", "TEXT");
addColumn("drafts", "sent_at", "TEXT");
addColumn("drafts", "sent_message_id", "TEXT");
addColumn("drafts", "send_at", "TEXT");                              // set while the 10 second undo window is open
addColumn("approvals", "payload", "TEXT");     // the exact action, as validated JSON (reminder, budget change, calendar event)
addColumn("approvals", "preview", "TEXT");
addColumn("approvals", "undo", "TEXT");        // what is needed to take an action back
addColumn("approvals", "auto", "INTEGER NOT NULL DEFAULT 0");   // 1 when Opus did it straight away because you asked     // what approving will do, written by Opus code from the payload, not by the model
// Balances as the bank last reported them (read only). Stored in dollars as Plaid sends them; the outlook converts to cents.
addColumn("bank_accounts", "balance_current", "REAL");
addColumn("bank_accounts", "balance_available", "REAL");
addColumn("bank_accounts", "credit_limit", "REAL");
addColumn("bank_accounts", "currency", "TEXT");
addColumn("bank_accounts", "balance_at", "TEXT");
// You corrected this one's price or status yourself, so a later look through your email does not put the old one back.
addColumn("subscriptions", "fixed", "INTEGER NOT NULL DEFAULT 0");
// Which account a subscription is paid from, when you said so. Empty means Opus works it out from your bank history.
addColumn("subscriptions", "account_id", "TEXT");
// Where a booked job has got to (planning, production, editing, review, delivered, done), and when you promised it.
addColumn("inquiries", "phase", "TEXT");
addColumn("inquiries", "deliver_by", "TEXT");
// Insights share the alerts table: `kind` tells them apart, `data` is the insight as it was last shown.
addColumn("alerts", "kind", "TEXT NOT NULL DEFAULT 'alert'");
addColumn("alerts", "data", "TEXT");
addColumn("alerts", "first_seen", "TEXT");
addColumn("alerts", "resolved_at", "TEXT");
// A note can stop applying on a date ("until March"). It stays in the list, marked, and is no longer used.
addColumn("notes", "expires_at", "TEXT");
// Notification fingerprints: lets Opus resolve an alert when the problem goes away and skip repeats.
addColumn("notifications", "key", "TEXT");
addColumn("notifications", "resolved_at", "TEXT");

// Indexes for the lookups every page load and every background check makes. Safe to add to an existing database.
db.exec(`
CREATE INDEX IF NOT EXISTS threads_received ON threads (received_at);
CREATE INDEX IF NOT EXISTS activity_ts ON activity (ts);
CREATE INDEX IF NOT EXISTS drafts_thread ON drafts (thread_id);
CREATE INDEX IF NOT EXISTS drafts_status ON drafts (status);
CREATE INDEX IF NOT EXISTS approvals_status ON approvals (status);
CREATE INDEX IF NOT EXISTS notifications_key ON notifications (key) WHERE key IS NOT NULL;
CREATE INDEX IF NOT EXISTS tx_account_date ON transactions (account_id, date);
`);

export const nowIso = () => new Date().toISOString();

// Prepared statements are kept, so the same question is only parsed once. Bounded: past the limit the oldest is dropped.
const statements = new Map<string, StatementSync>();
function prepared(sql: string): StatementSync {
  const have = statements.get(sql);
  if (have) return have;
  const st = db.prepare(sql);
  statements.set(sql, st);
  if (statements.size > 300) statements.delete(statements.keys().next().value!);
  return st;
}

export function all<T>(sql: string, ...params: (string | number | null)[]): T[] {
  return prepared(sql).all(...params) as unknown as T[];
}
export function get<T>(sql: string, ...params: (string | number | null)[]): T | undefined {
  return prepared(sql).get(...params) as unknown as T | undefined;
}
export function run(sql: string, ...params: (string | number | null)[]) {
  return prepared(sql).run(...params);
}

/**
 * Changes whenever anything in the database changes, from this process (total_changes) or another one (data_version).
 * Lets a result be reused until the data behind it moves, with no list of "things to invalidate" to get wrong.
 */
export function dbVersion(): string {
  return `${get<{ n: number }>("SELECT total_changes() AS n")!.n}:${get<{ data_version: number }>("PRAGMA data_version")!.data_version}:${rolledBack}`;
}
let rolledBack = 0;
/** Call after a rollback: the counters above do not go back, so anything worked out in between has to be worked out again. */
export const noteRollback = () => { rolledBack += 1; };
const memos = new Map<string, { version: string; value: unknown }>();
/** Reuses `make`'s result until the database changes. Only for results that depend on the database and nothing else. */
export function memo<T>(name: string, make: () => T): T {
  const version = dbVersion(), have = memos.get(name);
  if (have?.version === version) return have.value as T;
  const value = make();
  memos.set(name, { version, value });
  return value;
}

export function kvGet(key: string): string | undefined {
  return get<{ value: string }>("SELECT value FROM kv WHERE key = ?", key)?.value;
}
export function kvSet(key: string, value: string) {
  run("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", key, value);
}

export interface ActivityInput {
  kind: "tool" | "model" | "system";
  job: string;
  tool?: string;
  summary: string;
  model?: string;
  inputTokens?: number;
  outputTokens?: number;
  costUsd?: number;
  /** Milliseconds the model call took. */
  ms?: number;
}

/**
 * Summaries often contain text from incoming email (a subject, a sender). Control characters and line breaks are
 * flattened and the length is capped, so a crafted email cannot forge extra log lines or fill the database.
 */
export const cleanForLog = (v: string, max = 500) => v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").slice(0, max);

/** Every action the agent takes goes through here. This is the audit trail. */
export function logActivity(a: ActivityInput) {
  run(
    `INSERT INTO activity (ts, kind, job, tool, summary, model, input_tokens, output_tokens, cost_usd, ms)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    nowIso(),
    a.kind,
    a.job,
    a.tool ? cleanForLog(a.tool, 80) : null,
    cleanForLog(a.summary),
    a.model ?? null,
    a.inputTokens ?? 0,
    a.outputTokens ?? 0,
    a.costUsd ?? 0,
    Math.max(0, Math.round(a.ms ?? 0)),
  );
}

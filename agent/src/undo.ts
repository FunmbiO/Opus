import { all, get, noteRollback, nowIso, run } from "./db.js";
import { useZone } from "./clock.js";
import { getPrefs } from "./notifications.js";
import { syncBudgetAlerts } from "./finance.js";

/**
 * One way to take back any change to Opus's own data. While a change runs, the rows it may touch are read before and after.
 * Only what differs is kept. Undo puts those values back, and refuses if any of them moved again since, so it can never
 * write over something you did afterwards.
 */

/** The only tables a change may touch, and what identifies a row. Sign-ins, keys, bank logins and the queue itself are not here. */
const KEY = {
  shifts: "id", pay_days: "date", kv: "key", budget_lines: "id", goals: "id", goal_contributions: "id", subscriptions: "id", charges: "id",
  transactions: "id", merchant_rules: "merchant_key", bank_accounts: "id", bank_items: "id", reminders: "id", automations: "id", notes: "id", alerts: "id",
  notifications: "id", money_rules: "merchant_key", inquiries: "id", contracts: "id", invoices: "id", drafts: "id", threads: "id", senders: "addr",
} as const;
export type Table = keyof typeof KEY;
/** Which rows to watch. The `where` must not depend on what the change alters, or a changed row would look deleted. */
export interface Scope { table: Table; where?: string; args?: (string | number)[] }

type Value = string | number | null;
type Row = Record<string, Value>;
/** `was` null: the change added this row. `now` null: it removed it. Otherwise only the columns that changed. */
export interface Diff { table: Table; key: string | number; was: Row | null; now: Row | null }

/** Settings a change may touch in the key and value table. Anything else there is a secret or Opus's own bookkeeping. */
const SETTINGS = new Set(["work", "pay", "pay-seed-v1", "outlook-settings", "brief_prefs", "notify_prefs", "notes_paused", "router", "jaded-settings", "theme"]);
/** Bookkeeping, not something you would call a change. */
const QUIET = new Set(["updated_at", "cursor"]);

function read(scopes: Scope[]): Map<string, { table: Table; key: string | number; row: Row }> {
  const out = new Map<string, { table: Table; key: string | number; row: Row }>();
  for (const s of scopes) {
    if (!Object.hasOwn(KEY, s.table)) throw new Error(`Undo does not cover ${s.table}.`);
    for (const row of all<Row>(`SELECT * FROM ${s.table}${s.where ? ` WHERE ${s.where}` : ""}`, ...(s.args ?? []))) {
      const key = row[KEY[s.table]] as string | number;
      out.set(`${s.table}:${key}`, { table: s.table, key, row });
    }
  }
  return out;
}

/** Runs a change and works out exactly what it did. */
export function recorded<T>(scopes: Scope[], fn: () => T): { value: T; diff: Diff[] } {
  for (const s of scopes) if (s.table === "kv" && !(s.where === "key = ?" && SETTINGS.has(String(s.args?.[0])))) throw new Error("Undo does not cover that setting.");
  const before = read(scopes);
  const value = fn();
  const after = read(scopes);
  const diff: Diff[] = [];
  for (const [id, b] of before) {
    const a = after.get(id);
    if (!a) { diff.push({ table: b.table, key: b.key, was: b.row, now: null }); continue; }
    const cols = Object.keys(b.row).filter((c) => !QUIET.has(c) && b.row[c] !== a.row[c]);
    if (cols.length) diff.push({ table: b.table, key: b.key, was: Object.fromEntries(cols.map((c) => [c, b.row[c]!])), now: Object.fromEntries(cols.map((c) => [c, a.row[c]!])) });
  }
  for (const [id, a] of after) if (!before.has(id)) diff.push({ table: a.table, key: a.key, was: null, now: a.row });
  return { value, diff };
}

/** Runs something only to see whether it would work, then leaves the database exactly as it was. */
export function rehearse<T>(fn: () => T): T {
  run("SAVEPOINT rehearse");
  try { return fn(); } finally {
    run("ROLLBACK TO rehearse"); run("RELEASE rehearse");
    noteRollback();
    useZone(getPrefs().tz); // changing your time zone also moves this process's clock
  }
}

const MONEY: ReadonlySet<Table> = new Set(["budget_lines", "goals", "goal_contributions", "subscriptions", "kv"]);
/** What the rest of Opus needs told after its data moved. */
export function settle(tables: Iterable<Table>) {
  const t = new Set(tables);
  if (t.has("kv")) useZone(getPrefs().tz);
  if ([...t].some((x) => MONEY.has(x))) syncBudgetAlerts();
}

/** Puts everything back. False, and nothing done, when something it would put back has changed since. */
export function rewind(diff: Diff[]): boolean {
  const rowOf = (d: Diff) => get<Row>(`SELECT * FROM ${d.table} WHERE ${KEY[d.table]} = ?`, d.key);
  for (const d of diff) {
    if (!Object.hasOwn(KEY, d.table)) return false;
    const cur = rowOf(d);
    if (d.now === null ? !!cur : !cur || Object.keys(d.now).some((c) => !QUIET.has(c) && cur[c] !== d.now![c])) return false;
  }
  run("SAVEPOINT rewind");
  try {
    for (const d of diff) {
      const columns = new Set(all<{ name: string }>(`PRAGMA table_info(${d.table})`).map((c) => c.name));
      const cols = Object.keys(d.was ?? {}).filter((c) => columns.has(c));
      if (d.was === null) run(`DELETE FROM ${d.table} WHERE ${KEY[d.table]} = ?`, d.key);
      else if (d.now === null) run(`INSERT INTO ${d.table} (${cols.join(", ")}) VALUES (${cols.map(() => "?").join(", ")})`, ...cols.map((c) => d.was![c]!));
      else {
        const old = rowOf(d)?.updated_at;
        run(`UPDATE ${d.table} SET ${cols.map((c) => `${c} = ?`).join(", ")} WHERE ${KEY[d.table]} = ?`, ...cols.map((c) => d.was![c]!), d.key);
        // The version of a draft is when it was last changed, so putting the old words back is a new version too.
        if (columns.has("updated_at")) {
          const now = nowIso(), stamp = typeof old === "string" && old >= now ? new Date(Date.parse(old) + 1).toISOString() : now;
          run(`UPDATE ${d.table} SET updated_at = ? WHERE ${KEY[d.table]} = ?`, stamp, d.key);
        }
      }
    }
    run("RELEASE rewind");
  } catch (e) { run("ROLLBACK TO rewind"); run("RELEASE rewind"); throw e; }
  settle(diff.map((d) => d.table));
  return true;
}

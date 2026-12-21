import { all, cleanForLog, get, logActivity, nowIso, run } from "./db.js";
import { eventsBetween, storedEvents } from "./calendar.js";
import { localParts, makeNow, BRIEF_KINDS, isBriefKind, type BriefKind } from "./brief.js";
import { listAccounts } from "./accounts.js";
import { getPrefs, raise } from "./notifications.js";
import { getPayConfig, paydaysBetween } from "./pay.js";
import { fmt, niceDate, plusDays } from "./outlook.js";
import { getOutlook } from "./outlookdata.js";
import { NON_SPEND } from "./categorize.js";

/**
 * "When this happens, tell me that." Rules you make in your own words in Ask, or on the Connections page. Opus turns the
 * words into one of the fixed triggers below and shows you the exact rule before it is switched on. A rule can only send
 * you a message or write you a brief. There is no rule that pays, sends, deletes or runs code, so none can be made by mistake.
 */

export type Trigger =
  | { type: "time"; every: "day" | "week" | "month"; at: string; day?: number }
  | { type: "payday" }
  | { type: "charge"; shop?: string; over?: number }
  | { type: "balance"; below: number }
  | { type: "mail"; from?: string; subject?: string }
  | { type: "event"; title: string; hoursBefore: number };
export type RuleAction = { type: "notify"; text: string } | { type: "brief"; kind: BriefKind };
export interface Rule { name: string; trigger: Trigger; action: RuleAction }
export interface RuleRow { id: number; name: string; trigger: string; action: string; enabled: number; created_at: string; last_fired: string | null; fired: number; seen: string; fails: number; last_error: string | null }

export class RuleError extends Error {}
const bad = (m: string): never => { throw new RuleError(m); };
export const MAX_RULES = 20;
/** A rule that fires more often than this in a day is probably too broad, so it goes quiet until tomorrow. */
export const MAX_A_DAY = 5;
const GIVE_UP_AFTER = 5;

const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const money = (v: unknown, what: string) => { const n = Number(v); if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) bad(`The ${what} must be a number above zero.`); return Math.round(n * 100) / 100; };
const DOW = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

function checkTrigger(raw: unknown): Trigger {
  const t = (raw && typeof raw === "object" ? raw : bad("Say when it should happen.")) as Record<string, unknown>;
  switch (t.type) {
    case "time": {
      const at = clean(t.at, 5);
      if (!/^([01]\d|2[0-3]):[0-5]\d$/.test(at)) bad("Give the time as HH:MM, like 18:30.");
      if (t.every === "day") return { type: "time", every: "day", at };
      const day = Number(t.day);
      if (t.every === "week") { if (!Number.isInteger(day) || day < 0 || day > 6) bad("Say which day of the week (0 is Sunday)."); return { type: "time", every: "week", at, day }; }
      if (t.every === "month") { if (!Number.isInteger(day) || day < 1 || day > 31) bad("Say which day of the month."); return { type: "time", every: "month", at, day }; }
      return bad("It can repeat every day, week or month.");
    }
    case "payday": return { type: "payday" };
    case "charge": {
      const shop = clean(t.shop, 60), over = t.over === undefined || t.over === null || t.over === "" ? undefined : money(t.over, "amount");
      if (shop.length < 2 && over === undefined) bad("Say which shop, or above what amount.");
      return { type: "charge", ...(shop.length >= 2 ? { shop } : {}), ...(over !== undefined ? { over } : {}) };
    }
    case "balance": return { type: "balance", below: money(t.below, "balance") };
    case "mail": {
      const from = clean(t.from, 80), subject = clean(t.subject, 80);
      if (from.length < 3 && subject.length < 3) bad("Say who the email is from, or a word in its subject.");
      return { type: "mail", ...(from.length >= 3 ? { from } : {}), ...(subject.length >= 3 ? { subject } : {}) };
    }
    case "event": {
      const title = clean(t.title, 60), h = Number(t.hoursBefore);
      if (title.length < 2) bad("Say which word is in the event's title.");
      if (!Number.isInteger(h) || h < 1 || h > 72) bad("Pick between 1 and 72 hours before.");
      return { type: "event", title, hoursBefore: h };
    }
    default: return bad("A rule can start at a time, on payday, on a charge, on a low balance, on an email, or before an event.");
  }
}
function checkAction(raw: unknown): RuleAction {
  const a = (raw && typeof raw === "object" ? raw : bad("Say what Opus should do.")) as Record<string, unknown>;
  if (a.type === "brief") return isBriefKind(a.kind) ? { type: "brief", kind: a.kind } : bad(`Pick a brief: ${BRIEF_KINDS.join(", ")}.`);
  if (a.type !== "notify") bad("A rule can only send you a message or write a brief.");
  const text = clean(a.text, 200);
  if (text.length < 2) bad("Say what the message should be.");
  return { type: "notify", text };
}

const whenText = (t: Trigger): string => {
  switch (t.type) {
    case "time": return t.every === "day" ? `Every day at ${t.at}` : t.every === "week" ? `Every ${DOW[t.day!]} at ${t.at}` : `On day ${t.day} of each month at ${t.at}`;
    case "payday": return "On payday";
    case "charge": return `When ${t.shop ? `${t.shop} charges you` : "a charge comes in"}${t.over !== undefined ? ` more than $${t.over}` : ""}`;
    case "balance": return `When chequing drops below $${t.below}`;
    case "mail": return `When an email arrives${t.from ? ` from ${t.from}` : ""}${t.subject ? ` with “${t.subject}” in the subject` : ""}`;
    case "event": return `${t.hoursBefore} hour${t.hoursBefore === 1 ? "" : "s"} before any event called “${t.title}”`;
  }
};
/** The rule in plain words, written from the checked rule itself and not from anything a model said. */
export const describeRule = (r: Pick<Rule, "trigger" | "action">) => `${whenText(r.trigger)}, ${r.action.type === "brief" ? `write your ${r.action.kind} brief` : `tell you: “${r.action.text}”`}.`;

/** Checks a rule and refuses one you already have. */
export function checkRule(raw: unknown, except?: number): Rule {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const trigger = checkTrigger(r.trigger), action = checkAction(r.action);
  const twin = rows().find((x) => x.id !== except && x.trigger.toLowerCase() === JSON.stringify(trigger).toLowerCase() && x.action.toLowerCase() === JSON.stringify(action).toLowerCase());
  if (twin) bad(`You already have that rule: ${twin.name}.`);
  return { name: clean(r.name, 60) || whenText(trigger).slice(0, 60), trigger, action };
}

const rows = () => all<RuleRow>("SELECT * FROM automations ORDER BY id");
const row = (id: number) => get<RuleRow>("SELECT * FROM automations WHERE id = ?", id) ?? bad("That rule is gone.");
const parse = (r: RuleRow) => ({ trigger: JSON.parse(r.trigger) as Trigger, action: JSON.parse(r.action) as RuleAction });

export function addRule(rule: Rule): number {
  if (rows().length >= MAX_RULES) bad(`Opus keeps up to ${MAX_RULES} rules. Delete one first.`);
  const id = Number(run("INSERT INTO automations (name, trigger, action, created_at) VALUES (?, ?, ?, ?)", rule.name, JSON.stringify(rule.trigger), JSON.stringify(rule.action), nowIso()).lastInsertRowid);
  logActivity({ kind: "system", job: "automations", summary: `New rule: ${describeRule(rule)}` });
  return id;
}
export function updateRule(id: number, b: Record<string, unknown>, now = new Date()) {
  const cur = row(id);
  if (typeof b.enabled === "boolean") {
    // Switching it back on starts from now: nothing that happened while it was off is replayed.
    run("UPDATE automations SET enabled = ?, fails = 0, last_error = NULL, created_at = CASE WHEN ? = 1 AND enabled = 0 THEN ? ELSE created_at END WHERE id = ?", b.enabled ? 1 : 0, b.enabled ? 1 : 0, now.toISOString(), id);
    logActivity({ kind: "system", job: "automations", summary: `You switched ${b.enabled ? "on" : "off"} a rule: ${cur.name}` });
  }
  if (b.trigger !== undefined || b.action !== undefined || b.name !== undefined) {
    const was = parse(cur), next = checkRule({ name: b.name ?? cur.name, trigger: b.trigger ?? was.trigger, action: b.action ?? was.action }, id);
    run("UPDATE automations SET name = ?, trigger = ?, action = ?, seen = '[]', fails = 0, last_error = NULL WHERE id = ?", next.name, JSON.stringify(next.trigger), JSON.stringify(next.action), id);
    logActivity({ kind: "system", job: "automations", summary: `You changed a rule: ${describeRule(next)}` });
  }
}
export function removeRule(id: number): boolean {
  const r = get<RuleRow>("SELECT * FROM automations WHERE id = ?", id);
  if (!r) return false;
  run("DELETE FROM automations WHERE id = ?", id);
  logActivity({ kind: "system", job: "automations", summary: `You deleted a rule: ${r.name}` });
  return true;
}

// ---- checking them ---------------------------------------------------------------------------------------------------------

interface Hit { key: string; extra: string }
const monthDay = (date: string, day: number) => Math.min(day, new Date(Date.UTC(Number(date.slice(0, 4)), Number(date.slice(5, 7)), 0)).getUTCDate());
/** Is a time rule due on this date at all? */
const onDate = (t: Extract<Trigger, { type: "time" }>, date: string) => t.every === "day" || (t.every === "week" ? new Date(`${date}T12:00:00Z`).getUTCDay() === t.day : Number(date.slice(8)) === monthDay(date, t.day!));

function hits(t: Trigger, r: RuleRow, now: Date): Hit[] {
  const here = localParts(now), made = new Date(r.created_at), madeHere = localParts(made);
  switch (t.type) {
    case "time": {
      if (!onDate(t, here.date) || here.hm < t.at) return [];
      if (here.date === madeHere.date && madeHere.hm > t.at) return []; // made after today's time: starts next time
      return [{ key: here.date, extra: "" }];
    }
    case "payday": {
      const pay = getPayConfig();
      return pay && here.hm >= "09:00" && paydaysBetween(pay, here.date, here.date).length ? [{ key: here.date, extra: "" }] : [];
    }
    case "charge":
      return all<{ id: string; merchant: string; amount: number; date: string }>(
        `SELECT t.id, t.merchant, t.amount, t.date FROM transactions t JOIN bank_accounts a ON a.id = t.account_id
         WHERE a.tracked = 1 AND t.pending = 0 AND t.created_at > ? AND t.date >= ? AND t.amount > ? AND t.category NOT IN (${[...NON_SPEND].map(() => "?").join(",")}) ORDER BY t.date LIMIT 200`, r.created_at, plusDays(madeHere.date, -3), t.over ?? 0, ...NON_SPEND)
        .filter((x) => !t.shop || x.merchant.toLowerCase().includes(t.shop.toLowerCase())).map((x) => ({ key: x.id, extra: `${x.merchant} $${x.amount.toFixed(2)} on ${niceDate(x.date)}` }));
    case "balance": {
      if (!listAccounts().length) return [];
      const o = getOutlook(now);
      if (!o.available) return [];
      return o.cashNow < Math.round(t.below * 100) ? [{ key: "low", extra: `Chequing is at ${fmt(o.cashNow)}.` }] : [{ key: "", extra: "" }];
    }
    case "mail":
      return all<{ id: string; subject: string; sender: string; received_at: string }>("SELECT id, subject, sender, received_at FROM threads WHERE received_at > ? ORDER BY received_at LIMIT 200", r.created_at)
        .filter((m) => (!t.from || m.sender.toLowerCase().includes(t.from.toLowerCase())) && (!t.subject || m.subject.toLowerCase().includes(t.subject.toLowerCase())))
        .map((m) => ({ key: `${m.id}:${m.received_at}`, extra: `${cleanForLog(m.sender.replace(/<.*?>/g, "").trim() || m.sender, 50)}: ${cleanForLog(m.subject, 90)}` }));
    case "event":
      return eventsBetween(now, new Date(now.getTime() + t.hoursBefore * 3_600_000)).filter((e) => Date.parse(e.start) > now.getTime() && e.title.toLowerCase().includes(t.title.toLowerCase()))
        .map((e) => ({ key: `${e.start}:${e.title}`, extra: `${e.title}, ${new Intl.DateTimeFormat("en-CA", { timeZone: getPrefs().tz, weekday: "short", hour: "numeric", minute: "2-digit" }).format(new Date(e.start))}` }));
  }
}

/** Every few minutes: see which rules have something new. Each occurrence fires once, even across restarts. */
export async function runAutomations(now = new Date()): Promise<number> {
  let done = 0;
  const day = localParts(now).date;
  for (const r of all<RuleRow>("SELECT * FROM automations WHERE enabled = 1 ORDER BY id")) {
    try {
      const { trigger, action } = parse(r);
      let seen = JSON.parse(r.seen) as string[];
      const found = hits(trigger, r, now);
      if (trigger.type === "balance") { if (found[0]?.key === "") { if (seen.includes("low")) run("UPDATE automations SET seen = '[]' WHERE id = ?", r.id); continue; } }
      const fresh = found.filter((h) => !seen.includes(h.key));
      if (!fresh.length) { if (r.fails) run("UPDATE automations SET fails = 0, last_error = NULL WHERE id = ?", r.id); continue; }
      // Remembered before acting: if the server stops halfway you miss one message rather than getting it twice.
      seen = [...seen, ...fresh.map((h) => h.key)].slice(-250);
      run("UPDATE automations SET seen = ? WHERE id = ?", JSON.stringify(seen), r.id);
      const today = get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE key LIKE ?", `rule:${r.id}:${day}:%`)?.n ?? 0;
      if (action.type === "brief") await makeNow(action.kind, null, now);
      else {
        const room = Math.max(0, MAX_A_DAY - today), send = fresh.slice(0, room);
        for (const [k, h] of send.entries()) {
          const more = k === send.length - 1 && fresh.length > send.length ? ` And ${fresh.length - send.length} more like it.` : "";
          await raise({ kind: "system", level: "notify", tab: trigger.type === "charge" || trigger.type === "balance" || trigger.type === "payday" ? "budget" : "today", title: action.text, body: `${h.extra}${more}`.trim(), why: `Your rule: ${r.name}`, key: `rule:${r.id}:${day}:${cleanForLog(h.key, 60)}` });
        }
        if (!send.length) { logActivity({ kind: "system", job: "automations", summary: `Held back a rule that fired too often today: ${r.name}` }); continue; }
      }
      run("UPDATE automations SET last_fired = ?, fired = fired + 1, fails = 0, last_error = NULL WHERE id = ?", now.toISOString(), r.id);
      logActivity({ kind: "system", job: "automations", summary: `Rule ran: ${r.name}` });
      done += 1;
    } catch (e) {
      const why = cleanForLog(e instanceof Error ? e.message : String(e), 160), stop = r.fails + 1 >= GIVE_UP_AFTER;
      run("UPDATE automations SET fails = fails + 1, last_error = ?, enabled = ? WHERE id = ?", why, stop ? 0 : 1, r.id);
      if (stop) await raise({ kind: "system", level: "notify", tab: "activity", title: "A rule was switched off", body: `“${r.name}” failed ${GIVE_UP_AFTER} times in a row.`, why: "So it does not keep failing quietly.", key: `rule-off:${r.id}` });
    }
  }
  return done;
}

/** The next time it will run, when that can be known. */
export function nextRun(t: Trigger, r: Pick<RuleRow, "seen">, now = new Date()): string | null {
  const here = localParts(now);
  if (t.type === "time") {
    for (let k = 0; k <= 62; k++) { const d = plusDays(here.date, k); if (onDate(t, d) && !(k === 0 && (here.hm >= t.at || (JSON.parse(r.seen) as string[]).includes(d)))) return `${niceDate(d)} at ${t.at}`; }
    return null;
  }
  if (t.type === "payday") { const pay = getPayConfig(); const d = pay && paydaysBetween(pay, plusDays(here.date, here.hm >= "09:00" ? 1 : 0), plusDays(here.date, 40))[0]; return d ? niceDate(d) : "Needs your pay schedule"; }
  if (t.type === "event") { const e = storedEvents().filter((x) => Date.parse(x.start) > now.getTime() && x.title.toLowerCase().includes(t.title.toLowerCase())).sort((a, b) => a.start.localeCompare(b.start))[0]; return e ? `Before ${e.title} on ${niceDate(localParts(new Date(e.start)).date)}` : null; }
  return null;
}

export const listRules = (now = new Date()) => rows().map((r) => {
  const { trigger, action } = parse(r);
  return { id: r.id, name: r.name, text: describeRule({ trigger, action }), trigger, action, enabled: !!r.enabled, lastFired: r.last_fired, fired: r.fired, next: r.enabled ? nextRun(trigger, r, now) : null, error: r.last_error };
});

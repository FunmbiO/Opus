import { all, cleanForLog, get, logActivity, nowIso, run } from "./db.js";
import { addLine, removeLine, updateLine } from "./finance.js";
import { deleteFile, saveFile } from "./files.js";
import { getPrefs, raise } from "./notifications.js";
import { calendarApi, CalendarUnavailable } from "./gcal.js";
import { addRule, checkRule, describeRule, removeRule, RuleError, type Rule } from "./automations.js";

/**
 * Things Opus can ask to do for you. Each one is a fixed kind with a fixed shape. Opus proposes it, the exact effect is
 * written out from the validated numbers (not from anything the model wrote), it waits in the approval queue, and only
 * your tap makes it happen. There is no kind for sending mail, paying, deleting or cancelling.
 */

export class ActionError extends Error {}
const bad = (m: string): never => { throw new ActionError(m); };

export const ACTION_KINDS = ["reminder", "budget_move", "budget_set", "budget_add", "calendar_event", "automation"] as const;
export type ActionKind = (typeof ACTION_KINDS)[number];
export const isActionKind = (k: string): k is ActionKind => (ACTION_KINDS as readonly string[]).includes(k);

const round2 = (n: number) => Math.round(n * 100) / 100;
const usd = (n: number) => `$${n.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
const amountOf = (v: unknown, what = "amount") => {
  const n = typeof v === "number" ? v : typeof v === "string" ? Number(v.replace(/[$,\s]/g, "")) : NaN;
  if (!Number.isFinite(n) || n <= 0 || n > 1_000_000) bad(`The ${what} must be a number above zero.`);
  return round2(n);
};
const when = (v: unknown, what: string, now: Date): string => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  if (Number.isNaN(t)) bad(`Give the ${what} as a date and time with a time zone, like 2026-03-04T09:00:00-05:00.`);
  if (t < now.getTime() - 5 * 60_000) bad(`The ${what} is in the past.`);
  if (t > now.getTime() + 2 * 365 * 86_400_000) bad(`The ${what} is more than two years away.`);
  return new Date(t).toISOString();
};
const fmtWhen = (iso: string) => {
  const tz = getPrefs().tz;
  return new Intl.DateTimeFormat("en-CA", { timeZone: tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));
};

interface LineRow { id: number; kind: string; name: string; amount: number }
const line = (id: unknown): LineRow => {
  const row = Number.isInteger(id) ? get<LineRow>("SELECT * FROM budget_lines WHERE id = ?", id as number) : undefined;
  return row ?? bad("That budget line does not exist.");
};

/** What running an action says, and what is needed to take it back. */
interface Done { text: string; undo?: Record<string, unknown> }
interface Spec<P> {
  validate(input: Record<string, unknown>, now: Date): P;
  preview(p: P): string;
  run(p: P): Done | Promise<Done>;
}

const reminder: Spec<{ text: string; at: string }> = {
  validate: (i, now) => {
    const text = clean(i.text, 200);
    if (text.length < 2) bad("Say what to remind you about.");
    return { text, at: when(i.at, "reminder time", now) };
  },
  preview: (p) => `Remind you: "${p.text}" on ${fmtWhen(p.at)}.`,
  run: (p) => {
    const id = Number(run("INSERT INTO reminders (text, due_at, created_at) VALUES (?, ?, ?)", p.text, p.at, nowIso()).lastInsertRowid);
    return { text: `Reminder set for ${fmtWhen(p.at)}.`, undo: { reminderId: id } };
  },
};

const budgetMove: Spec<{ fromId: number; fromName: string; toId: number; toName: string; amount: number }> = {
  validate: (i) => {
    const from = line(i.fromId), to = line(i.toId);
    if (from.id === to.id) bad("Pick two different budget lines.");
    if (from.kind !== to.kind) bad("Money can only move between lines of the same kind.");
    const amount = amountOf(i.amount);
    if (amount > from.amount) bad(`${from.name} only has ${usd(from.amount)} a month to move.`);
    return { fromId: from.id, fromName: from.name, toId: to.id, toName: to.name, amount };
  },
  preview: (p) => {
    const f = get<LineRow>("SELECT * FROM budget_lines WHERE id = ?", p.fromId), t = get<LineRow>("SELECT * FROM budget_lines WHERE id = ?", p.toId);
    return `Move ${usd(p.amount)} a month from ${p.fromName} to ${p.toName}${f && t ? ` (${p.fromName} ${usd(f.amount)} to ${usd(round2(f.amount - p.amount))}, ${p.toName} ${usd(t.amount)} to ${usd(round2(t.amount + p.amount))})` : ""}.`;
  },
  run: (p) => {
    const f = line(p.fromId), t = line(p.toId);
    if (f.name !== p.fromName || t.name !== p.toName) bad("Those lines changed since this was suggested, so nothing was moved.");
    if (p.amount > f.amount) bad(`${f.name} no longer has ${usd(p.amount)} to move, so nothing was moved.`);
    const fromNow = round2(f.amount - p.amount), toNow = round2(t.amount + p.amount);
    updateLine(f.id, { amount: fromNow });
    updateLine(t.id, { amount: toNow });
    return { text: `Moved ${usd(p.amount)} a month from ${f.name} to ${t.name}.`, undo: { fromId: f.id, toId: t.id, fromWas: f.amount, toWas: t.amount, fromNow, toNow } };
  },
};

const budgetSet: Spec<{ id: number; name: string; was: number; amount: number }> = {
  validate: (i) => {
    const l = line(i.id);
    const amount = i.amount === 0 || i.amount === "0" ? 0 : amountOf(i.amount);
    return { id: l.id, name: l.name, was: l.amount, amount };
  },
  preview: (p) => `Change ${p.name} from ${usd(p.was)} to ${usd(p.amount)} a month.`,
  run: (p) => {
    const l = line(p.id);
    if (l.name !== p.name) bad("That line changed since this was suggested, so nothing was changed.");
    updateLine(l.id, { amount: p.amount });
    return { text: `${l.name} is now ${usd(p.amount)} a month (it was ${usd(l.amount)}).`, undo: { id: l.id, was: l.amount, now: p.amount } };
  },
};

const budgetAdd: Spec<{ kind: "expense" | "saving" | "income"; name: string; amount: number }> = {
  validate: (i) => {
    const kind = i.kind === "income" || i.kind === "saving" ? i.kind : "expense";
    const name = clean(i.name, 60);
    if (name.length < 2) bad("Give the new budget line a name.");
    if (get("SELECT id FROM budget_lines WHERE lower(name) = lower(?)", name)) bad(`You already have a line called ${name}.`);
    return { kind, name, amount: amountOf(i.amount) };
  },
  preview: (p) => `Add a ${p.kind === "expense" ? "spending" : p.kind} line: ${p.name}, ${usd(p.amount)} a month.`,
  run: (p) => { const id = addLine({ kind: p.kind, name: p.name, amount: p.amount }); return { text: `Added ${p.name} at ${usd(p.amount)} a month.`, undo: { id, amount: p.amount } }; },
};

const esc = (s: string) => s.replace(/\\/g, "\\\\").replace(/;/g, "\\;").replace(/,/g, "\\,").replace(/\n/g, "\\n");
const icsTime = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
const calendarEvent: Spec<{ title: string; start: string; end: string; location: string; notes: string }> = {
  validate: (i, now) => {
    const title = clean(i.title, 120);
    if (title.length < 2) bad("Give the event a title.");
    const start = when(i.start, "start time", now);
    const end = i.end === undefined || i.end === null || i.end === "" ? new Date(Date.parse(start) + 3_600_000).toISOString() : when(i.end, "end time", now);
    if (Date.parse(end) <= Date.parse(start)) bad("The event must end after it starts.");
    if (Date.parse(end) - Date.parse(start) > 14 * 86_400_000) bad("That event is longer than two weeks.");
    return { title, start, end, location: clean(i.location, 160), notes: clean(i.notes, 500) };
  },
  preview: (p) => `Add "${p.title}" to your calendar on ${fmtWhen(p.start)}${p.location ? ` at ${p.location}` : ""}.`,
  run: async (p) => {
    try {
      const made = await calendarApi().insert({ ...p, tz: getPrefs().tz });
      return { text: `Added "${p.title}" to your Google Calendar for ${fmtWhen(p.start)}.`, undo: { eventId: made.id } };
    } catch (e) {
      if (!(e instanceof CalendarUnavailable)) throw e;
      // Google is not connected for calendars yet: fall back to a file you open on your phone.
      const f = makeIcs(p);
      const why = e.reason === "needs-reauth" ? " To let me add events directly, run npm run auth on the server once more and allow calendar access." : "";
      return { text: `Saved ${f.name} in your Files. Open it on your phone and tap Add to Calendar.${why}`, undo: { fileId: f.id } };
    }
  },
};
const makeIcs = (p: { title: string; start: string; end: string; location: string; notes: string }) => {
  {
    const ics = ["BEGIN:VCALENDAR", "VERSION:2.0", "PRODID:-//Opus//EN", "BEGIN:VEVENT", `UID:opus-${Date.now().toString(36)}@opus`, `DTSTAMP:${icsTime(new Date().toISOString())}`,
      `DTSTART:${icsTime(p.start)}`, `DTEND:${icsTime(p.end)}`, `SUMMARY:${esc(p.title)}`, ...(p.location ? [`LOCATION:${esc(p.location)}`] : []), ...(p.notes ? [`DESCRIPTION:${esc(p.notes)}`] : []), "END:VEVENT", "END:VCALENDAR"].join("\r\n") + "\r\n";
    return saveFile(`${p.title.replace(/[^\w -]+/g, "").trim().slice(0, 40) || "event"}.ics`, Buffer.from(ics, "utf8"), "opus");
  }
};

const automation: Spec<Rule> = {
  validate: (i) => { try { return checkRule(i); } catch (e) { if (e instanceof RuleError) bad(e.message); throw e; } },
  preview: (p) => `New rule: ${describeRule(p)}`,
  run: (p) => { try { return { text: `Rule on: ${describeRule(p)}`, undo: { ruleId: addRule(p) } }; } catch (e) { if (e instanceof RuleError) bad(e.message); throw e; } },
};

const SPECS = { reminder, budget_move: budgetMove, budget_set: budgetSet, budget_add: budgetAdd, calendar_event: calendarEvent, automation } as unknown as Record<ActionKind, Spec<unknown>>;

export interface Proposed { kind: ActionKind; payload: Record<string, unknown>; preview: string }

/** Checks a proposal from the model. Throws ActionError with a plain message the model can use to fix it. */
export function prepare(kind: string, input: unknown, now = new Date()): Proposed {
  if (!isActionKind(kind)) bad(`"${kind}" is not something Opus can do. It can set reminders, change the budget, add calendar events and make rules.`);
  if (!input || typeof input !== "object" || Array.isArray(input)) bad("Send the details as an object.");
  const spec = SPECS[kind as ActionKind];
  const payload = spec.validate(input as Record<string, unknown>, now) as Record<string, unknown>;
  return { kind: kind as ActionKind, payload, preview: spec.preview(payload) };
}

/** Does it, after you approved it. Everything is checked again because time has passed since it was suggested. */
export async function performUndoable(kind: string, payloadJson: string | null, now = new Date()): Promise<{ result: string; undo: string | null }> {
  if (!isActionKind(kind)) bad("This is not an action Opus can do.");
  let payload: unknown;
  try { payload = JSON.parse(payloadJson ?? ""); } catch { bad("The details of this action are missing."); }
  const spec = SPECS[kind as ActionKind];
  // Checked again (a reminder you approve late is still valid), but what runs is the payload you were shown, so a line that was
  // renamed or changed since is noticed by run() instead of being quietly replaced by its new self.
  spec.validate(payload as Record<string, unknown>, new Date(now.getTime() - 86_400_000));
  const done = await spec.run(payload);
  return { result: done.text, undo: done.undo ? JSON.stringify(done.undo) : null };
}
export const perform = async (kind: string, payloadJson: string | null, now = new Date()): Promise<string> => (await performUndoable(kind, payloadJson, now)).result;

/** Takes an action back. Only if nothing it touched has changed since, so it never overwrites something you did afterwards. */
export async function undoAction(kind: string, undoJson: string | null): Promise<string> {
  if (!isActionKind(kind)) bad("This is not an action Opus can take back.");
  let u: Record<string, number> & { eventId?: string };
  try { u = JSON.parse(undoJson ?? ""); } catch { return bad("There is nothing recorded to take back."); }
  const amountOf2 = (id: number) => get<LineRow>("SELECT * FROM budget_lines WHERE id = ?", id);
  if (kind === "reminder") {
    const r = get<{ status: string }>("SELECT status FROM reminders WHERE id = ?", u.reminderId!);
    if (!r) return bad("That reminder is already gone.");
    if (r.status !== "waiting") return bad("That reminder has already gone off or been cancelled.");
    run("UPDATE reminders SET status = 'cancelled' WHERE id = ?", u.reminderId!);
    return "Reminder cancelled.";
  }
  if (kind === "automation") return removeRule(u.ruleId!) ? "Rule removed." : bad("That rule is already gone.");
  if (kind === "calendar_event") {
    if (typeof u.eventId === "string") {
      const gone = await calendarApi().removeOurs(u.eventId).catch((e) => bad(e instanceof CalendarUnavailable ? "Google would not let Opus change your calendar just now, so the event is still there." : "Could not reach your calendar. Try again."));
      return gone ? "Removed it from your calendar." : bad("That event is already gone, or is not one Opus made.");
    }
    return deleteFile(u.fileId!) ? "Calendar file removed from your Files." : bad("That file is already gone.");
  }
  if (kind === "budget_set") {
    const l = amountOf2(u.id!); if (!l || l.amount !== u.now) return bad("That line changed since, so nothing was reverted.");
    updateLine(l.id, { amount: u.was }); return `${l.name} is back to ${usd(u.was!)} a month.`;
  }
  if (kind === "budget_move") {
    const f = amountOf2(u.fromId!), t = amountOf2(u.toId!);
    if (!f || !t || f.amount !== u.fromNow || t.amount !== u.toNow) return bad("Those lines changed since, so nothing was reverted.");
    updateLine(f.id, { amount: u.fromWas }); updateLine(t.id, { amount: u.toWas }); return `Moved it back: ${f.name} and ${t.name} are as they were.`;
  }
  const l = amountOf2(u.id!); if (!l || l.amount !== u.amount) return bad("That line changed since, so nothing was removed.");
  removeLine(l.id); return `Removed ${l.name}.`;
}

// ---- reminders ---------------------------------------------------------------------------------------------------------

export interface ReminderRow { id: number; text: string; due_at: string; status: "waiting" | "fired" | "cancelled" }
export const waitingReminders = () => all<ReminderRow>("SELECT * FROM reminders WHERE status = 'waiting' ORDER BY due_at LIMIT 30");
export function cancelReminder(id: number) {
  const r = get<ReminderRow>("SELECT * FROM reminders WHERE id = ?", id);
  if (!r || r.status !== "waiting") return;
  run("UPDATE reminders SET status = 'cancelled' WHERE id = ?", id);
  logActivity({ kind: "system", job: "reminders", summary: `You cancelled a reminder: "${cleanForLog(r.text, 80)}"` });
}

/** Sends the reminders that have come due. Each is sent once. Called every minute. */
export async function fireReminders(now = new Date()): Promise<number> {
  const due = all<ReminderRow>("SELECT * FROM reminders WHERE status = 'waiting' AND due_at <= ? ORDER BY due_at LIMIT 20", now.toISOString());
  for (const r of due) {
    run("UPDATE reminders SET status = 'fired', fired_at = ? WHERE id = ?", nowIso(), r.id);
    try { await raise({ kind: "system", level: "notify", tab: "today", title: "Reminder", body: r.text, why: "You asked Opus to remind you." }); }
    catch (err) { console.warn("[reminders] could not deliver:", err instanceof Error ? err.message : err); }
  }
  return due.length;
}

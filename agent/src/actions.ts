import { all, cleanForLog, get, logActivity, nowIso, run } from "./db.js";
import { addLine, FinanceError, removeLine, updateLine } from "./finance.js";
import { deleteFile, saveFile } from "./files.js";
import { getPrefs, raise } from "./notifications.js";
import { calendarApi, CalendarUnavailable, type NewEvent } from "./gcal.js";
import { addRule, checkRule, describeRule, removeRule, RuleError, type Rule } from "./automations.js";
import { ActionError, amountOf, bad, clean, fmtWhen, has, pick, round2, usd } from "./actionkit.js";
import { CHANGES, GROUPS, lineOf, type ChangeKind, type Group, type Kind } from "./changes.js";
import { recorded, rehearse, rewind, settle, type Diff } from "./undo.js";
import { WorkError } from "./work.js";
import { PayError } from "./pay.js";
import { NoteError } from "./notes.js";
import { OutlookError } from "./outlookdata.js";
import { DraftError } from "./drafts.js";
import { RouterError } from "./router.js";
import { HeaderError } from "./mailsafe.js";

export { ActionError, GROUPS, type Group };

/**
 * Everything Opus can change for you, in one place. Each change is a fixed kind with a fixed shape. The exact effect is
 * written out from the checked details (not from anything the model wrote), and what it did is recorded so you can take it
 * back. There is no kind for sending mail, moving real money, or changing passwords, keys or sign-ins.
 *
 * The first few, which reach outside Opus's own tables (your calendar) or came first, are written out here. The rest are in
 * changes.ts.
 */

const FIRST_KINDS = ["reminder", "budget_move", "budget_set", "budget_add", "calendar_event", "calendar_change", "calendar_remove", "automation"] as const;
type FirstKind = (typeof FIRST_KINDS)[number];
export type ActionKind = FirstKind | ChangeKind;
export const ACTION_KINDS = [...FIRST_KINDS, ...(Object.keys(CHANGES) as ChangeKind[])] as readonly ActionKind[];
export const isActionKind = (k: string): k is ActionKind => (ACTION_KINDS as readonly string[]).includes(k);
const isFirst = (k: ActionKind): k is FirstKind => (FIRST_KINDS as readonly string[]).includes(k);

const FIRST_USE: Record<FirstKind, { group: Group; use: string }> = {
  reminder: { group: "reminders", use: "{text, at}: remind the user once" },
  automation: { group: "reminders", use: `{name, trigger, action}: a standing rule (whenever X, do Y). trigger is one of {type:"time", every:"day"|"week"|"month", at:"HH:MM", day? (0-6 from Sunday, or 1-31)}, {type:"payday"}, {type:"charge", shop?, over?}, {type:"balance", below}, {type:"mail", from?, subject?}, {type:"event", title, hoursBefore}; action is {type:"notify", text} or {type:"brief", kind: morning|evening|weekly|monthly}` },
  budget_move: { group: "budget", use: "{from, to, amount}: move monthly dollars between two budget lines, by name" },
  budget_set: { group: "budget", use: "{name, amount}: change what a budget line gets a month" },
  budget_add: { group: "budget", use: "{kind: expense|saving|income, name, amount}: a new budget line" },
  calendar_event: { group: "calendar", use: "{title, start, end?, location?, notes?}: put an event in Google Calendar" },
  calendar_change: { group: "calendar", use: "{event, title?, start?, end?, location?, notes?}: move or change an event Opus added. Moving the start keeps the length" },
  calendar_remove: { group: "calendar", use: "{event}: remove an event Opus added. Events the user made themselves are changed in Google Calendar" },
};
export const groupOf = (k: ActionKind): Group => (isFirst(k) ? FIRST_USE[k].group : CHANGES[k].group);
/** True for a change that can't be taken back. It always waits for your tap. */
export const isFinal = (k: ActionKind) => !isFirst(k) && CHANGES[k].final === true;
/** The list of kinds as the model reads it. */
export const kindsGuide = () => GROUPS.map((g) => `${g.toUpperCase()}\n${ACTION_KINDS.filter((k) => groupOf(k) === g).map((k) => `- ${k} ${isFirst(k) ? FIRST_USE[k].use : CHANGES[k].use}.`).join("\n")}`).join("\n");

const PLAIN = [WorkError, PayError, FinanceError, RuleError, NoteError, OutlookError, DraftError, RouterError, HeaderError];
/** Messages the rest of Opus writes for you to read are passed on; anything else is a fault and stays one. */
function plainly<T>(fn: () => T): T {
  try { return fn(); } catch (e) { if (PLAIN.some((c) => e instanceof c)) return bad((e as Error).message); throw e; }
}

const when = (v: unknown, what: string, now: Date): string => {
  const t = typeof v === "string" ? Date.parse(v) : NaN;
  if (Number.isNaN(t)) bad(`Give the ${what} as a date and time with a time zone, like 2026-03-04T09:00:00-05:00.`);
  if (t < now.getTime() - 5 * 60_000) bad(`The ${what} is in the past.`);
  if (t > now.getTime() + 2 * 365 * 86_400_000) bad(`The ${what} is more than two years away.`);
  return new Date(t).toISOString();
};

interface LineRow { id: number; kind: string; name: string; amount: number }
const line = (id: unknown): LineRow => lineOf(id);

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
    const from = line(i.fromId ?? i.from), to = line(i.toId ?? i.to);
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
    const l = line(i.id ?? i.name);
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

interface Event { eventId: string; title: string; start: string; end: string; location: string; notes: string }
/** The events Opus put in your calendar that are still ahead, each as it stands after any later change. */
function ourEvents(now = new Date()): Event[] {
  const out = new Map<string, Event>();
  for (const a of all<{ kind: string; payload: string; undo: string | null }>("SELECT kind, payload, undo FROM approvals WHERE status = 'approved' AND kind IN ('calendar_event', 'calendar_change', 'calendar_remove') ORDER BY decided_at, rowid")) {
    const p = JSON.parse(a.payload) as Event, eventId = (JSON.parse(a.undo ?? "{}") as { eventId?: string }).eventId;
    if (!eventId) continue; // a file, not a calendar entry
    if (a.kind === "calendar_remove") out.delete(p.eventId); else out.set(eventId, { eventId, title: p.title, start: p.start, end: p.end, location: p.location, notes: p.notes });
  }
  return [...out.values()].filter((e) => Date.parse(e.end) > now.getTime() - 86_400_000);
}
const eventOf = (i: Record<string, unknown>) => {
  const mine = ourEvents();
  if (typeof i.eventId === "string") return mine.find((e) => e.eventId === i.eventId) ?? bad("That event is no longer one Opus can change.");
  return pick(mine, i.event, { what: "event", id: (e) => e.eventId, label: (e) => `${e.title}, ${fmtWhen(e.start)}`, also: (e) => e.location, missing: mine.length ? undefined : "Opus has not added any events that are still ahead. The user changes events they made themselves in Google Calendar." });
};
const asNew = (e: Event): NewEvent => ({ title: e.title, start: e.start, end: e.end, location: e.location, notes: e.notes, tz: getPrefs().tz });
const calendarSays = (e: unknown): never => bad(e instanceof CalendarUnavailable ? "Google would not let Opus change your calendar just now." : "Could not reach your calendar. Try again.");
const calendarChange: Spec<Event & { was: Event }> = {
  validate: (i, now) => {
    const was = eventOf(i), title = has(i, "title") ? clean(i.title, 120) : was.title;
    if (title.length < 2) bad("Give the event a title.");
    const start = has(i, "start") && i.start !== was.start ? when(i.start, "start time", now) : was.start;
    const end = has(i, "end") && i.end !== was.end ? when(i.end, "end time", now) : new Date(Date.parse(start) + Date.parse(was.end) - Date.parse(was.start)).toISOString();
    if (Date.parse(end) <= Date.parse(start)) bad("The event must end after it starts.");
    const next = { eventId: was.eventId, title, start, end, location: has(i, "location") ? clean(i.location, 160) : was.location, notes: has(i, "notes") ? clean(i.notes, 500) : was.notes };
    if (JSON.stringify(next) === JSON.stringify(was)) bad("Say what to change about the event.");
    return { ...next, was };
  },
  preview: (p) => `Change "${p.was.title}" on ${fmtWhen(p.was.start)} to ${p.title !== p.was.title ? `"${p.title}" on ` : ""}${fmtWhen(p.start)}${p.location && p.location !== p.was.location ? ` at ${p.location}` : ""}${p.notes !== p.was.notes ? ", with new notes" : ""}.`,
  run: async (p) => {
    const ok = await calendarApi().changeOurs(p.eventId, asNew(p)).catch(calendarSays);
    if (!ok) bad("That event is gone from your calendar, or is not one Opus made.");
    return { text: `"${p.title}" is now on ${fmtWhen(p.start)}${p.location ? ` at ${p.location}` : ""} in your Google Calendar.`, undo: { eventId: p.eventId, was: p.was } };
  },
};
const calendarRemove: Spec<Event> = {
  validate: (i) => eventOf(i),
  preview: (p) => `Remove "${p.title}" on ${fmtWhen(p.start)} from your calendar.`,
  run: async (p) => {
    if (!(await calendarApi().removeOurs(p.eventId).catch(calendarSays))) bad("That event is already gone, or is not one Opus made.");
    return { text: `Removed "${p.title}" from your Google Calendar.`, undo: { eventId: p.eventId, was: p } };
  },
};

const automation: Spec<Rule> = {
  validate: (i) => { try { return checkRule(i); } catch (e) { if (e instanceof RuleError) bad(e.message); throw e; } },
  preview: (p) => `New rule: ${describeRule(p)}`,
  run: (p) => { try { return { text: `Rule on: ${describeRule(p)}`, undo: { ruleId: addRule(p) } }; } catch (e) { if (e instanceof RuleError) bad(e.message); throw e; } },
};

const FIRST = { reminder, budget_move: budgetMove, budget_set: budgetSet, budget_add: budgetAdd, calendar_event: calendarEvent, calendar_change: calendarChange, calendar_remove: calendarRemove, automation } as unknown as Record<FirstKind, Spec<unknown>>;

export interface Proposed { kind: ActionKind; payload: Record<string, unknown>; preview: string }

/** Checks a change the model asked for. Throws ActionError with a plain message the model can use to fix it. */
export function prepare(kind: string, input: unknown, now = new Date()): Proposed {
  if (!isActionKind(kind)) return bad(`"${kind}" is not something Opus can do. Pick one of: ${ACTION_KINDS.join(", ")}.`);
  if (!input || typeof input !== "object" || Array.isArray(input)) bad("Send the details as an object.");
  const i = input as Record<string, unknown>;
  if (isFirst(kind)) {
    const payload = FIRST[kind].validate(i, now) as Record<string, unknown>;
    return { kind, payload, preview: FIRST[kind].preview(payload) };
  }
  const k = CHANGES[kind] as Kind<unknown>;
  return plainly(() => {
    const payload = k.read(i) as Record<string, unknown>, preview = k.preview(payload);
    // Tried out and put back, so anything the rest of Opus would refuse is known now, not after you tap.
    if (k.touches) rehearse(() => k.run(payload));
    return { kind, payload, preview };
  });
}

/** Fine to do straight away even when this answer has read something from outside. */
export const isCalm = (p: Proposed) => !isFirst(p.kind) && ((CHANGES[p.kind] as Kind<unknown>).calm?.(p.payload) ?? false);

/** Does it. What runs is exactly the details you were shown; if what they are about has moved on since, it says so and does nothing. */
export async function performUndoable(kind: string, payloadJson: string | null, now = new Date()): Promise<{ result: string; undo: string | null }> {
  if (!isActionKind(kind)) return bad("This is not an action Opus can do.");
  let payload: unknown;
  try { payload = JSON.parse(payloadJson ?? ""); } catch { bad("The details of this action are missing."); }
  if (isFirst(kind)) {
    const spec = FIRST[kind];
    // Checked again (a reminder you approve late is still valid), but what runs is the payload you were shown, so a line that was
    // renamed or changed since is noticed by run() instead of being quietly replaced by its new self.
    spec.validate(payload as Record<string, unknown>, new Date(now.getTime() - 86_400_000));
    const done = await spec.run(payload);
    if (kind.startsWith("budget_")) settle(["budget_lines"]);
    return { result: done.text, undo: done.undo ? JSON.stringify(done.undo) : null };
  }
  const k = CHANGES[kind] as Kind<unknown>;
  if (!k.touches) return { result: await k.run(payload), undo: null };
  const scopes = k.touches(payload);
  const { value, diff } = plainly(() => {
    run("SAVEPOINT change");
    try { const r = recorded(scopes, () => k.run(payload) as string); run("RELEASE change"); return r; }
    catch (e) { run("ROLLBACK TO change"); run("RELEASE change"); throw e; }
  });
  if (!diff.length) return { result: `${value} It was already like that.`, undo: null };
  settle(diff.map((d) => d.table));
  return { result: value, undo: JSON.stringify({ rows: diff }) };
}
export const perform = async (kind: string, payloadJson: string | null, now = new Date()): Promise<string> => (await performUndoable(kind, payloadJson, now)).result;

/** Takes an action back. Only if nothing it touched has changed since, so it never overwrites something you did afterwards. */
export async function undoAction(kind: string, undoJson: string | null): Promise<string> {
  if (!isActionKind(kind)) bad("This is not an action Opus can take back.");
  let u: Record<string, number> & { eventId?: string; was?: unknown; rows?: Diff[] };
  try { u = JSON.parse(undoJson ?? ""); } catch { return bad("There is nothing recorded to take back."); }
  if (Array.isArray(u.rows)) return rewind(u.rows) ? "Everything is back as it was." : bad("Something it changed has moved on since, so nothing was put back.");
  const lineNow = (id: number) => get<LineRow>("SELECT * FROM budget_lines WHERE id = ?", id);
  if (kind === "reminder") {
    const r = get<{ status: string }>("SELECT status FROM reminders WHERE id = ?", u.reminderId!);
    if (!r) return bad("That reminder is already gone.");
    if (r.status !== "waiting") return bad("That reminder has already gone off or been cancelled.");
    run("UPDATE reminders SET status = 'cancelled' WHERE id = ?", u.reminderId!);
    return "Reminder cancelled.";
  }
  if (kind === "automation") return removeRule(u.ruleId!) ? "Rule removed." : bad("That rule is already gone.");
  if (kind === "calendar_change") return (await calendarApi().changeOurs(u.eventId!, asNew(u.was as Event)).catch(calendarSays)) ? "The event is back as it was." : bad("That event is gone from your calendar.");
  if (kind === "calendar_remove") {
    const made = await calendarApi().insert(asNew(u.was as Event)).catch(calendarSays);
    // It comes back under a new number, so what Opus knows about the event has to point at that one.
    run("UPDATE approvals SET undo = replace(undo, ?, ?), payload = replace(payload, ?, ?) WHERE kind IN ('calendar_event', 'calendar_change') AND undo IS NOT NULL", u.eventId!, made.id, u.eventId!, made.id);
    return "The event is back in your calendar.";
  }
  if (kind === "calendar_event") {
    if (typeof u.eventId === "string") {
      const gone = await calendarApi().removeOurs(u.eventId).catch((e) => bad(e instanceof CalendarUnavailable ? "Google would not let Opus change your calendar just now, so the event is still there." : "Could not reach your calendar. Try again."));
      return gone ? "Removed it from your calendar." : bad("That event is already gone, or is not one Opus made.");
    }
    return deleteFile(u.fileId!) ? "Calendar file removed from your Files." : bad("That file is already gone.");
  }
  if (kind === "budget_set") {
    const l = lineNow(u.id!); if (!l || l.amount !== u.now) return bad("That line changed since, so nothing was reverted.");
    updateLine(l.id, { amount: u.was as number }); return `${l.name} is back to ${usd(u.was as number)} a month.`;
  }
  if (kind === "budget_move") {
    const f = lineNow(u.fromId!), t = lineNow(u.toId!);
    if (!f || !t || f.amount !== u.fromNow || t.amount !== u.toNow) return bad("Those lines changed since, so nothing was reverted.");
    updateLine(f.id, { amount: u.fromWas }); updateLine(t.id, { amount: u.toWas }); return `Moved it back: ${f.name} and ${t.name} are as they were.`;
  }
  const l = lineNow(u.id!); if (!l || l.amount !== u.amount) return bad("That line changed since, so nothing was removed.");
  removeLine(l.id); return `Removed ${l.name}.`;
}

/** Takes back one change from the record, by its id. */
export async function revertApproval(id: string): Promise<{ ok: boolean; message: string }> {
  const a = get<{ id: string; kind: string; title: string; status: string; undo: string | null }>("SELECT * FROM approvals WHERE id = ?", id);
  if (!a || a.status !== "approved" || !a.undo || !isActionKind(a.kind)) return { ok: false, message: "That can't be undone." };
  try {
    const msg = await undoAction(a.kind, a.undo);
    if (a.kind.startsWith("budget_")) settle(["budget_lines"]);
    run("UPDATE approvals SET status = 'undone', result = ?, undo = NULL, decided_at = ? WHERE id = ?", msg, nowIso(), id);
    logActivity({ kind: "system", job: "approvals", summary: `You undid: ${a.title}. ${msg}` });
    return { ok: true, message: msg };
  } catch (e) {
    const why = e instanceof ActionError ? e.message : "Something went wrong.";
    return { ok: false, message: `Not undone: ${why}` };
  }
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

import { listAccounts } from "./accounts.js";
import { amountOf, bad, clean, dayOf, dayOrNone, fmtWhen, has, niceDay, pick, round2, usd } from "./actionkit.js";
import { dismissInsight } from "./attention.js";
import { checkRule, describeRule, removeRule, updateRule, type RuleRow } from "./automations.js";
import { BRIEF_KINDS, getBriefPrefs, setBriefPrefs, type BriefKind } from "./brief.js";
import { CATEGORY_LIST, merchantKey } from "./categorize.js";
import { deleteClient, PHASES, setProgress } from "./clients.js";
import { createContract, getSettings, saveSettings, updateContract } from "./contracts.js";
import { all, get, kvGet, kvSet, logActivity, nowIso, run } from "./db.js";
import { dismissDraft, editDraft, recipientOf, waitingDrafts, type DraftRow } from "./drafts.js";
import { addBill, addGoal, buildFinance, removeBill, removeGoal, removeLine, setAside, undoSetAside, updateGoal } from "./finance.js";
import { deleteFile, listFiles } from "./files.js";
import { addDays, addInvoice, editInvoice, fromContract, INVOICE_KINDS, invoiceProblems, invoiceTotals, listInvoices, removeInvoice, type Invoice, type InvoiceEdit, type InvoiceKind, type Line as InvoiceLine, type NewInvoice } from "./invoices.js";
import { setShopRule } from "./moneyalerts.js";
import { NOTE_KINDS, pausedKinds, removeNote, setPausedKinds, updateNote, type NoteRow } from "./notes.js";
import { getPrefs, KINDS, markRead, setPrefs } from "./notifications.js";
import { getOutlookSettings, setOutlookSettings, setSubscriptionAccount } from "./outlookdata.js";
import { buildOverview } from "./overview.js";
import { clearPay, getPayConfig, setPay } from "./pay.js";
import { JOBS, setTier } from "./router.js";
import { addrOf, forget, learn } from "./senders.js";
import type { Scope } from "./undo.js";
import { addShift, checkPayDay, confirmShift, describePayDay, expectedFor, getWork, lagFromStart, localDate, periods, rateNow, rejectShift, setPayDay, setWork, type ShiftRow } from "./work.js";

/**
 * Everything in Opus you can change by asking in chat. Each kind has a fixed shape: `read` checks what was asked against
 * what is really there, `preview` and the result are written here from the checked details (never by the model), and
 * `touches` says which rows it may alter, so the change can be taken back exactly. Mostly these call the same functions
 * the buttons call, so chat can never do something a button would refuse.
 *
 * Not here on purpose: sending email, moving real money, unlinking a bank, passwords, keys and sign-ins, and which
 * changes wait for your tap. Those stay yours.
 */

export const GROUPS = ["hours", "budget", "reminders", "calendar", "clients", "settings"] as const;
export type Group = (typeof GROUPS)[number];
type In = Record<string, unknown>;

export interface Kind<P> {
  group: Group;
  /** What the model is told: the details to send, then what it is for. */
  use: string;
  read(i: In): P;
  preview(p: P): string;
  touches?(p: P): Scope[];
  run(p: P): string | Promise<string>;
  /** This one can't be taken back, so it always waits for your tap. */
  final?: true;
  /** Fine to do even after reading an email: it only affects something you will read before it goes anywhere. */
  calm?(p: P): boolean;
}
const kind = <P>(k: Kind<P>): Kind<unknown> => k as unknown as Kind<unknown>;

const kv = (key: string): Scope => ({ table: "kv", where: "key = ?", args: [key] });
const list = (xs: string[]) => (xs.length < 2 ? xs.join("") : `${xs.slice(0, -1).join(", ")} and ${xs.at(-1)}`);
const only = (i: In, keys: string[]) => Object.fromEntries(keys.filter((k) => has(i, k)).map((k) => [k, i[k]]));
const something = (o: In, what: string) => { if (!Object.keys(o).length) bad(`Say what to change: ${what}.`); return o; };
const yes = (v: unknown, what: string) => (typeof v === "boolean" ? v : bad(`Send ${what} as true or false.`));
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const time = (v: unknown, what: string) => (typeof v === "string" && HHMM.test(v) ? v : bad(`Give the ${what} as a 24 hour time, like 09:00 or 17:30.`));
const log = (job: string, summary: string) => logActivity({ kind: "system", job, summary });

// ---- hours and pay ---------------------------------------------------------------------------------------------------

const tz = () => getPrefs().tz;
const hm = (iso: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz(), hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));
const shiftName = (s: ShiftRow) => `${niceDay(localDate(s.start_at, tz()))} ${hm(s.start_at)} to ${s.end_at ? hm(s.end_at) : "?"}`;
/** The shift you mean, by its number or by its day. */
function shiftOf(i: In, statuses = ["open", "pending", "confirmed"]): ShiftRow {
  const rows = all<ShiftRow>("SELECT * FROM shifts WHERE status IN ('open', 'pending', 'confirmed') ORDER BY start_at DESC LIMIT 400").filter((s) => statuses.includes(s.status));
  if (has(i, "id")) return rows.find((s) => s.id === Number(i.id)) ?? bad("There is no shift with that number.");
  const day = dayOf(i.date, "day"), on = rows.filter((s) => localDate(s.start_at, tz()) === day);
  if (!on.length) return bad(`There is no ${statuses.length === 1 ? "unconfirmed " : ""}shift on ${niceDay(day)}.${rows.length ? ` The latest are ${rows.slice(0, 5).map(shiftName).join("; ")}.` : ""} To add one, use shift_add.`);
  if (on.length > 1) return bad(`There are ${on.length} shifts on ${niceDay(day)}: ${on.map((s) => `[#${s.id}] ${shiftName(s)}`).join("; ")}. Use the number.`);
  return on[0]!;
}
/** What the pay period a day is in comes to, so a change to it can say what it did to your pay. */
function periodPay(day: string) {
  const p = periods(), q = p && [p.current, p.previous].find((x) => day >= x.start && day <= x.end);
  if (!q) return null;
  const e = expectedFor(q);
  return { label: q === p.current ? "this pay period" : "that pay period", gross: e.gross, hours: e.hours, on: e.days.find((d) => d.date === day)?.hours ?? 0 };
}
function paySay(day: string, was: ReturnType<typeof periodPay>): string {
  const now = periodPay(day);
  if (!now || !was || now.gross === null || was.gross === null || now.gross === was.gross) return "";
  return ` ${now.label[0]!.toUpperCase()}${now.label.slice(1)} is now ${now.hours} hours and ${usd(now.gross)} before tax (it was ${usd(was.gross)}).`;
}
const span = (a: string, b: string) => (a === b ? niceDay(a) : `${niceDay(a)} to ${niceDay(b)}`);
const plusDay = (d: string) => new Date(Date.parse(`${d}T12:00:00Z`) + 86_400_000).toISOString().slice(0, 10);

const WORK_KEYS: Record<string, string> = { place: "workplace circle", rate: "hourly rate", otAfter: "overtime starts after", otMult: "overtime pays", lagDays: "days from period end to payday", roundMin: "rounding", stubFrom: "paystub sender" };
/** The dates that come out of it, which is what a person can check. */
const periodSays = () => { const p = periods()?.current; return p ? ` The pay period now runs ${niceDay(p.start)} to ${niceDay(p.end)}, paid ${niceDay(p.payday)}.` : ""; };
const workValue = (k: string, v: unknown) => (v === null || v === "" ? "not set" : k === "rate" ? `${usd(Number(v))} an hour` : k === "otAfter" ? `${v} hours a week` : k === "otMult" ? `${v} times your rate` : k === "roundMin" ? `${v} minutes` : String(v));

const hours = {
  pay_day: kind<{ from: string; to: string; day: ReturnType<typeof checkPayDay> }>({
    group: "hours",
    use: `{date, until?, multiplier | rate | amount, extra?, note?}: what a day pays. "Double time today" is {date: "today", multiplier: 2}; time and a half is 1.5; rate is dollars an hour that day; amount is the whole day whatever the hours (holiday pay); extra is dollars on top; multiplier 1 puts it back to normal. Works before or after the shift is in, so do not wait for hours`,
    read: (i) => {
      const from = dayOf(i.date, "day"), to = i.until === undefined || i.until === null ? from : dayOf(i.until, "last day");
      if (to < from) bad("The last day is before the first.");
      if (Date.parse(to) - Date.parse(from) > 60 * 86_400_000) bad("That is more than two months. Pick a shorter stretch, or change the hourly rate with work_settings.");
      return { from, to, day: checkPayDay(i) };
    },
    preview: (p) => `${span(p.from, p.to)} ${p.from === p.to ? "pays" : "each pay"} ${p.day ? describePayDay(p.day, rateNow().rate) : "your usual rate"}.`,
    touches: (p) => [{ table: "pay_days", where: "date >= ? AND date <= ?", args: [p.from, p.to] }],
    run: (p) => {
      const was = periodPay(p.from);
      for (let d = p.from; d <= p.to; d = plusDay(d)) setPayDay(d, p.day);
      const said = `${span(p.from, p.to)} ${p.from === p.to ? "now pays" : "now each pay"} ${p.day ? describePayDay(p.day, rateNow().rate) : "your usual rate"}.`;
      const now = periodPay(p.from);
      const waits = p.day && p.day.amount === null && p.from === p.to && now?.on === 0 ? " No confirmed hours on that day yet. It counts as soon as your shift is in." : "";
      return `${said}${paySay(p.from, was)}${waits}${p.day && rateNow().rate === null && p.day.mult !== null ? " Opus does not know your hourly rate yet." : ""}`;
    },
  }),
  shift_add: kind<{ date: string; from: string; to: string }>({
    group: "hours", use: "{date, from, to}: add a shift that is missing, 24 hour times. It is confirmed at once",
    read: (i) => ({ date: dayOf(i.date, "day"), from: time(i.from, "start"), to: time(i.to, "finish") }),
    preview: (p) => `Add a shift on ${niceDay(p.date)}, ${p.from} to ${p.to}.`,
    touches: () => [{ table: "shifts" }],
    run: (p) => { const was = periodPay(p.date); addShift(p); return `Added a shift on ${niceDay(p.date)}, ${p.from} to ${p.to}.${paySay(p.date, was)}`; },
  }),
  shift_edit: kind<{ id: number; name: string; date: string; from: string; to: string }>({
    group: "hours", use: "{date | id, from?, to?, newDate?}: correct a shift's times or day. Also closes one that never ended, and confirms it",
    read: (i) => {
      const s = shiftOf(i);
      if (!has(i, "from") && !has(i, "to") && !has(i, "newDate")) bad("Say the right start, finish or day.");
      if (!has(i, "to") && !s.end_at) bad("Say when that shift finished.");
      return { id: s.id, name: shiftName(s), date: has(i, "newDate") ? dayOf(i.newDate, "new day") : localDate(s.start_at, tz()), from: has(i, "from") ? time(i.from, "start") : hm(s.start_at), to: has(i, "to") ? time(i.to, "finish") : hm(s.end_at!) };
    },
    preview: (p) => `Change your shift ${p.name} to ${niceDay(p.date)} ${p.from} to ${p.to}, and confirm it.`,
    touches: () => [{ table: "shifts" }],
    run: (p) => {
      const was = periodPay(p.date);
      run("UPDATE shifts SET status = 'pending' WHERE id = ? AND status = 'open'", p.id);
      confirmShift(p.id, { date: p.date, from: p.from, to: p.to });
      log("work", `You corrected a shift: ${niceDay(p.date)} ${p.from} to ${p.to}`);
      return `Your shift on ${niceDay(p.date)} is now ${p.from} to ${p.to}.${paySay(p.date, was)}`;
    },
  }),
  shift_confirm: kind<{ ids: number[]; names: string[]; day: string }>({
    group: "hours", use: "{date | id | all: true}: confirm shifts that are waiting, so they count toward pay",
    read: (i) => {
      const waiting = all<ShiftRow>("SELECT * FROM shifts WHERE status = 'pending' ORDER BY start_at DESC");
      const s = i.all === true ? waiting.filter((x) => x.end_at) : [shiftOf(i, ["pending"])];
      if (!s.length) bad(waiting.length ? "Those shifts have no finishing time. Say when they ended." : "No shifts are waiting to be confirmed.");
      return { ids: s.map((x) => x.id), names: s.map(shiftName), day: localDate(s[0]!.start_at, tz()) };
    },
    preview: (p) => `Confirm ${p.ids.length === 1 ? `your shift ${p.names[0]}` : `${p.ids.length} shifts: ${p.names.join("; ")}`}.`,
    touches: () => [{ table: "shifts" }],
    run: (p) => { const was = periodPay(p.day); for (const id of p.ids) confirmShift(id); return `Confirmed ${list(p.names)}.${paySay(p.day, was)}`; },
  }),
  shift_remove: kind<{ id: number; name: string; day: string }>({
    group: "hours", use: "{date | id}: take a shift out (it was not work)",
    read: (i) => { const s = shiftOf(i); return { id: s.id, name: shiftName(s), day: localDate(s.start_at, tz()) }; },
    preview: (p) => `Take out your shift ${p.name}.`,
    touches: () => [{ table: "shifts" }],
    run: (p) => { const was = periodPay(p.day); rejectShift(p.id); log("work", `You took out a shift: ${p.name}`); return `Took out your shift ${p.name}.${paySay(p.day, was)}`; },
  }),
  work_settings: kind<{ set: In; was: In }>({
    group: "hours", use: "{rate?, otAfter?, otMult?, periodStart?, roundMin?, place?, stubFrom?}: hourly rate from now on, weekly hours before overtime, what overtime pays, the date any one pay period starts (theirs, if they say the dates are off: 'my new period starts tomorrow'), rounding (0, 5, 6, 10, 15), work circle name, who sends paystubs. null clears one",
    read: (raw) => { const i = has(raw, "periodStart") ? { ...raw, lagDays: plainError(() => lagFromStart(dayOf(raw.periodStart, "day your pay period starts"))) } : raw; const set = something(only(i, Object.keys(WORK_KEYS)), "hourly rate, overtime, when a pay period starts, rounding"); const cur = getWork() as unknown as In; return { set, was: Object.fromEntries(Object.keys(set).map((k) => [k, cur[k]])) }; },
    preview: (p) => `Change your work settings: ${Object.keys(p.set).map((k) => `${WORK_KEYS[k]} from ${workValue(k, p.was[k])} to ${workValue(k, p.set[k])}`).join("; ")}.`,
    touches: () => [kv("work")],
    run: (p) => { const now = setWork(p.set) as unknown as In; return `Work settings changed: ${Object.keys(p.set).map((k) => `${WORK_KEYS[k]} is ${workValue(k, now[k])}`).join("; ")}.${has(p.set, "lagDays") ? periodSays() : ""}`; },
  }),
  pay_schedule: kind<{ set: In; clear: boolean }>({
    group: "hours", use: "{payday?, everyDays?: 7 | 14, amount?, clear?: true}: any one payday date, how often, and what one paycheque is (amount null follows the bank deposits)",
    read: (i) => {
      if (i.clear === true) return { set: {}, clear: true };
      const set: In = { ...(has(i, "payday") ? { anchor: dayOf(i.payday, "payday") } : {}), ...(has(i, "everyDays") ? { everyDays: Number(i.everyDays) } : {}), ...(has(i, "amount") ? { amount: i.amount === null ? null : amountOf(i.amount, "paycheque") } : {}) };
      return { set: something(set, "the payday, how often, or the amount"), clear: false };
    },
    preview: (p) => { if (p.clear) return "Forget your pay schedule."; const c = getPayConfig(); return `Set your pay: every ${p.set.everyDays ?? c?.everyDays ?? 14} days${p.set.anchor ? `, with a payday on ${niceDay(p.set.anchor as string)}` : ""}${has(p.set, "amount") ? p.set.amount === null ? ", amount follows your deposits" : `, ${usd(p.set.amount as number)} each` : ""}.`; },
    touches: () => [kv("pay"), kv("pay-seed-v1")],
    run: (p) => { if (p.clear) { clearPay(); return "Your pay schedule is cleared."; } setPay(p.set); const c = getPayConfig()!; return `Your pay is every ${c.everyDays} days, counted from ${niceDay(c.anchor)}, ${c.amount === null ? "and the amount follows your deposits" : `${usd(c.amount)} each`}.`; },
  }),
};

// ---- budget, bills, goals, the bank ------------------------------------------------------------------------------------

interface Line { id: number; kind: string; name: string; amount: number }
interface Goal { id: number; name: string; target: number; saved: number; due: string | null }
interface Bill { id: string; name: string; amount: number | null; cycle: string; next_charge: string | null; status: string; verdict: string; source: string }
export const lineOf = (want: unknown): Line => pick(all<Line>("SELECT id, kind, name, amount FROM budget_lines ORDER BY id"), want, { what: "budget line", id: (l) => l.id, label: (l) => l.name, missing: `That budget line does not exist.${all("SELECT id FROM budget_lines LIMIT 1").length ? ` You have: ${all<Line>("SELECT name FROM budget_lines ORDER BY id LIMIT 30").map((l) => l.name).join("; ")}.` : ""}` });
const goalOf = (i: In): Goal => pick(all<Goal>("SELECT id, name, target, saved, due FROM goals ORDER BY id"), i.id ?? i.goal, { what: "goal", id: (g) => g.id, label: (g) => g.name });
const billOf = (i: In): Bill => pick(all<Bill>("SELECT * FROM subscriptions ORDER BY name"), i.id ?? i.bill, { what: "bill or subscription", id: (b) => b.id, label: (b) => b.name });
const accountOf = (want: unknown) => pick(listAccounts(), want, { what: "account", id: (a) => a.id, label: (a) => a.label, also: (a) => `${a.name} ${a.institution} ${a.kind === "chequing" ? "checking" : ""}` });
/** Still the same thing you were shown? A name that changed means someone moved it on since. */
const still = <T extends { name: string }>(row: T | undefined, name: string, what: string): T => (row && row.name === name ? row : bad(`That ${what} changed since this was suggested, so nothing was changed.`));
const cycleOf = (v: unknown) => (v === "weekly" || v === "monthly" || v === "yearly" ? v : bad("A bill is weekly, monthly or yearly."));
const EVERY: Record<string, string> = { weekly: "a week", monthly: "a month", yearly: "a year" };
const perMonth = (amount: number, cycle: string) => round2(amount * (cycle === "weekly" ? 52 / 12 : cycle === "yearly" ? 1 / 12 : 1));
const lineKey = (id: number): Scope => ({ table: "budget_lines", where: "id = ?", args: [id] });

/** The shop you mean, among the ones your card has seen. A name it has never seen is kept as you said it. */
function shopOf(want: unknown): { key: string; name: string; seen: number } {
  const ask = merchantKey(clean(want, 80));
  if (ask.length < 2) bad("Say which shop.");
  const shops = new Map<string, { key: string; name: string; seen: number }>();
  for (const r of all<{ merchant: string }>("SELECT merchant FROM transactions")) { const k = merchantKey(r.merchant), s = shops.get(k); if (s) s.seen += 1; else shops.set(k, { key: k, name: r.merchant, seen: 1 }); }
  const hits = shops.has(ask) ? [shops.get(ask)!] : [...shops.values()].filter((s) => s.key.includes(ask));
  if (hits.length > 1) bad(`More than one shop fits: ${hits.slice(0, 8).map((h) => h.name).join("; ")}. Ask which one.`, true);
  return hits[0] ?? { key: ask, name: clean(want, 80), seen: 0 };
}

const budget = {
  budget_rename: kind<{ id: number; name: string; to: string }>({
    group: "budget", use: "{id | name, newName}: rename a budget line",
    read: (i) => { const l = lineOf(i.id ?? i.name), to = clean(i.newName, 60); if (to.length < 2) bad("Say the new name."); return { id: l.id, name: l.name, to }; },
    preview: (p) => `Rename the budget line ${p.name} to ${p.to}.`,
    touches: (p) => [lineKey(p.id)],
    run: (p) => { still(get<Line>("SELECT * FROM budget_lines WHERE id = ?", p.id), p.name, "line"); run("UPDATE budget_lines SET name = ? WHERE id = ?", p.to, p.id); return `${p.name} is now called ${p.to}.`; },
  }),
  budget_remove: kind<{ id: number; name: string; amount: number }>({
    group: "budget", use: "{id | name}: remove a budget line",
    read: (i) => { const l = lineOf(i.id ?? i.name); return { id: l.id, name: l.name, amount: l.amount }; },
    preview: (p) => `Remove the budget line ${p.name} (${usd(p.amount)} a month).`,
    touches: (p) => [lineKey(p.id)],
    run: (p) => { still(get<Line>("SELECT * FROM budget_lines WHERE id = ?", p.id), p.name, "line"); removeLine(p.id); return `Removed ${p.name} from your budget.`; },
  }),
  goal_add: kind<{ name: string; target: number; saved: number; due: string | null }>({
    group: "budget", use: "{name, target, saved?, due?}: a savings goal",
    read: (i) => { const name = clean(i.name, 60); if (name.length < 2) bad("Give the goal a name."); return { name, target: amountOf(i.target, "target"), saved: has(i, "saved") ? amountOf(i.saved, "amount saved", true) : 0, due: has(i, "due") ? dayOrNone(i.due, "date") : null }; },
    preview: (p) => `Add the goal ${p.name}: ${usd(p.target)}${p.due ? ` by ${p.due}` : ""}${p.saved ? `, ${usd(p.saved)} saved so far` : ""}.`,
    touches: () => [{ table: "goals" }],
    run: (p) => { addGoal(p); const g = buildFinance().goals.at(-1); return `Added the goal ${p.name}, ${usd(p.target)}${p.due ? ` by ${p.due}` : ""}.${g ? ` ${g.message}` : ""}`; },
  }),
  goal_edit: kind<{ id: number; name: string; set: In }>({
    group: "budget", use: "{goal, name?, target?, saved?, due?}: change a goal. due null clears the date",
    read: (i) => {
      const g = goalOf(i);
      const set: In = { ...(has(i, "name") ? { name: clean(i.name, 60) || bad("Say the new name.") } : {}), ...(has(i, "target") ? { target: amountOf(i.target, "target") } : {}), ...(has(i, "saved") ? { saved: amountOf(i.saved, "amount saved", true) } : {}), ...(has(i, "due") ? { due: dayOrNone(i.due, "date") } : {}) };
      return { id: g.id, name: g.name, set: something(set, "the target, what is saved, the date or the name") };
    },
    preview: (p) => `Change the goal ${p.name}: ${goalSays(p.set)}.`,
    touches: () => [{ table: "goals" }],
    run: (p) => { still(get<Goal>("SELECT * FROM goals WHERE id = ?", p.id), p.name, "goal"); updateGoal(p.id, p.set); return `Changed the goal ${p.name}: ${goalSays(p.set)}.`; },
  }),
  goal_remove: kind<{ id: number; name: string }>({
    group: "budget", use: "{goal}: remove a goal",
    read: (i) => { const g = goalOf(i); return { id: g.id, name: g.name }; },
    preview: (p) => `Remove the goal ${p.name}.`,
    touches: (p) => [{ table: "goals", where: "id = ?", args: [p.id] }, { table: "goal_contributions", where: "goal_id = ?", args: [p.id] }],
    run: (p) => { still(get<Goal>("SELECT * FROM goals WHERE id = ?", p.id), p.name, "goal"); removeGoal(p.id); return `Removed the goal ${p.name}.`; },
  }),
  goal_set_aside: kind<{ id: number; name: string; amount: number | null; clear: boolean }>({
    group: "budget", use: "{goal, amount?, clear?: true}: note what was put toward a goal this month (no amount: the full plan). It records it, it does not move money",
    read: (i) => { const g = goalOf(i); return { id: g.id, name: g.name, amount: has(i, "amount") && i.amount !== null ? amountOf(i.amount, "amount", true) : null, clear: i.clear === true }; },
    preview: (p) => (p.clear ? `Clear what you set aside for ${p.name} this month.` : `Note ${p.amount === null ? "this month's full plan" : usd(p.amount)} set aside for ${p.name}.`),
    touches: (p) => [{ table: "goal_contributions", where: "goal_id = ?", args: [p.id] }],
    run: (p) => { if (p.clear) { undoSetAside(p.id); return `Cleared what you set aside for ${p.name} this month.`; } setAside(p.id, p.amount); return `Noted ${p.amount === null ? "the full plan" : usd(p.amount)} set aside for ${p.name} this month.`; },
  }),
  bill_add: kind<{ name: string; amount: number; cycle: string; nextCharge: string | null }>({
    group: "budget", use: "{name, amount, cycle: weekly | monthly | yearly, nextCharge?}: a bill or subscription Opus does not know about",
    read: (i) => {
      const name = clean(i.name, 60); if (name.length < 2) bad("Give the bill a name.");
      if (get("SELECT id FROM subscriptions WHERE lower(name) = lower(?) AND status != 'lapsed'", name)) bad(`${name} is already on your list. Use bill_edit to change it.`);
      return { name, amount: amountOf(i.amount), cycle: has(i, "cycle") ? cycleOf(i.cycle) : "monthly", nextCharge: has(i, "nextCharge") ? dayOrNone(i.nextCharge, "next charge") : null };
    },
    preview: (p) => `Add the bill ${p.name}, ${usd(p.amount)} ${EVERY[p.cycle]}${p.nextCharge ? `, next on ${niceDay(p.nextCharge)}` : ""}.`,
    touches: () => [{ table: "subscriptions" }],
    run: (p) => { addBill(p); return `Added ${p.name}, ${usd(p.amount)} ${EVERY[p.cycle]}${p.nextCharge ? `, next on ${niceDay(p.nextCharge)}` : ""}.`; },
  }),
  bill_edit: kind<{ id: string; name: string; set: In; account?: { id: string | null; label: string } }>({
    group: "budget", use: "{bill, name?, amount?, cycle?, nextCharge?, status?: active | lapsed, verdict?: keep | review, paidFrom?}: change a bill or subscription. lapsed means the user no longer has it. paidFrom is an account name",
    read: (i) => {
      const b = billOf(i);
      const set: In = {
        ...(has(i, "name") ? { name: clean(i.name, 60) || bad("Say the new name.") } : {}), ...(has(i, "amount") ? { amount: amountOf(i.amount) } : {}), ...(has(i, "cycle") ? { cycle: cycleOf(i.cycle) } : {}),
        ...(has(i, "nextCharge") ? { next_charge: dayOrNone(i.nextCharge, "next charge") } : {}),
        ...(has(i, "status") ? { status: i.status === "active" || i.status === "lapsed" ? i.status : bad("A bill is active or lapsed.") } : {}),
        ...(has(i, "verdict") ? { verdict: i.verdict === "keep" || i.verdict === "review" ? i.verdict : bad("Mark it keep or review.") } : {}),
      };
      const a = i.paidFrom === undefined ? undefined : i.paidFrom === null ? { id: null, label: "whichever account Opus sees it on" } : (({ id, label }) => ({ id, label }))(accountOf(i.paidFrom));
      if (!a) something(set, "the amount, how often, the next charge, the name, the account, or that it ended");
      return { id: b.id, name: b.name, set, ...(a ? { account: a } : {}) };
    },
    preview: (p) => `Change ${p.name}: ${billSays(p.set, p.account)}.`,
    touches: (p) => [{ table: "subscriptions", where: "id = ?", args: [p.id] }],
    run: (p) => {
      const b = still(get<Bill>("SELECT * FROM subscriptions WHERE id = ?", p.id), p.name, "bill"), s = { ...b, ...p.set } as Bill;
      // What you say about a price or an ending holds, even if an older receipt says otherwise. A bill you added stays yours to remove.
      const firm = ["amount", "cycle", "status"].some((k) => has(p.set, k));
      run(`UPDATE subscriptions SET name = ?, amount = ?, cycle = ?, monthly_equivalent = ?, next_charge = ?, status = ?, verdict = ?, source = CASE WHEN ? = 1 AND source != 'import' THEN 'user' ELSE source END, fixed = MAX(fixed, ?), updated_at = ? WHERE id = ?`,
        s.name, s.amount, s.cycle, s.amount === null ? null : perMonth(s.amount, s.cycle), s.next_charge, s.status, s.status === "lapsed" ? "lapsed" : s.verdict, has(p.set, "verdict") || firm ? 1 : 0, firm ? 1 : 0, nowIso(), p.id);
      if (p.account) setSubscriptionAccount(p.id, p.account.id);
      log("finance", `You changed ${p.name}: ${billSays(p.set, p.account)}`);
      return `Changed ${p.name}: ${billSays(p.set, p.account)}.${p.set.status === "lapsed" ? " Opus has stopped counting it. This does not cancel it with the company." : ""}`;
    },
  }),
  bill_remove: kind<{ id: string; name: string; mine: boolean }>({
    group: "budget", use: "{bill}: take a bill off the list. It does not cancel it with the company",
    read: (i) => { const b = billOf(i); return { id: b.id, name: b.name, mine: b.source === "import" }; },
    preview: (p) => `Take ${p.name} off your bills. This does not cancel it with the company.`,
    touches: (p) => [{ table: "subscriptions", where: "id = ?", args: [p.id] }, { table: "charges", where: "subscription_id = ?", args: [p.id] }],
    run: (p) => {
      still(get<Bill>("SELECT * FROM subscriptions WHERE id = ?", p.id), p.name, "bill");
      if (p.mine) removeBill(p.id); else run("UPDATE subscriptions SET status = 'lapsed', verdict = 'lapsed', source = 'user', fixed = 1, updated_at = ? WHERE id = ?", nowIso(), p.id);
      return `Took ${p.name} off your bills. If it is still running, cancel it with the company.`;
    },
  }),
  purchase_category: kind<{ key: string; name: string; seen: number; category: string; one: string | null; when: string }>({
    group: "budget", use: `{shop, category, onlyLatest?: true, date?}: file a shop's purchases, past and future, under a category (${CATEGORY_LIST.join(", ")}). onlyLatest or date changes a single purchase. Send the shop as the user said it, no need to look it up`,
    read: (i) => {
      const cat = CATEGORY_LIST.find((c) => c.toLowerCase() === clean(i.category, 40).toLowerCase()) ?? bad(`Pick one of: ${CATEGORY_LIST.join(", ")}.`);
      const s = shopOf(i.shop), single = i.onlyLatest === true || has(i, "date");
      const day = has(i, "date") ? dayOf(i.date, "day") : null;
      const t = single ? all<{ id: string; merchant: string; date: string }>("SELECT id, merchant, date FROM transactions ORDER BY date DESC").find((x) => merchantKey(x.merchant) === s.key && (!day || x.date === day)) ?? bad(`There is no purchase at ${s.name}${day ? ` on ${niceDay(day)}` : ""}.`) : null;
      return { ...s, category: cat, one: t?.id ?? null, when: t?.date ?? "" };
    },
    preview: (p) => (p.one ? `File your ${niceDay(p.when)} purchase at ${p.name} under ${p.category}.` : `File everything at ${p.name} under ${p.category}, from now on too.`),
    touches: (p) => (p.one ? [{ table: "transactions", where: "id = ?", args: [p.one] }] : [{ table: "transactions" }, { table: "merchant_rules", where: "merchant_key = ?", args: [p.key] }]),
    run: (p) => {
      const file = (id: string) => run("UPDATE transactions SET category = ?, category_source = 'you', updated_at = ? WHERE id = ?", p.category, nowIso(), id);
      if (p.one) file(p.one);
      else {
        for (const t of all<{ id: string; merchant: string }>("SELECT id, merchant FROM transactions")) if (merchantKey(t.merchant) === p.key) file(t.id);
        run("INSERT INTO merchant_rules (merchant_key, category, source, created_at) VALUES (?, ?, 'you', ?) ON CONFLICT(merchant_key) DO UPDATE SET category = excluded.category, source = 'you'", p.key, p.category, nowIso());
      }
      log("bank", `You filed ${p.name} under ${p.category}${p.one ? " (one purchase)" : ""}`);
      return p.one ? `Your ${niceDay(p.when)} purchase at ${p.name} is under ${p.category}.` : p.seen ? `${p.seen} purchase${p.seen === 1 ? "" : "s"} at ${p.name} moved to ${p.category}, and new ones will go there too.` : `Nothing from ${p.name} yet. Purchases there will go under ${p.category}.`;
    },
  }),
  account_tracking: kind<{ id: string; label: string; tracked: boolean }>({
    group: "budget", use: "{account, tracked: true | false}: count a card or account's spending, or stop",
    read: (i) => { const a = accountOf(i.account ?? i.id); return { id: a.id, label: a.label, tracked: yes(i.tracked, "tracked") }; },
    preview: (p) => `${p.tracked ? "Start" : "Stop"} counting ${p.label}.`,
    touches: (p) => [{ table: "bank_accounts", where: "id = ?", args: [p.id] }],
    run: (p) => {
      run("UPDATE bank_accounts SET tracked = ? WHERE id = ?", p.tracked ? 1 : 0, p.id);
      if (p.tracked) run("UPDATE bank_items SET cursor = NULL WHERE id = (SELECT item_id FROM bank_accounts WHERE id = ?)", p.id); // read again, so the gap fills in
      log("bank", `You ${p.tracked ? "started" : "stopped"} tracking ${p.label}`);
      return p.tracked ? `Opus counts ${p.label} again. Anything it missed comes in at the next bank check.` : `Opus no longer counts ${p.label}.`;
    },
  }),
  outlook_settings: kind<{ min?: number | null; card?: { accountId: string; dueDay: number | null; payFrom: string | null; amount: number | null }; says: string }>({
    group: "budget", use: "{minBalance?, card?, dueDay?, payFrom?, payment?}: the least the user wants left in chequing; and for one credit card its due day, the account that pays it, and the usual payment",
    read: (i) => {
      const says: string[] = [], out: { min?: number | null; card?: { accountId: string; dueDay: number | null; payFrom: string | null; amount: number | null } } = {};
      if (has(i, "minBalance")) { out.min = i.minBalance === null ? null : amountOf(i.minBalance, "minimum", true); says.push(out.min === null ? "no minimum balance" : `keep at least ${usd(out.min)} in chequing`); }
      if (has(i, "card")) {
        const c = accountOf(i.card); if (c.kind !== "credit") bad(`${c.label} is not a credit card.`);
        const cur = getOutlookSettings().cards[c.id] ?? { dueDay: null, payFrom: null, amount: null }, next = { accountId: c.id, ...cur };
        if (has(i, "dueDay")) { next.dueDay = i.dueDay === null ? null : Number(i.dueDay); says.push(`${c.label} is due on day ${next.dueDay ?? "unknown"}`); }
        if (has(i, "payFrom")) { const a = i.payFrom === null ? null : accountOf(i.payFrom); next.payFrom = a?.id ?? null; says.push(`${c.label} is paid from ${a?.label ?? "no set account"}`); }
        if (has(i, "payment")) { next.amount = i.payment === null ? null : amountOf(i.payment, "payment", true); says.push(`the usual ${c.label} payment is ${next.amount === null ? "not set" : usd(next.amount)}`); }
        out.card = next;
      }
      if (!says.length) bad("Say the minimum balance, or a card and its due day, paying account or usual payment.");
      return { ...out, says: list(says) };
    },
    preview: (p) => `Set your outlook: ${p.says}.`,
    touches: () => [kv("outlook-settings")],
    run: (p) => { setOutlookSettings({ ...(p.min !== undefined ? { minBalance: p.min } : {}), ...(p.card ? { card: p.card } : {}) }); return `Set: ${p.says}.`; },
  }),
};
const goalSays = (s: In) => list([...(has(s, "name") ? [`called ${s.name}`] : []), ...(has(s, "target") ? [`target ${usd(s.target as number)}`] : []), ...(has(s, "saved") ? [`${usd(s.saved as number)} saved`] : []), ...(has(s, "due") ? [s.due ? `due ${s.due}` : "no date"] : [])]);
const billSays = (s: In, a?: { label: string }) => list([...(has(s, "name") ? [`called ${s.name}`] : []), ...(has(s, "amount") ? [usd(s.amount as number)] : []), ...(has(s, "cycle") ? [s.cycle as string] : []), ...(has(s, "next_charge") ? [s.next_charge ? `next charge ${niceDay(s.next_charge as string)}` : "no next charge"] : []),
  ...(has(s, "status") ? [s.status === "lapsed" ? "no longer active" : "active"] : []), ...(has(s, "verdict") ? [`marked ${s.verdict}`] : []), ...(a ? [`paid from ${a.label}`] : [])]);

// ---- reminders, rules, notes, the list on Today ------------------------------------------------------------------------

interface Reminder { id: number; text: string; due_at: string }
const waiting = () => all<Reminder>("SELECT id, text, due_at FROM reminders WHERE status = 'waiting' ORDER BY due_at");
const reminderOf = (i: In) => pick(waiting(), i.id ?? i.reminder, { what: "reminder", id: (r) => r.id, label: (r) => r.text, missing: waiting().length ? undefined : "There are no reminders waiting." });
const ruleOf = (i: In): RuleRow => pick(all<RuleRow>("SELECT * FROM automations ORDER BY id"), i.id ?? i.rule, { what: "rule", id: (r) => r.id, label: (r) => r.name, also: (r) => describeRule({ trigger: JSON.parse(r.trigger), action: JSON.parse(r.action) }) });
const noteOf = (i: In): NoteRow => pick(all<NoteRow>("SELECT * FROM notes ORDER BY id DESC"), i.id ?? i.note, { what: "note", id: (n) => n.id, label: (n) => n.text });
const later = (v: unknown): string => {
  const t = typeof v === "string" && /[T ]\d{2}:\d{2}.*(Z|[+-]\d{2}:?\d{2})$/.test(v) ? Date.parse(v) : NaN;
  if (Number.isNaN(t)) bad("Give the time as a date and time with a time zone, like 2026-03-04T09:00:00-05:00.");
  if (t < Date.now() - 5 * 60_000) bad("That time is in the past.");
  if (t > Date.now() + 2 * 365 * 86_400_000) bad("That is more than two years away.");
  return new Date(t).toISOString();
};

const reminders = {
  reminder_edit: kind<{ id: number; was: string; text?: string; at?: string }>({
    group: "reminders", use: "{reminder, text?, at?}: move or reword a reminder",
    read: (i) => { const r = reminderOf(i); if (!has(i, "text") && !has(i, "at")) bad("Say the new time or the new words."); return { id: r.id, was: r.text, ...(has(i, "text") ? { text: clean(i.text, 200) || bad("Say the new words.") } : {}), ...(has(i, "at") ? { at: later(i.at) } : {}) }; },
    preview: (p) => `Change the reminder "${p.was}"${p.text ? ` to "${p.text}"` : ""}${p.at ? `${p.text ? "," : ""} to ${fmtWhen(p.at)}` : ""}.`,
    touches: (p) => [{ table: "reminders", where: "id = ?", args: [p.id] }],
    run: (p) => {
      const r = get<Reminder & { status: string }>("SELECT * FROM reminders WHERE id = ?", p.id);
      if (!r || r.status !== "waiting" || r.text !== p.was) return bad("That reminder changed since, so nothing was done.");
      run("UPDATE reminders SET text = ?, due_at = ? WHERE id = ?", p.text ?? r.text, p.at ?? r.due_at, p.id);
      return `Opus will remind you "${p.text ?? r.text}" on ${fmtWhen(p.at ?? r.due_at)}.`;
    },
  }),
  reminder_cancel: kind<{ ids: number[]; texts: string[] }>({
    group: "reminders", use: "{reminder | all: true}: cancel a reminder",
    read: (i) => { const r = i.all === true ? waiting() : [reminderOf(i)]; if (!r.length) bad("There are no reminders waiting."); return { ids: r.map((x) => x.id), texts: r.map((x) => `"${x.text}"`) }; },
    preview: (p) => `Cancel the reminder${p.ids.length === 1 ? "" : "s"} ${list(p.texts)}.`,
    touches: () => [{ table: "reminders" }],
    run: (p) => { for (const id of p.ids) run("UPDATE reminders SET status = 'cancelled' WHERE id = ? AND status = 'waiting'", id); return `Cancelled ${list(p.texts)}.`; },
  }),
  rule_edit: kind<{ id: number; name: string; set: In }>({
    group: "reminders", use: "{rule, enabled?, name?, trigger?, action?}: switch a rule on or off, or change it (trigger and action as in automation)",
    read: (i) => { const r = ruleOf(i), set = something(only(i, ["enabled", "name", "trigger", "action"]), "on or off, when it runs, or what it says"); if (has(set, "enabled")) yes(set.enabled, "enabled"); return { id: r.id, name: r.name, set }; },
    preview: (p) => {
      const r = get<RuleRow>("SELECT * FROM automations WHERE id = ?", p.id)!, bits: string[] = [];
      if (has(p.set, "enabled")) bits.push(p.set.enabled ? "switch it on" : "switch it off");
      if (has(p.set, "trigger") || has(p.set, "action")) bits.push(describeRule(checkRule({ name: r.name, trigger: p.set.trigger ?? JSON.parse(r.trigger), action: p.set.action ?? JSON.parse(r.action) }, p.id)).replace(/\.$/, ""));
      if (has(p.set, "name")) bits.push(`call it ${clean(p.set.name, 60)}`);
      return `Change the rule ${p.name}: ${bits.join("; ")}.`;
    },
    touches: (p) => [{ table: "automations", where: "id = ?", args: [p.id] }],
    run: (p) => {
      updateRule(p.id, p.set); const r = get<RuleRow>("SELECT * FROM automations WHERE id = ?", p.id)!;
      return `The rule ${r.name} is ${r.enabled ? "on" : "off"}: ${describeRule({ trigger: JSON.parse(r.trigger), action: JSON.parse(r.action) })}`;
    },
  }),
  rule_remove: kind<{ id: number; name: string }>({
    group: "reminders", use: "{rule}: remove a rule",
    read: (i) => { const r = ruleOf(i); return { id: r.id, name: r.name }; },
    preview: (p) => `Remove the rule ${p.name}.`,
    touches: (p) => [{ table: "automations", where: "id = ?", args: [p.id] }],
    run: (p) => { if (!removeRule(p.id)) bad("That rule is already gone."); return `Removed the rule ${p.name}.`; },
  }),
  note_edit: kind<{ id: number; was: string; set: In }>({
    group: "reminders", use: "{note, text?, kind?: fact | preference | rule, until?}: change something Opus remembers",
    read: (i) => { const n = noteOf(i); return { id: n.id, was: n.text, set: something(only(i, ["text", "kind", "until"]), "the words, the kind or the last day") }; },
    preview: (p) => `Change the note "${p.was}"${has(p.set, "text") ? ` to "${clean(p.set.text, 200)}"` : ""}${has(p.set, "kind") ? ` to a ${p.set.kind}` : ""}${has(p.set, "until") ? (p.set.until ? `, used until ${p.set.until}` : ", with no end date") : ""}.`,
    touches: (p) => [{ table: "notes", where: "id = ?", args: [p.id] }],
    run: (p) => `The note now says "${updateNote(p.id, p.set, "you").text}".`,
  }),
  note_remove: kind<{ id: number; text: string }>({
    group: "reminders", use: "{note}: forget something Opus remembers (number or words)",
    read: (i) => { const n = noteOf(i); return { id: n.id, text: n.text }; },
    preview: (p) => `Forget the note "${p.text}".`,
    touches: (p) => [{ table: "notes", where: "id = ?", args: [p.id] }],
    run: (p) => { removeNote(p.id); return `Forgot "${p.text}".`; },
  }),
  memory_use: kind<{ off: string[] }>({
    group: "reminders", use: "{off: [fact, preference, rule]}: kinds of notes to stop using. [] uses them all again",
    read: (i) => { if (!Array.isArray(i.off) || i.off.some((k) => !(NOTE_KINDS as readonly unknown[]).includes(k))) bad("List any of fact, preference and rule, or an empty list."); return { off: i.off as string[] }; },
    preview: (p) => (p.off.length ? `Stop using these notes: ${list(p.off)}s.` : "Use all your notes."),
    touches: () => [kv("notes_paused")],
    run: (p) => { setPausedKinds(p.off); return pausedKinds().length ? `Opus will not use your ${list(p.off)} notes.` : "Opus uses all your notes."; },
  }),
  attention_dismiss: kind<{ id: string; title: string; threads: string[] }>({
    group: "reminders", use: "{item}: put away something on Today's needs-you list, by its words",
    read: (i) => { const x = pick(buildOverview().attention.filter((a) => a.dismissable), i.item ?? i.id, { what: "item on your list", id: (a) => a.id, label: (a) => a.title, outside: true }); return { id: x.id, title: x.title, threads: x.id.startsWith("mail:reply:") ? x.id.slice(11).split(",") : [] }; },
    preview: (p) => `Put away "${p.title}".`,
    touches: (p) => [{ table: "alerts", where: "id = ?", args: [p.id] }, { table: "notifications", where: "key = ?", args: [`insight:${p.id}`] }, ...(p.threads.length ? [{ table: "threads" as const, where: `id IN (${p.threads.map(() => "?").join(", ")})`, args: p.threads }] : [])],
    run: (p) => { const x = buildOverview().attention.find((a) => a.id === p.id) ?? bad("That is no longer on the list."); dismissInsight(x); return `Put away "${p.title}".`; },
  }),
};

// ---- clients, contracts, drafts, senders ---------------------------------------------------------------------------------

interface Client { id: number; name: string; email: string; phone: string; service: string; event_date: string | null; venue: string; guests: number | null; outcome: string | null; phase: string | null; deliver_by: string | null }
const clientOf = (want: unknown): Client => pick(all<Client>("SELECT * FROM inquiries ORDER BY id DESC"), want, { what: "client", id: (c) => c.id, label: (c) => c.name || c.email, also: (c) => c.email, outside: true });
const clientKey = (id: number): Scope[] => [{ table: "inquiries", where: "id = ?", args: [id] }, { table: "contracts", where: "inquiry_id = ?", args: [id] }];
const who = (c: Client) => c.name || c.email;
const packageOf = (want: unknown) => pick(getSettings().packages, want, { what: "package", id: (p) => p.id, label: (p) => p.name });
const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
const email = (v: unknown) => { const e = clean(v, 200); return e === "" || EMAIL.test(e) ? e : bad("That is not an email address."); };
/** The plain facts about a client, checked. */
const facts = (i: In): In => ({
  ...(has(i, "name") ? { name: clean(i.name, 120) || bad("Say the client's name.") } : {}), ...(has(i, "email") ? { email: email(i.email) } : {}), ...(has(i, "phone") ? { phone: clean(i.phone, 40) } : {}),
  ...(has(i, "eventDate") ? { event_date: dayOrNone(i.eventDate, "event date") } : {}), ...(has(i, "venue") ? { venue: clean(i.venue, 200) } : {}),
  ...(has(i, "guests") ? { guests: i.guests === null ? null : Number.isInteger(Number(i.guests)) && Number(i.guests) >= 0 && Number(i.guests) < 100_000 ? Number(i.guests) : bad("Give the guests as a whole number.") } : {}),
  ...(has(i, "service") ? { service: i.service === null || i.service === "" ? "" : packageOf(i.service).id } : {}),
});
const FACT: Record<string, string> = { name: "name", email: "email", phone: "phone", event_date: "event date", venue: "venue", guests: "guests", service: "package", outcome: "stage", phase: "step", deliver_by: "promised for" };
const STAGE: Record<string, string | null> = { booked: "booked", declined: "declined", open: null };
const factsSay = (s: In) => list(Object.entries(s).map(([k, v]) => `${FACT[k]} ${v === null || v === "" ? (k === "outcome" ? "open" : "cleared") : v}`));
/** The name a contract uses for each fact. A contract you have not sent yet follows the client. */
const IN_CONTRACT: Record<string, string> = { name: "client_name", email: "client_email", phone: "client_phone", event_date: "event_date", venue: "venue" };

const draftOf = (i: In): DraftRow => pick(waitingDrafts().filter((d) => d.status === "waiting"), i.id ?? i.draft, { what: "draft", id: (d) => d.id, label: (d) => `${d.subject || "No subject"} (to ${recipientOf(d) || "nobody yet"})`, also: (d) => d.sender, outside: true, missing: waitingDrafts().length ? undefined : "There are no drafts waiting." });
const senderOf = (want: unknown): string => {
  const a = clean(want, 200).toLowerCase();
  if (EMAIL.test(a)) return a;
  const seen = [...new Set([...all<{ s: string }>("SELECT DISTINCT sender AS s FROM threads").map((r) => r.s), ...all<{ s: string }>("SELECT addr AS s FROM senders").map((r) => r.s)])].map((s) => ({ s, addr: addrOf(s) })).filter((x) => x.addr);
  const byAddr = [...new Map(seen.reverse().map((x) => [x.addr, x])).values()];
  return pick(byAddr, want, { what: "sender", id: (x) => x.addr, label: (x) => x.s, outside: true, missing: "Opus has not seen mail from them. Give their email address." }).addr;
};

// ---- invoices

const invoiceOf = (i: In): Invoice => {
  const all = listInvoices(), want = i.invoice ?? i.client ?? i.id, asked = clean(want, 80).toLowerCase();
  if (!all.length) return bad("There are no invoices yet. Use invoice_add.");
  const byNumber = all.filter((v) => v.number.toLowerCase() === asked);
  return byNumber[0] ?? pick(all, want, { what: "invoice", id: (v) => v.id, label: (v) => `${v.number} ${v.clientName}`, also: (v) => `${v.clientEmail} ${v.kind} ${v.event}`, outside: true });
};
const linesOf = (v: unknown): InvoiceLine[] => {
  if (!Array.isArray(v) || !v.length) return bad("Send items as a list of {label, detail?, qty?, rate}.");
  return (v as In[]).slice(0, 40).map((x) => ({ label: clean(x?.label, 160) || bad("Each line needs a label."), detail: clean(x?.detail, 300), qty: x?.qty === undefined ? 1 : amountOf(x.qty, "quantity"), rate: amountOf(x?.rate ?? x?.amount, "price", true) }));
};
const INVOICE_NO = /^[A-Za-z0-9][A-Za-z0-9-]{0,23}$/;
const invoiceNo = (v: unknown) => { const n = clean(v, 40).toUpperCase(); return INVOICE_NO.test(n) ? n : bad("An invoice number is letters, digits and dashes, like JM-2026-004."); };
const block = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/\r/g, "").replace(/[\u0000-\u0009\u000b-\u001f\u007f]/g, " ").replace(/\n{3,}/g, "\n\n").trim().slice(0, max) : bad("Send that as text."));
/** The parts of an invoice you can set in words, checked. */
function invoiceFacts(i: In): InvoiceEdit {
  const s: InvoiceEdit = {};
  if (has(i, "number")) s.number = invoiceNo(i.number);
  if (has(i, "email")) s.clientEmail = email(i.email);
  if (has(i, "address")) s.clientAddress = block(i.address, 240);
  if (has(i, "event")) s.event = clean(i.event, 60);
  if (has(i, "eventDate")) s.eventDate = dayOrNone(i.eventDate, "event date");
  if (has(i, "venue")) s.venue = clean(i.venue, 120);
  if (has(i, "discount")) s.discount = amountOf(i.discount, "discount", true);
  if (has(i, "taxRate")) { s.taxRate = amountOf(i.taxRate, "tax rate", true); if (s.taxRate > 30) bad("The tax rate can't be over 30."); }
  if (has(i, "credit")) s.credit = amountOf(i.credit, "amount already received", true);
  if (has(i, "issueDate")) s.issueDate = dayOf(i.issueDate, "issue date");
  if (has(i, "dueDate")) s.dueDate = dayOf(i.dueDate, "due date");
  if (has(i, "notes")) s.notes = block(i.notes, 600);
  return s;
}
const lineSays = (l: InvoiceLine) => `${l.label} ${l.qty === 1 ? "" : `${l.qty} x `}${usd(l.rate)}`;
const KIND_SAYS: Record<InvoiceKind, string> = { retainer: "retainer", balance: "final balance", full: "full amount", custom: "" };
const FIELD: Partial<Record<keyof InvoiceEdit, string>> = { number: "number", clientName: "client", clientEmail: "email", clientAddress: "address", event: "for", venue: "venue", notes: "notes", coverSubject: "email subject", coverBody: "email wording" };
const invoiceSays = (s: InvoiceEdit) => list((Object.keys(s) as (keyof InvoiceEdit)[]).map((k) => (k === "items" ? `lines ${s.items!.map(lineSays).join(", ")}` : k === "discount" || k === "credit" || k === "paid" ? `${{ discount: "discount", credit: "already received", paid: "paid so far" }[k]} ${usd(s[k]!)}` : k === "taxRate" ? `tax ${s.taxRate}%`
  : k === "issueDate" || k === "dueDate" || k === "eventDate" ? `${{ issueDate: "issued", dueDate: "due", eventDate: "event date" }[k]} ${s[k] ? niceDay(s[k]!) : "cleared"}` : k === "coverBody" || k === "notes" ? `new ${FIELD[k]}` : `${FIELD[k]} ${clean(s[k], 80) || "cleared"}`)));
const invoiceNeeds = (v: Invoice) => { const p = invoiceProblems(v); return p.length ? ` Before you can send it: ${p.join(" ")}` : ""; };
const invoiceRow = (id: number): Scope[] => [{ table: "invoices", where: "id = ?", args: [id] }];
const plainError = <T>(fn: () => T): T => { try { return fn(); } catch (e) { return bad(e instanceof Error ? e.message : "That did not work."); } };

const invoices = {
  invoice_add: kind<{ invoice: NewInvoice }>({
    group: "clients",
    use: `{client, for?: retainer | balance | full, items?: [{label, detail?, qty?, rate}], package?, email?, address?, event?, eventDate?, venue?, discount?, taxRate?, credit?, issueDate?, dueDate?, notes?, number?}: make a branded PDF invoice. client is someone on the list or any new name. for takes the lines and prices from their contract: retainer (the deposit), balance (everything less the retainer) or full. Otherwise send items with the prices the user gave, or package for the price list. rate is for one, before tax. Leave out what you were not told: tax, dates and the number have defaults. Never make up a price`,
    read: (i) => {
      const today = dayOf("today", "day"), s = getSettings(), set = invoiceFacts(i), want = clean(i.client, 120);
      if (!want && typeof i.client !== "number") bad("Say who the invoice is for.");
      const rows = all<Client>("SELECT * FROM inquiries ORDER BY id DESC");
      // Someone on the list by name, or a new name. Two people who fit is a question, not a guess.
      let c: Client | null = null;
      try { c = pick(rows, i.client, { what: "client", id: (x) => x.id, label: (x) => x.name || x.email, also: (x) => x.email, outside: true }); } catch (e) { if (!(e instanceof Error) || /^More than one/.test(e.message) || typeof i.client === "number") throw e; }
      const contract = c ? get<{ id: number }>("SELECT id FROM contracts WHERE inquiry_id = ?", c.id) : undefined;
      const asked = has(i, "for") ? ((INVOICE_KINDS as unknown[]).includes(i.for) ? (i.for as InvoiceKind) : bad("An invoice is for the retainer, the balance or the full amount.")) : undefined;
      const priced = has(i, "items") ? linesOf(i.items) : has(i, "package") ? [((p) => ({ label: p.name, detail: p.description, qty: 1, rate: p.price }))(packageOf(i.package))] : null;
      let n: NewInvoice;
      if (!priced && contract && asked !== "custom") {
        n = fromContract(contract.id, asked ?? "full", today, s);
        const twin = listInvoices().find((v) => v.inquiryId === c!.id && v.kind === n.kind);
        if (twin) bad(`${twin.clientName} already has an invoice for the ${KIND_SAYS[n.kind]}: ${twin.number}. Change that one with invoice_edit.`, true);
        if (!n.items.length || invoiceTotals({ ...n, paid: 0 }).total <= 0) bad("Their contract has no prices on it yet.");
      } else {
        if (!priced) return bad(`${c ? `${who(c)} has no contract to take the price from` : `${want} is not on your client list`}. Ask what to charge, then send items${s.packages.length ? `, or a package: ${s.packages.map((p) => p.name).join(", ")}` : ""}.`, !!c);
        n = { kind: asked ?? "custom", inquiryId: c?.id ?? null, clientName: c ? who(c) : want, clientEmail: c?.email ?? "", clientAddress: "", event: "", eventDate: c?.event_date ?? null, venue: c?.venue ?? "", items: priced, discount: 0, taxRate: s.taxRate, taxFixed: null, credit: 0, issueDate: today, dueDate: "", notes: "" };
      }
      n = { ...n, ...set } as NewInvoice;
      if (priced) n.items = priced;
      if (has(i, "discount") || has(i, "taxRate")) n.taxFixed = null;
      if (!n.dueDate || (set.issueDate && !set.dueDate)) n.dueDate = addDays(n.issueDate, n.kind === "retainer" ? Math.min(7, s.dueDays) : s.dueDays);
      if (n.dueDate < n.issueDate) bad("The due date is before the issue date.");
      if (invoiceTotals({ ...n, paid: 0 }).total <= 0) bad("The invoice adds up to nothing. Give at least one price.");
      return { invoice: n };
    },
    // A new page you look at, that goes nowhere by itself and changes nothing you had: no need to wait for a tap first.
    calm: () => true,
    preview: ({ invoice: n }) => { const t = invoiceTotals({ ...n, paid: 0 }); return `Make an invoice for ${n.clientName}${KIND_SAYS[n.kind] ? ` (${KIND_SAYS[n.kind]})` : ""}: ${n.items.map(lineSays).join(", ")}. ${usd(t.due)} due ${niceDay(n.dueDate)}. It is not sent.`; },
    touches: () => [{ table: "invoices" }],
    run: ({ invoice: n }) => {
      const v = plainError(() => addInvoice(n)), t = invoiceTotals(v);
      log("invoices", `You made invoice ${v.number}`);
      return `Invoice ${v.number} is ready for ${v.clientName}: ${usd(t.due)} due ${niceDay(v.dueDate)}${t.tax > 0 ? `, with ${usd(t.tax)} ${getSettings().taxLabel}` : ""}${v.credit > 0 ? `, after ${usd(v.credit)} already received` : ""}. It is not sent.${invoiceNeeds(v)}`;
    },
  }),
  invoice_edit: kind<{ id: number; number: string; set: InvoiceEdit }>({
    group: "clients", use: "{invoice: its number or the client, items? (replaces every line), addItems?, client?, email?, address?, event?, eventDate?, venue?, discount?, taxRate?, credit?, paid?, issueDate?, dueDate?, notes?, number?, coverSubject?, coverBody?}: change an invoice, or the email that carries it",
    read: (i) => {
      const v = invoiceOf({ invoice: i.invoice ?? i.id ?? i.client }), set = invoiceFacts(i);
      if (has(i, "client") && (has(i, "invoice") || has(i, "id"))) set.clientName = clean(i.client, 120) || bad("Say the client's name.");
      if (has(i, "items")) set.items = linesOf(i.items);
      if (has(i, "addItems")) set.items = [...(set.items ?? v.items), ...linesOf(i.addItems)];
      if (has(i, "paid")) { set.paid = amountOf(i.paid, "amount paid", true); set.paidAt = set.paid > 0 ? v.paidAt ?? dayOf("today", "day") : null; }
      if (has(i, "coverSubject")) set.coverSubject = clean(i.coverSubject, 150);
      if (has(i, "coverBody")) set.coverBody = block(i.coverBody, 4000);
      something(set as In, "the lines, a price, the due date, the client's details, tax, discount or notes");
      const next = { ...v, ...set };
      if (next.dueDate < next.issueDate) bad("The due date is before the issue date.");
      return { id: v.id, number: v.number, set };
    },
    preview: (p) => `Change invoice ${p.number}: ${invoiceSays(p.set)}.`,
    touches: (p) => invoiceRow(p.id),
    run: (p) => {
      const was = listInvoices().find((x) => x.id === p.id) ?? bad("That invoice is gone.");
      const v = plainError(() => editInvoice(p.id, p.set));
      log("invoices", `You changed invoice ${v.number}`);
      return `Changed invoice ${v.number}: ${invoiceSays(p.set)}. ${usd(invoiceTotals(v).due)} is due.${was.status === "sent" && v.status === "draft" ? " They have the old version, so send it again." : ""}${v.status === "draft" ? invoiceNeeds(v) : ""}`;
    },
  }),
  invoice_paid: kind<{ id: number; number: string; name: string; amount: number; date: string }>({
    group: "clients", use: "{invoice: its number or the client, amount?, date?}: record that a client paid. Leave amount out when they paid all of it",
    read: (i) => {
      // "Dana paid" means the one that still has money owing.
      const owing = listInvoices().filter((v) => invoiceTotals(v).due > 0), want = clean(i.invoice ?? i.client, 80).toLowerCase(), mine = owing.filter((v) => v.clientName.toLowerCase() === want || v.clientName.toLowerCase().split(" ")[0] === want);
      const v = mine.length === 1 ? mine[0]! : invoiceOf(i), due = invoiceTotals(v).due;
      if (due <= 0) bad(`${v.number} is already paid in full.`);
      const amount = has(i, "amount") ? amountOf(i.amount) : due;
      if (amount > due) bad(`Only ${usd(due)} is due on ${v.number}. Ask the user about the difference.`);
      return { id: v.id, number: v.number, name: v.clientName, amount, date: has(i, "date") ? dayOf(i.date, "day") : dayOf("today", "day") };
    },
    preview: (p) => `Record ${usd(p.amount)} from ${p.name} on ${niceDay(p.date)}, for invoice ${p.number}.`,
    touches: (p) => invoiceRow(p.id),
    run: (p) => {
      const v = listInvoices().find((x) => x.id === p.id) ?? bad("That invoice is gone.");
      if (invoiceTotals(v).due < p.amount) bad("Less than that is due on it now, so nothing was recorded.");
      const due = invoiceTotals(editInvoice(p.id, { paid: round2(v.paid + p.amount), paidAt: p.date })).due;
      log("invoices", `You recorded a payment on invoice ${p.number}`);
      return `Recorded ${usd(p.amount)} from ${p.name} for ${p.number}. ${due > 0 ? `${usd(due)} is still due.` : "It is paid in full."}`;
    },
  }),
  invoice_remove: kind<{ id: number; number: string; name: string; sent: boolean }>({
    group: "clients", use: "{invoice: its number or the client}: remove an invoice from Opus",
    read: (i) => { const v = invoiceOf(i); return { id: v.id, number: v.number, name: v.clientName, sent: !!v.sentAt }; },
    preview: (p) => `Remove invoice ${p.number} for ${p.name}.${p.sent ? " The client still has the copy you sent." : ""}`,
    touches: (p) => invoiceRow(p.id),
    run: (p) => { if (!removeInvoice(p.id)) bad("That invoice is already gone."); log("invoices", `You removed invoice ${p.number}`); return `Removed invoice ${p.number} for ${p.name}.${p.sent ? " The client still has the copy you sent." : ""}`; },
  }),
};

const clients = {
  client_add: kind<{ set: In }>({
    group: "clients", use: "{name, email?, phone?, service?, eventDate?, venue?, guests?, message?}: add a client by hand",
    read: (i) => { const set = facts(i); if (!set.name) bad("Say the client's name."); return { set: { ...set, message: clean(i.message, 1000) } }; },
    preview: (p) => `Add the client ${p.set.name}.`,
    touches: () => [{ table: "inquiries" }],
    run: (p) => {
      const s = p.set as Partial<Client> & { message: string };
      run("INSERT INTO inquiries (thread_id, source, name, email, phone, service, event_date, venue, guests, message, summary, created_at) VALUES (NULL, 'you', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)",
        s.name!, s.email ?? "", s.phone ?? "", s.service ?? "", s.event_date ?? null, s.venue ?? "", s.guests ?? null, s.message, s.message.slice(0, 200), nowIso());
      log("clients", `You added the client ${s.name}`);
      return `Added ${s.name} to your clients.`;
    },
  }),
  client_edit: kind<{ id: number; name: string; set: In; stage?: string; phase?: string; deliverBy?: string | null }>({
    group: "clients", use: `{client, name?, email?, phone?, eventDate?, venue?, guests?, service?, stage?: booked | declined | open, phase?: ${PHASES.join(" | ")}, deliverBy?}: change a client, where the job has got to, or when it was promised`,
    read: (i) => {
      const c = clientOf(i.client ?? i.id), set = facts(i);
      if (has(i, "stage") && !Object.hasOwn(STAGE, String(i.stage))) bad("A client is booked, declined or open.");
      if (has(i, "phase") && !(PHASES as readonly unknown[]).includes(i.phase)) bad(`Pick a step: ${PHASES.join(", ")}.`);
      if (!Object.keys(set).length && !has(i, "stage") && !has(i, "phase") && !has(i, "deliverBy")) bad("Say what to change about the client.");
      return { id: c.id, name: who(c), set, ...(has(i, "stage") ? { stage: i.stage as string } : {}), ...(has(i, "phase") ? { phase: i.phase as string } : {}), ...(has(i, "deliverBy") ? { deliverBy: dayOrNone(i.deliverBy, "delivery date") } : {}) };
    },
    preview: (p) => `Change ${p.name}: ${clientSays(p)}.`,
    touches: (p) => clientKey(p.id),
    run: (p) => {
      const c = get<Client>("SELECT * FROM inquiries WHERE id = ?", p.id);
      if (!c || who(c) !== p.name) return bad("That client changed since this was suggested, so nothing was changed.");
      for (const [k, v] of Object.entries(p.set)) {
        run(`UPDATE inquiries SET ${Object.hasOwn(FACT, k) ? k : bad("That can't be changed.")} = ? WHERE id = ?`, v as string | number | null, p.id);
        if (IN_CONTRACT[k]) run(`UPDATE contracts SET ${IN_CONTRACT[k]} = ?, updated_at = ? WHERE inquiry_id = ? AND status = 'draft'`, v as string | null, nowIso(), p.id);
      }
      // Moving a job along only makes sense once it is booked, so saying "they are in editing" books it.
      const stage = p.stage !== undefined ? STAGE[p.stage] : p.phase !== undefined ? "booked" : undefined;
      if (stage !== undefined) run("UPDATE inquiries SET outcome = ? WHERE id = ?", stage, p.id);
      if (p.phase !== undefined || p.deliverBy !== undefined) { const no = setProgress(p.id, { ...(p.phase !== undefined ? { phase: p.phase } : {}), ...(p.deliverBy !== undefined ? { deliverBy: p.deliverBy } : {}) }); if (no) bad(no); }
      log("clients", `You changed ${p.name}: ${clientSays(p)}`);
      return `Changed ${p.name}: ${clientSays(p)}.`;
    },
  }),
  client_remove: kind<{ id: number; name: string; thread: string | null }>({
    group: "clients", use: "{client}: remove a client, their contract draft and waiting reply from Opus. Gmail is not touched",
    read: (i) => { const c = clientOf(i.client ?? i.id); return { id: c.id, name: who(c), thread: get<{ t: string | null }>("SELECT thread_id AS t FROM inquiries WHERE id = ?", c.id)!.t }; },
    preview: (p) => `Remove the client ${p.name}, with their contract and any waiting reply. Gmail is not touched.`,
    touches: (p) => [...clientKey(p.id), ...(p.thread ? [{ table: "drafts" as const, where: "thread_id = ?", args: [p.thread] }] : [])],
    run: (p) => { if (!deleteClient(p.id)) bad("That client is already gone."); return `Removed ${p.name}. Their email is still in Gmail.`; },
  }),
  contract_start: kind<{ id: number; name: string; package: string; label: string }>({
    group: "clients", use: "{client, package}: start a contract draft from the price list. It is not sent",
    read: (i) => { const c = clientOf(i.client ?? i.id), p = packageOf(i.package); if (get("SELECT id FROM contracts WHERE inquiry_id = ?", c.id)) bad(`${who(c)} already has a contract. Use contract_edit.`); return { id: c.id, name: who(c), package: p.id, label: p.name }; },
    preview: (p) => `Start a contract for ${p.name}: ${p.label}. Nothing is sent.`,
    touches: (p) => clientKey(p.id),
    run: (p) => { createContract(p.id, p.package); return `Started a contract draft for ${p.name} (${p.label}). Read it under Clients before you send it.`; },
  }),
  contract_edit: kind<{ id: number; name: string; set: In }>({
    group: "clients", use: "{client, items?: [{label, amount}], discount?, taxRate?, depositPct?, notes?, eventType?, eventDate?, venue?, coverSubject?, coverBody?}: change a contract that is not sent yet. items replaces the whole list",
    read: (i) => {
      const c = clientOf(i.client ?? i.id), k = get<{ id: number; status: string }>("SELECT id, status FROM contracts WHERE inquiry_id = ?", c.id) ?? bad(`${who(c)} has no contract yet. Use contract_start.`);
      if (k.status === "sent") bad("That contract was already sent, so it can no longer be changed.");
      const set = something(only(i, ["items", "discount", "taxRate", "depositPct", "notes", "eventType", "eventDate", "venue", "coverSubject", "coverBody"]), "the items, discount, tax, deposit, date, venue or notes");
      if (has(set, "items")) set.items = Array.isArray(set.items) && set.items.length ? (set.items as In[]).slice(0, 30).map((x) => ({ label: clean(x?.label, 300) || bad("Each item needs a label."), amount: amountOf(x?.amount, "item amount", true) })) : bad("Send the items as a list.");
      for (const n of ["discount", "taxRate", "depositPct"]) if (has(set, n)) set[n] = amountOf(set[n], n, true);
      if (has(set, "eventDate")) set.eventDate = dayOrNone(set.eventDate, "event date") ?? "";
      return { id: k.id, name: who(c), set };
    },
    preview: (p) => `Change ${p.name}'s contract: ${contractSays(p.set)}.`,
    touches: (p) => [{ table: "contracts", where: "id = ?", args: [p.id] }],
    run: (p) => { try { updateContract(p.id, p.set); } catch (e) { bad(e instanceof Error ? e.message : "It could not be changed."); } return `Changed ${p.name}'s contract: ${contractSays(p.set)}. It has not been sent.`; },
  }),
  business_settings: kind<{ set: In; says: string }>({
    group: "clients", use: "{packages?: [{package, price?, name?, description?, remove?: true}], taxRate?, taxLabel?, depositPct?, terms?, coverSubject?, coverBody?, howToPay?, taxNumber?, dueDays?, business?: {name, email, phone, location, signer}}: the price list, and what contracts and invoices say. howToPay is how clients pay, printed on every invoice. dueDays is how long they get. A package that does not exist is added",
    read: (i) => {
      const cur = getSettings(), says: string[] = [], set: In = only(i, ["taxLabel", "terms", "coverSubject", "coverBody", "howToPay", "taxNumber"]);
      for (const k of Object.keys(set)) { if (typeof set[k] !== "string") bad(`Send ${k} as text.`); says.push(k === "howToPay" ? `clients pay you by "${clean(set[k], 300)}"` : k === "taxNumber" ? `tax number ${clean(set[k], 30)}` : `new ${{ taxLabel: "tax name", terms: "contract terms", coverSubject: "cover email subject", coverBody: "cover email" }[k]}`); }
      if (has(set, "howToPay")) set.howToPay = block(set.howToPay, 300);
      if (has(i, "dueDays")) { set.dueDays = Math.round(amountOf(i.dueDays, "number of days", true)); if ((set.dueDays as number) > 120) bad("Give them 120 days at most."); says.push(`${set.dueDays} days to pay an invoice`); }
      if (has(i, "taxRate")) { set.taxRate = amountOf(i.taxRate, "tax rate", true); if ((set.taxRate as number) > 30) bad("The tax rate can't be over 30."); says.push(`tax ${set.taxRate}%`); }
      if (has(i, "depositPct")) { set.depositPct = amountOf(i.depositPct, "deposit", true); if ((set.depositPct as number) > 100) bad("The deposit can't be over 100."); says.push(`deposit ${set.depositPct}%`); }
      if (i.business && typeof i.business === "object") { set.business = Object.fromEntries(Object.entries(only(i.business as In, ["name", "email", "phone", "location", "signer"])).map(([k, v]) => [k, k === "email" ? email(v) : clean(v, 80)])); says.push(...Object.entries(set.business as In).map(([k, v]) => `business ${k} ${v}`)); }
      if (Array.isArray(i.packages)) {
        const pk = cur.packages.map((p) => ({ ...p }));
        for (const raw of i.packages.slice(0, 12) as In[]) {
          const want = clean(raw?.package ?? raw?.name ?? raw?.id, 80), found = pk.filter((p) => p.id === want || p.name.toLowerCase() === want.toLowerCase());
          const p = found[0] ?? pk.find((x) => want.length > 2 && x.name.toLowerCase().includes(want.toLowerCase()));
          if (raw?.remove === true) { if (!p) return bad(`There is no package called ${want}.`); pk.splice(pk.indexOf(p), 1); says.push(`remove ${p.name}`); continue; }
          if (!p) { const name = clean(raw?.name ?? raw?.package, 80) || bad("Name the package."); pk.push({ id: name.toLowerCase().replace(/[^a-z0-9]+/g, "-").slice(0, 32), name, price: amountOf(raw?.price, "price", true), description: clean(raw?.description, 300) }); says.push(`add ${name} at ${usd(amountOf(raw?.price, "price", true))}`); continue; }
          if (has(raw, "price")) { const n = amountOf(raw.price, "price", true); says.push(`${p.name} ${usd(n)} (was ${usd(p.price)})`); p.price = n; }
          if (has(raw, "name") && has(raw, "package") && clean(raw.name, 80) !== p.name) { says.push(`${p.name} is now ${clean(raw.name, 80)}`); p.name = clean(raw.name, 80) || p.name; }
          if (has(raw, "description")) { p.description = clean(raw.description, 300); says.push(`new description for ${p.name}`); }
        }
        if (!pk.length) bad("Keep at least one package.");
        set.packages = pk;
      }
      if (!says.length) bad("Say what to change: a package price, tax, deposit, terms or your business details.");
      return { set, says: list(says) };
    },
    preview: (p) => `Change your business settings: ${p.says}.`,
    touches: () => [kv("jaded-settings")],
    run: (p) => { saveSettings(p.set); log("settings", `You changed your business settings: ${p.says}`); return `Business settings changed: ${p.says}. Contracts already started keep their own prices.`; },
  }),
  draft_edit: kind<{ id: number; subject: string; set: { to?: string; subject?: string; body?: string } }>({
    group: "clients", use: "{draft, body?, subject?, to?}: rewrite an email draft that is waiting. body is the whole new message. The user still reads it and presses Send",
    read: (i) => {
      const d = draftOf(i), set = something(only(i, ["to", "subject", "body"]), "the message, the subject or who it goes to") as In;
      for (const k of Object.keys(set)) if (typeof set[k] !== "string") bad(`Send the ${k} as text.`);
      if (has(set, "body") && !(set.body as string).trim()) bad("The message can't be empty.");
      return { id: d.id, subject: d.subject, set: set as { body?: string } };
    },
    preview: (p) => `Change the draft "${p.subject}"${p.set.to !== undefined ? `, to ${p.set.to}` : ""}${p.set.subject !== undefined ? `, subject "${clean(p.set.subject, 120)}"` : ""}${p.set.body !== undefined ? ", new wording" : ""}. It is not sent.`,
    touches: (p) => [{ table: "drafts", where: "id = ?", args: [p.id] }],
    run: (p) => { const d = editDraft(p.id, p.set); log("drafts", `You had Opus change the draft "${d.subject.slice(0, 80)}"`); return `Changed the draft "${d.subject}". It is not sent. Read it, then press Send.`; },
    calm: (p) => p.set.to === undefined,
  }),
  draft_dismiss: kind<{ id: number; subject: string; thread: string; addr: string; never: boolean }>({
    group: "clients", use: "{draft, never?: true}: drop a draft that is not needed. never also stops drafts for that sender",
    read: (i) => { const d = draftOf(i); return { id: d.id, subject: d.subject, thread: d.thread_id, addr: addrOf(d.sender), never: i.never === true }; },
    preview: (p) => `Drop the draft "${p.subject}"${p.never ? ", and never draft replies to them" : ""}.`,
    touches: (p) => [{ table: "drafts", where: "id = ?", args: [p.id] }, { table: "threads", where: "id = ?", args: [p.thread] }, { table: "senders", where: "addr = ?", args: [p.addr] }],
    run: (p) => { dismissDraft(p.id, { neverFromSender: p.never }); return `Dropped the draft "${p.subject}"${p.never ? ". Opus will not draft replies to them again" : ""}.`; },
  }),
  sender_rule: kind<{ addr: string; reply: boolean | null }>({
    group: "clients", use: "{sender, needsReply: true | false | null}: whether mail from someone ever needs a reply draft. null forgets what Opus learned",
    read: (i) => { if (i.needsReply !== null) yes(i.needsReply, "needsReply"); return { addr: senderOf(i.sender), reply: i.needsReply as boolean | null }; },
    preview: (p) => (p.reply === null ? `Forget what Opus learned about ${p.addr}.` : p.reply ? `Treat ${p.addr} as a real person who may need a reply.` : `Never draft replies to ${p.addr}.`),
    touches: (p) => [{ table: "senders", where: "addr = ?", args: [p.addr] }],
    run: (p) => { if (p.reply === null) { forget(p.addr); return `Opus will work out ${p.addr} from scratch.`; } learn(p.addr, p.reply ? "person" : "subscription", "you", p.reply ? "you said they may need a reply" : "you said it never needs a reply"); return p.reply ? `Opus will draft replies to ${p.addr} when they need one.` : `Opus will not draft replies to ${p.addr}.`; },
  }),
};
function clientSays(p: { set: In; stage?: string; phase?: string; deliverBy?: string | null }): string {
  return factsSay({ ...p.set, ...(p.stage !== undefined ? { outcome: p.stage } : {}), ...(p.phase !== undefined ? { phase: p.phase } : {}), ...(p.deliverBy !== undefined ? { deliver_by: p.deliverBy } : {}) });
}
const contractSays = (s: In) => list(Object.entries(s).map(([k, v]) => (k === "items" ? (v as { label: string; amount: number }[]).map((x) => `${x.label} ${usd(x.amount)}`).join(", ") : k === "discount" ? `discount ${usd(v as number)}` : k === "taxRate" ? `tax ${v}%` : k === "depositPct" ? `deposit ${v}%`
  : k === "eventDate" ? `event date ${v || "cleared"}` : k === "venue" ? `venue ${clean(v, 80)}` : `new ${{ notes: "notes", eventType: "event type", coverSubject: "cover subject", coverBody: "cover email" }[k]}`)));

// ---- how Opus itself behaves -----------------------------------------------------------------------------------------------

const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];
const ALERT: Record<string, string> = { approval: "approvals", client: "clients", money: "money", security: "security", system: "reminders and system" };
/** Work Opus can start on request. The running server fills these in; elsewhere they are not available. */
export type Job = "mail" | "paystubs" | "bank" | "calendar" | "backup" | "morning" | "evening" | "weekly" | "monthly";
export const runners: Partial<Record<Job, () => Promise<unknown>>> = {};
const JOB: Record<Job, string> = { mail: "check your mail", paystubs: "look for paystubs", bank: "check your bank", calendar: "refresh your calendar", backup: "make a backup", morning: "write your morning brief", evening: "write your evening brief", weekly: "write your weekly review", monthly: "write your monthly review" };
const QUICK: ReadonlySet<string> = new Set(["backup", "calendar", "morning", "evening", "weekly", "monthly"]);

const settings = {
  brief_settings: kind<{ set: Record<string, { on: boolean; time: string; day?: number }>; says: string }>({
    group: "settings", use: "{morning?, evening?, weekly?, monthly?}: each {on?, time? \"HH:MM\", day? 0-6 from Sunday, weekly only}: which briefs Opus writes and when",
    read: (i) => {
      const cur = getBriefPrefs(), set: Record<string, { on: boolean; time: string; day?: number }> = {}, says: string[] = [];
      for (const k of BRIEF_KINDS) if (i[k] && typeof i[k] === "object") {
        const b = i[k] as In, n = { ...cur[k] } as { on: boolean; time: string; day?: number };
        if (has(b, "on")) n.on = yes(b.on, "on"); else n.on = true; // naming a time for it means you want it
        if (has(b, "time")) n.time = time(b.time, "brief time");
        if (k === "weekly" && has(b, "day")) n.day = Number.isInteger(b.day) && (b.day as number) >= 0 && (b.day as number) <= 6 ? (b.day as number) : bad("Say which day of the week (0 is Sunday).");
        set[k] = n; says.push(n.on ? `${k} brief at ${n.time}${k === "weekly" ? ` on ${DAYS[n.day!]}` : ""}` : `${k} brief off`);
      }
      if (!says.length) bad(`Say which brief: ${BRIEF_KINDS.join(", ")}.`);
      return { set, says: list(says) };
    },
    preview: (p) => `Set your briefs: ${p.says}.`, touches: () => [kv("brief_prefs")],
    run: (p) => { setBriefPrefs(p.set); return `Set: ${p.says}.`; },
  }),
  alert_settings: kind<{ set: In; says: string }>({
    group: "settings", use: `{kinds?: {${KINDS.filter((k) => k !== "security").join(", ")}: true | false}, quiet?: {on?, from?, to?}, moneyMode?: smart | all | big, bigOver?, moneyTypes?: {spending, income, bills, budget}, hideDetails?, tz?}: which alerts buzz the phone, quiet hours, how much money noise, private lock screen, time zone. Security alerts can't be turned off`,
    read: (i) => {
      const cur = getPrefs(), next = structuredClone(cur) as unknown as In & typeof cur, says: string[] = [];
      if (i.kinds && typeof i.kinds === "object") for (const [k, v] of Object.entries(i.kinds as In)) {
        if (!(KINDS as readonly string[]).includes(k)) bad(`Alerts are ${list(Object.values(ALERT))}.`);
        if (k === "security" && v === false) bad("Security alerts can't be turned off: they are how the user learns someone is trying to get in.");
        next.kinds[k as keyof typeof next.kinds] = yes(v, k); says.push(`${ALERT[k]} alerts ${v ? "on" : "off"}`);
      }
      if (i.quiet && typeof i.quiet === "object") { const q = i.quiet as In; next.quiet = { on: has(q, "on") ? yes(q.on, "on") : true, from: has(q, "from") ? time(q.from, "start of quiet hours") : cur.quiet.from, to: has(q, "to") ? time(q.to, "end of quiet hours") : cur.quiet.to }; says.push(next.quiet.on ? `quiet from ${next.quiet.from} to ${next.quiet.to}` : "quiet hours off"); }
      if (has(i, "moneyMode")) { if (i.moneyMode !== "smart" && i.moneyMode !== "all" && i.moneyMode !== "big") bad("Money alerts are smart, all or big."); next.money.mode = i.moneyMode as "smart"; says.push({ smart: "money alerts when it matters", all: "an alert for every purchase", big: "alerts for big purchases only" }[next.money.mode]); }
      if (has(i, "bigOver")) { next.money.bigOver = Math.round(amountOf(i.bigOver, "amount", true)); says.push(`big means over ${usd(next.money.bigOver)}`); }
      if (i.moneyTypes && typeof i.moneyTypes === "object") for (const [k, v] of Object.entries(i.moneyTypes as In)) { if (!Object.hasOwn(cur.money.types, k)) bad("Money alerts cover spending, income, bills and budget."); next.money.types[k as "spending"] = yes(v, k); says.push(`${k} alerts ${v ? "on" : "off"}`); }
      if (has(i, "hideDetails")) { next.hideDetails = yes(i.hideDetails, "hideDetails"); says.push(next.hideDetails ? "lock screen hides the details" : "lock screen shows the details"); }
      if (has(i, "tz")) { try { new Intl.DateTimeFormat("en", { timeZone: String(i.tz) }); } catch { bad("That is not a time zone Opus knows, like America/Halifax."); } next.tz = String(i.tz); says.push(`time zone ${next.tz}`); }
      if (!says.length) bad("Say which alerts, quiet hours, money alerts, lock screen or time zone.");
      return { set: next, says: list(says) };
    },
    preview: (p) => `Change your alerts: ${p.says}.`, touches: () => [kv("notify_prefs")],
    run: (p) => { setPrefs(p.set); return `Set: ${p.says}.`; },
  }),
  shop_alerts: kind<{ key: string; name: string; rule: "never" | "always" | "clear" }>({
    group: "settings", use: "{shop, rule: never | always | clear}: never or always alert about one shop",
    read: (i) => {
      if (i.rule !== "never" && i.rule !== "always" && i.rule !== "clear") bad("Choose never, always or clear.");
      const s = shopOf(i.shop); return { key: s.key, name: s.name, rule: i.rule as "never" };
    },
    preview: (p) => ({ never: `Never alert you about ${p.name}.`, always: `Always alert you about ${p.name}.`, clear: `Let Opus decide about ${p.name} again.` })[p.rule],
    touches: (p) => [{ table: "money_rules", where: "merchant_key = ?", args: [p.key] }],
    run: (p) => { setShopRule(p.key, p.name, p.rule); return { never: `Opus will never alert you about ${p.name}.`, always: `Opus will always alert you about ${p.name}.`, clear: `Opus decides about ${p.name} again.` }[p.rule]; },
  }),
  alerts_read: kind<{ n: number; clear: boolean }>({
    group: "settings", use: "{clear?: true}: mark every notification read, or empty the list",
    read: (i) => ({ n: all("SELECT id FROM notifications" + (i.clear === true ? "" : " WHERE read_at IS NULL")).length, clear: i.clear === true }),
    preview: (p) => `${p.clear ? "Clear" : "Mark read"} ${p.n} notification${p.n === 1 ? "" : "s"}.`, touches: () => [{ table: "notifications" }],
    run: (p) => { if (p.clear) run("DELETE FROM notifications"); else markRead(); return p.clear ? `Cleared ${p.n} notifications.` : `Marked ${p.n} as read.`; },
  }),
  model_choice: kind<{ job: string; label: string; tier: "fast" | "strong" }>({
    group: "settings", use: `{job: ${Object.keys(JOBS).join(" | ")}, tier: fast | strong}: which model does a job. strong is more careful and costs more`,
    read: (i) => { if (!Object.hasOwn(JOBS, String(i.job))) bad(`Pick a job: ${Object.keys(JOBS).join(", ")}.`); if (i.tier !== "fast" && i.tier !== "strong") bad("Pick fast or strong."); return { job: String(i.job), label: JOBS[String(i.job)]!.label, tier: i.tier as "fast" }; },
    preview: (p) => `Use the ${p.tier} model for ${p.label.toLowerCase()}.`, touches: () => [kv("router")],
    run: (p) => { setTier(p.job, p.tier); return `${p.label} now uses the ${p.tier} model.`; },
  }),
  appearance: kind<{ theme: "dark" | "light" | "system" }>({
    group: "settings", use: "{theme: dark | light | system}: how Opus looks. system follows the phone",
    read: (i) => { if (i.theme !== "dark" && i.theme !== "light" && i.theme !== "system") bad("Pick dark, light or system."); return { theme: i.theme as "dark" }; },
    preview: (p) => `Switch Opus to ${p.theme === "system" ? "follow your phone" : p.theme}.`, touches: () => [kv("theme")],
    run: (p) => { kvSet("theme", JSON.stringify({ theme: p.theme, at: nowIso() })); return p.theme === "system" ? "Opus follows your phone's light or dark setting." : `Opus is ${p.theme} now.`; },
  }),
  file_remove: kind<{ id: number; name: string }>({
    group: "settings", use: "{file}: delete a file from Opus. Always waits for a tap, because it can't be undone",
    read: (i) => { const f = pick(listFiles(200), i.file ?? i.id, { what: "file", id: (x) => x.id, label: (x) => x.name, outside: true }); return { id: f.id, name: f.name }; },
    preview: (p) => `Delete the file ${p.name} from Opus. This can't be undone.`,
    run: (p) => (deleteFile(p.id) ? `Deleted ${p.name}.` : bad("That file is already gone.")),
    final: true,
  }),
  run_now: kind<{ job: Job }>({
    group: "settings", use: `{job: ${Object.keys(JOB).join(" | ")}}: do it now instead of waiting. morning, evening, weekly and monthly write that brief`,
    read: (i) => { if (!Object.hasOwn(JOB, String(i.job))) bad(`Pick one: ${Object.keys(JOB).join(", ")}.`); return { job: i.job as Job }; },
    preview: (p) => `${JOB[p.job][0]!.toUpperCase()}${JOB[p.job].slice(1)} now.`,
    run: async (p) => {
      const go = runners[p.job] ?? bad("That only works while Opus is running.");
      if (QUICK.has(p.job)) { await go(); return `Done: ${JOB[p.job]}.`; }
      void go().catch((e) => console.warn(`[${p.job}]`, e instanceof Error ? e.message : e)); // it can take a minute, so it carries on by itself
      return `Started. Opus will ${JOB[p.job]} now, and what it finds shows up on its own page in a minute.`;
    },
    calm: () => true,
  }),
};

export const themeChoice = (): { theme: "dark" | "light" | "system"; at: string } | null => { try { const t = JSON.parse(kvGet("theme") ?? "null"); return t && ["dark", "light", "system"].includes(t.theme) && typeof t.at === "string" ? t : null; } catch { return null; } };

export const CHANGES = { ...hours, ...budget, ...reminders, ...clients, ...invoices, ...settings };
export type ChangeKind = keyof typeof CHANGES;
export type { BriefKind };

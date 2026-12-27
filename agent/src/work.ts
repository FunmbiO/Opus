import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { all, get, kvGet, kvSet, logActivity, nowIso, run } from "./db.js";
import { addDays, daysBetween, getPayConfig, paydaysBetween } from "./pay.js";
import { getPrefs, raise } from "./notifications.js";

/**
 * Hours at work, from your phone.
 *
 * OwnTracks on your phone has a circle around your workplace and tells Opus two things: "entered" and "left". That is
 * all Opus ever receives. Coordinates are never read, kept or logged. A leave closes a shift, you confirm it, and only
 * confirmed shifts count toward what you should be paid. Everything about pay periods and overtime lives here too.
 */

export class WorkError extends Error {}
const bad = (m: string): never => { throw new WorkError(m); };
const round2 = (n: number) => Math.round(n * 100) / 100;
const HOUR = 3_600_000;

// ---- Settings ------------------------------------------------------------------------------------------

export interface WorkConfig {
  /** The name of the circle in OwnTracks. Events for any other circle are ignored. */
  place: string;
  /** Dollars an hour before tax. Null until you set it (Opus then borrows the rate printed on your paystub). */
  rate: number | null;
  /** Hours in one week after which overtime starts. Null for no overtime. */
  otAfter: number | null;
  otMult: number;
  /** Days between the last day of a pay period and payday. Null to learn it from a paystub. */
  lagDays: number | null;
  /** Round each shift to the nearest this many minutes. 0 for exact. */
  roundMin: 0 | 5 | 6 | 10 | 15;
  /** Who your paystub emails come from (an address or part of one). Empty looks at every email with a pay-stub-looking PDF. */
  stubFrom: string;
}
const DEFAULTS: WorkConfig = { place: "Work", rate: null, otAfter: 40, otMult: 1.5, lagDays: null, roundMin: 0, stubFrom: "" };

export function getWork(): WorkConfig {
  try {
    const r = JSON.parse(kvGet("work") ?? "{}") as Partial<WorkConfig>;
    return normaliseWork({ ...DEFAULTS, ...r });
  } catch { return { ...DEFAULTS }; }
}
function normaliseWork(r: Partial<WorkConfig>): WorkConfig {
  const num = (v: unknown, lo: number, hi: number) => (typeof v === "number" && Number.isFinite(v) && v >= lo && v <= hi ? v : null);
  const place = typeof r.place === "string" ? r.place.replace(/[\u0000-\u001f]/g, "").trim().slice(0, 60) : "";
  return {
    place: place || DEFAULTS.place,
    rate: r.rate === null ? null : num(r.rate, 0.01, 10_000) !== null ? round2(r.rate as number) : null,
    otAfter: r.otAfter === null ? null : num(r.otAfter, 1, 168),
    otMult: num(r.otMult, 1, 4) ?? DEFAULTS.otMult,
    lagDays: r.lagDays === null || r.lagDays === undefined ? null : num(r.lagDays, 0, 30) !== null ? Math.round(r.lagDays) : null,
    roundMin: ([0, 5, 6, 10, 15] as const).includes(r.roundMin as never) ? (r.roundMin as WorkConfig["roundMin"]) : 0,
    stubFrom: typeof r.stubFrom === "string" ? r.stubFrom.replace(/[^A-Za-z0-9@._+-]/g, "").slice(0, 80) : "",
  };
}
/** "My pay period starts Sunday": the day a period starts, turned into the days between a period's end and its payday. */
export function lagFromStart(start: unknown): number {
  const pc = getPayConfig();
  if (!pc) return bad("Say when you get paid first, then when your pay period starts.");
  if (typeof start !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(start) || Number.isNaN(Date.parse(start)) || addDays(start, 0) !== start) return bad("Pick the day a pay period starts.");
  const end = addDays(start, -1);
  return daysBetween(end, paydaysBetween(pc, end, addDays(end, pc.everyDays))[0]!);
}
export function setWork(b: Record<string, unknown>): WorkConfig {
  const cur = getWork();
  const next: Partial<WorkConfig> = { ...cur };
  if ("place" in b) { if (typeof b.place !== "string" || !b.place.trim()) bad("Give the circle's name exactly as it is in OwnTracks."); next.place = b.place as string; }
  if ("rate" in b) {
    if (b.rate === null || b.rate === "") next.rate = null;
    else { const n = Number(b.rate); if (!Number.isFinite(n) || n <= 0 || n > 10_000) bad("Enter your hourly rate, like 22.50."); next.rate = n; }
  }
  if ("otAfter" in b) {
    if (b.otAfter === null || b.otAfter === "") next.otAfter = null;
    else { const n = Number(b.otAfter); if (!Number.isFinite(n) || n < 1 || n > 168) bad("Overtime starts after a number of hours a week, like 40."); next.otAfter = n; }
  }
  if ("otMult" in b) { const n = Number(b.otMult); if (!Number.isFinite(n) || n < 1 || n > 4) bad("Overtime pays a multiple of your rate, like 1.5."); next.otMult = n; }
  if ("lagDays" in b) {
    if (b.lagDays === null || b.lagDays === "") next.lagDays = null;
    else { const n = Number(b.lagDays); if (!Number.isInteger(n) || n < 0 || n > 30) bad("Days between the end of a pay period and payday, from 0 to 30."); next.lagDays = n; }
  }
  if ("periodStart" in b) next.lagDays = lagFromStart(b.periodStart);
  if ("roundMin" in b) { const n = Number(b.roundMin); if (![0, 5, 6, 10, 15].includes(n)) bad("Rounding is 0, 5, 6, 10 or 15 minutes."); next.roundMin = n as WorkConfig["roundMin"]; }
  if ("stubFrom" in b) { if (typeof b.stubFrom !== "string") bad("Give an email address or a part of one, or leave it empty."); next.stubFrom = b.stubFrom as string; }
  const out = normaliseWork(next);
  kvSet("work", JSON.stringify(out));
  logActivity({ kind: "system", job: "work", summary: `You changed your work settings (${Object.keys(b).join(", ")})` });
  return out;
}

// ---- The phone's key ----------------------------------------------------------------------------------------
// OwnTracks signs in with a name and a password. The password is made here, shown to you once, and only its hash is kept.

const sha = (v: string) => createHash("sha256").update(v).digest();
export const TRACKER_USER = "opus";

export function newTrackerToken(): string {
  const token = randomBytes(24).toString("base64url");
  kvSet("work_tracker", sha(token).toString("hex"));
  logActivity({ kind: "system", job: "work", summary: "You made a new key for OwnTracks. The old one stopped working." });
  return token;
}
export const trackerSet = () => !!kvGet("work_tracker");
export const lastPhoneEvent = () => kvGet("work_last_event") ?? null;

/** True when the Authorization header carries the right OwnTracks name and key. */
export function trackerAllowed(authorization: string | undefined): boolean {
  const want = kvGet("work_tracker");
  if (!want || !authorization?.startsWith("Basic ")) return false;
  let user = "", pass = "";
  try {
    const raw = Buffer.from(authorization.slice(6), "base64").toString("utf8");
    const i = raw.indexOf(":");
    user = raw.slice(0, i); pass = raw.slice(i + 1);
  } catch { return false; }
  if (user !== TRACKER_USER || !pass) return false;
  return timingSafeEqual(sha(pass), Buffer.from(want, "hex"));
}

// ---- Time ------------------------------------------------------------------------------------------------------

/** YYYY-MM-DD of a moment, on the wall clock of `tz`. */
export const localDate = (d: Date | string, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(new Date(d));
function tzOffsetMs(at: number, tz: string): number {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(at)).map((x) => [x.type, x.value]));
  return Date.UTC(Number(p.year), Number(p.month) - 1, Number(p.day), Number(p.hour), Number(p.minute), Number(p.second)) - at;
}
/** A wall-clock date and time in `tz` as a real moment. */
export function localToIso(date: string, hm: string, tz: string): string {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || !/^([01]\d|2[0-3]):[0-5]\d$/.test(hm)) bad("Use a date and a time like 2026-03-04 and 09:00.");
  const [y, mo, d] = date.split("-").map(Number);
  const [h, mi] = hm.split(":").map(Number);
  const guess = Date.UTC(y!, mo! - 1, d!, h!, mi!);
  let t = guess - tzOffsetMs(guess, tz);
  t = guess - tzOffsetMs(t, tz);
  return new Date(t).toISOString();
}
/** Monday of the week a date is in. */
function weekStart(ymd: string): string {
  const dow = new Date(`${ymd}T00:00:00Z`).getUTCDay(); // 0 = Sunday
  return addDays(ymd, -((dow + 6) % 7));
}

// ---- Shifts ------------------------------------------------------------------------------------------------------

export type ShiftStatus = "open" | "pending" | "confirmed" | "rejected";
export interface ShiftRow { id: number; start_at: string; end_at: string | null; status: ShiftStatus; source: "phone" | "you"; edited: number; created_at: string; decided_at: string | null }

const MIN_SHIFT_MIN = 10;      // a drive-by, not a shift
const MERGE_GAP_MIN = 15;      // leaving and coming straight back is one shift (GPS flicker, popping out to the car)
const MAX_SHIFT_H = 20;        // longer than this and something is wrong (forgot to leave)
const STALE_OPEN_H = 16;       // an open shift older than this was probably never closed

const shiftById = (id: number) => get<ShiftRow>("SELECT * FROM shifts WHERE id = ?", id);
const openShift = () => get<ShiftRow>("SELECT * FROM shifts WHERE status = 'open' ORDER BY start_at DESC LIMIT 1");
export const hoursOf = (s: Pick<ShiftRow, "start_at" | "end_at">) => (s.end_at ? Math.max(0, (Date.parse(s.end_at) - Date.parse(s.start_at)) / HOUR) : 0);
const paidHours = (s: Pick<ShiftRow, "start_at" | "end_at">, roundMin: number) => {
  const h = hoursOf(s);
  if (!roundMin) return round2(h);
  const step = roundMin / 60;
  return round2(Math.round(h / step) * step);
};

export interface Transition { event: "enter" | "leave"; at: Date }

/** Reads one OwnTracks message. Only the circle, the event and the time are looked at; any position in it is dropped here. */
export function readTransition(raw: unknown, now = new Date()): Transition | null {
  if (!raw || typeof raw !== "object") return null;
  const m = raw as Record<string, unknown>;
  if (m._type !== "transition") return null;
  if (m.event !== "enter" && m.event !== "leave") return null;
  if (typeof m.desc !== "string" || m.desc.trim().toLowerCase() !== getWork().place.toLowerCase()) return null;
  const tst = typeof m.tst === "number" ? m.tst : Number(m.tst);
  if (!Number.isFinite(tst) || tst <= 0) return null;
  const at = new Date(tst * 1000);
  // A phone that was offline can deliver late, but not from the future and not from last month.
  if (at.getTime() > now.getTime() + 5 * 60_000 || at.getTime() < now.getTime() - 7 * 86_400_000) return null;
  return { event: m.event, at };
}

export interface Handled { action: "opened" | "reopened" | "closed" | "dropped" | "ignored"; shiftId?: number }

/** Applies an arrive or leave to the shifts. Safe to call twice with the same message. */
export function applyTransition(t: Transition): Handled {
  const iso = t.at.toISOString();
  run("INSERT OR REPLACE INTO kv (key, value) VALUES ('work_last_event', ?)", nowIso());
  if (t.event === "enter") {
    if (get("SELECT id FROM shifts WHERE start_at = ?", iso)) return { action: "ignored" };
    const open = openShift();
    if (open) return { action: "ignored", shiftId: open.id };           // already here
    // Popped out and came straight back: carry on the same shift instead of starting a new one.
    const last = get<ShiftRow>("SELECT * FROM shifts WHERE end_at IS NOT NULL AND status IN ('pending','confirmed') AND end_at <= ? ORDER BY end_at DESC LIMIT 1", iso);
    if (last && Date.parse(iso) - Date.parse(last.end_at!) <= MERGE_GAP_MIN * 60_000 && Date.parse(iso) >= Date.parse(last.end_at!)) {
      run("UPDATE shifts SET end_at = NULL, status = 'open', decided_at = NULL WHERE id = ?", last.id);
      return { action: "reopened", shiftId: last.id };
    }
    const id = Number(run("INSERT INTO shifts (start_at, status, source, created_at) VALUES (?, 'open', 'phone', ?)", iso, nowIso()).lastInsertRowid);
    return { action: "opened", shiftId: id };
  }
  // leave
  if (get("SELECT id FROM shifts WHERE end_at = ?", iso)) return { action: "ignored" };
  const open = openShift();
  if (!open || Date.parse(iso) <= Date.parse(open.start_at)) return { action: "ignored" };
  if (Date.parse(iso) - Date.parse(open.start_at) < MIN_SHIFT_MIN * 60_000) { run("DELETE FROM shifts WHERE id = ?", open.id); return { action: "dropped" }; }
  run("UPDATE shifts SET end_at = ?, status = 'pending' WHERE id = ?", iso, open.id);
  return { action: "closed", shiftId: open.id };
}

const fmtH = (h: number) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`; };
const fmtClock = (iso: string, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "numeric", minute: "2-digit", hourCycle: "h12" }).format(new Date(iso)).replace(/\./g, "").replace(" ", "").toLowerCase();
export const describeShift = (s: Pick<ShiftRow, "start_at" | "end_at">, tz: string) => `${fmtClock(s.start_at, tz)} to ${s.end_at ? fmtClock(s.end_at, tz) : "now"} (${fmtH(hoursOf(s))})`;

/** What the phone sent, start to finish: apply it and tell you when a shift is ready to confirm. */
export async function onPhoneMessage(raw: unknown, now = new Date()): Promise<Handled | null> {
  const t = readTransition(raw, now);
  if (!t) return null;
  const h = applyTransition(t);
  if (h.action === "closed" && h.shiftId) {
    const s = shiftById(h.shiftId)!;
    const tz = getPrefs().tz;
    await raise({ kind: "money", level: "notify", tab: "budget", title: "Opus",
      body: `You left ${getWork().place}. ${describeShift(s, tz)} on ${localDate(s.start_at, tz)}. Is that right?`,
      why: "Shifts only count toward your pay once you confirm them." });
  }
  return h;
}

// ---- Your edits ---------------------------------------------------------------------------------------------------

interface Times { date?: unknown; from?: unknown; to?: unknown }
function timesFrom(b: Times, tz: string): { start: string; end: string } {
  if (typeof b.date !== "string" || typeof b.from !== "string" || typeof b.to !== "string") bad("Give the day, the time you started and the time you finished.");
  const start = localToIso(b.date as string, b.from as string, tz);
  let end = localToIso(b.date as string, b.to as string, tz);
  if (Date.parse(end) <= Date.parse(start)) end = new Date(Date.parse(end) + 86_400_000).toISOString(); // worked past midnight
  if (Date.parse(end) - Date.parse(start) > MAX_SHIFT_H * HOUR) bad(`That is more than ${MAX_SHIFT_H} hours. Check the times.`);
  if (Date.parse(end) > Date.now() + 5 * 60_000) bad("That shift ends in the future.");
  return { start, end };
}

export function addShift(b: Times, tz = getPrefs().tz): number {
  const { start, end } = timesFrom(b, tz);
  if (get("SELECT id FROM shifts WHERE status IN ('pending','confirmed','open') AND start_at < ? AND COALESCE(end_at, '9999') > ?", end, start)) bad("That overlaps a shift you already have.");
  const id = Number(run("INSERT INTO shifts (start_at, end_at, status, source, edited, created_at, decided_at) VALUES (?, ?, 'confirmed', 'you', 1, ?, ?)", start, end, nowIso(), nowIso()).lastInsertRowid);
  logActivity({ kind: "system", job: "work", summary: `You added a shift on ${b.date}` });
  return id;
}

/** Say a waiting shift is right, optionally correcting its times. */
export function confirmShift(id: number, b: Times = {}, tz = getPrefs().tz) {
  const s = shiftById(id) ?? bad("That shift is gone.");
  if (s!.status === "open") bad("You are still at work. It can be confirmed once you leave.");
  if (b.from !== undefined || b.to !== undefined) {
    const date = typeof b.date === "string" ? b.date : localDate(s!.start_at, tz);
    const { start, end } = timesFrom({ date, from: b.from ?? fmtHm(s!.start_at, tz), to: b.to ?? fmtHm(s!.end_at ?? s!.start_at, tz) }, tz);
    if (get("SELECT id FROM shifts WHERE id != ? AND status IN ('pending','confirmed') AND start_at < ? AND COALESCE(end_at, '9999') > ?", id, end, start)) bad("That overlaps another shift.");
    run("UPDATE shifts SET start_at = ?, end_at = ?, edited = 1 WHERE id = ?", start, end, id);
  } else if (!s!.end_at) bad("Say when you finished.");
  run("UPDATE shifts SET status = 'confirmed', decided_at = ? WHERE id = ?", nowIso(), id);
}
const fmtHm = (iso: string, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** "That was not work" (or deleting one you confirmed). */
export function rejectShift(id: number) {
  if (!shiftById(id)) bad("That shift is gone.");
  run("UPDATE shifts SET status = 'rejected', decided_at = ? WHERE id = ?", nowIso(), id);
}

/**
 * A shift still open long after it began means the leave never arrived (phone off, no signal). Close it so it asks you
 * for the real finishing time instead of silently growing.
 */
export async function closeStale(now = new Date()): Promise<number> {
  const stale = all<ShiftRow>("SELECT * FROM shifts WHERE status = 'open' AND start_at < ?", new Date(now.getTime() - STALE_OPEN_H * HOUR).toISOString());
  const tz = getPrefs().tz;
  for (const s of stale) {
    run("UPDATE shifts SET status = 'pending' WHERE id = ?", s.id);   // end stays empty: only you know when you left
    await raise({ kind: "money", level: "notify", tab: "budget", title: "Opus",
      body: `Your shift on ${localDate(s.start_at, tz)} never ended. When did you leave ${getWork().place}?`,
      why: "Opus did not hear that you left, so it cannot count those hours." });
  }
  return stale.length;
}

// ---- Days that pay differently --------------------------------------------------------------------------------------

export interface PayDay { date: string; mult: number | null; rate: number | null; amount: number | null; extra: number | null; note: string }
export const payDays = (from = "0000", to = "9999") => all<PayDay>("SELECT date, mult, rate, amount, extra, note FROM pay_days WHERE date >= ? AND date <= ? ORDER BY date", from, to);

const money = (n: number) => `$${n.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const multName = (m: number) => (m === 2 ? "double time" : m === 1.5 ? "time and a half" : m === 3 ? "triple time" : m === 0 ? "nothing" : `${m} times your rate`);
/** "double time ($38.00 an hour), plus $20.00" */
export function describePayDay(d: Pick<PayDay, "mult" | "rate" | "amount" | "extra">, usual: number | null): string {
  const main = d.amount !== null ? `${money(d.amount)} for the day` : d.rate !== null ? `${money(d.rate)} an hour`
    : d.mult !== null ? `${multName(d.mult)}${usual !== null && d.mult > 0 ? ` (${money(round2(usual * d.mult))} an hour)` : ""}` : "your usual rate";
  return d.extra ? `${main}, plus ${money(d.extra)}` : main;
}

/** Checks what you said about a day's pay. Null means the day goes back to normal. */
export function checkPayDay(b: Record<string, unknown>): Omit<PayDay, "date"> | null {
  const num = (k: string, hi: number, why: string) => {
    const v = b[k];
    if (v === undefined || v === null || v === "") return null;
    const n = Number(typeof v === "string" ? v.replace(/[$,\s]/g, "") : v);
    if (!Number.isFinite(n) || n < 0 || n > hi) bad(why);
    return round2(n);
  };
  const mult = num("multiplier", 10, "Say how many times your rate the day pays, like 2 for double time.");
  const rate = num("rate", 10_000, "Give the day's hourly rate, like 30.");
  const amount = num("amount", 100_000, "Give what the whole day pays, like 200.");
  const extra = num("extra", 100_000, "Give the extra dollars on top, like 50.") || null;
  if ([mult, rate, amount].filter((x) => x !== null).length > 1) bad("Pick one: times your rate, an hourly rate, or one amount for the day.");
  if (mult === null && rate === null && amount === null && extra === null) bad("Say what the day pays: a multiplier (2 for double time, 1 for normal), an hourly rate, one amount, or money on top.");
  const note = typeof b.note === "string" ? b.note.replace(/[\u0000-\u001f\u2028\u2029]+/g, " ").trim().slice(0, 80) : "";
  const plain = (mult === null || mult === 1) && rate === null && amount === null && extra === null;
  return plain ? null : { mult: mult === 1 ? null : mult, rate, amount, extra, note };
}
export function setPayDay(date: string, d: Omit<PayDay, "date"> | null) {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date) || Number.isNaN(Date.parse(date))) bad("Pick a day.");
  run("DELETE FROM pay_days WHERE date = ?", date);
  if (d) run("INSERT INTO pay_days (date, mult, rate, amount, extra, note, created_at) VALUES (?, ?, ?, ?, ?, ?, ?)", date, d.mult, d.rate, d.amount, d.extra, d.note, nowIso());
  logActivity({ kind: "system", job: "work", summary: d ? `You set ${date} to pay ${describePayDay(d, null)}` : `${date} pays your usual rate again` });
}

// ---- What you should be paid ----------------------------------------------------------------------------------------

export interface Period { start: string; end: string; payday: string }
export interface Expected { hours: number; regular: number; overtime: number; gross: number | null; shifts: number; pendingHours: number; pendingShifts: number;
  /** The days in this period that pay differently, and the hours confirmed on each so far. */
  days: (PayDay & { hours: number })[] }

/** Where the last paystub says the pay period ends relative to payday, if there is one. */
function learnedLag(): number | null {
  const r = get<{ pay_date: string; period_end: string | null }>("SELECT pay_date, period_end FROM paystubs WHERE period_end IS NOT NULL ORDER BY pay_date DESC LIMIT 1");
  if (!r?.period_end) return null;
  const d = Math.round((Date.parse(`${r.pay_date}T00:00:00Z`) - Date.parse(`${r.period_end}T00:00:00Z`)) / 86_400_000);
  return d >= 0 && d <= 30 ? d : null;
}
export function lagDays(c = getWork()): { days: number; source: "you" | "paystub" | "assumed" } {
  if (c.lagDays !== null) return { days: c.lagDays, source: "you" };
  const l = learnedLag();
  return l !== null ? { days: l, source: "paystub" } : { days: 6, source: "assumed" };
}

export function periodForPayday(payday: string, everyDays: number, lag: number): Period {
  const end = addDays(payday, -lag);
  return { start: addDays(end, -everyDays + 1), end, payday };
}

/** The pay period you are in right now, and the one before it. Null until a pay schedule is known. */
export function periods(now = new Date(), tz = getPrefs().tz): { current: Period; previous: Period } | null {
  const pc = getPayConfig();
  if (!pc) return null;
  const today = localDate(now, tz);
  const lag = lagDays().days;
  const next = paydaysBetween(pc, addDays(today, lag), addDays(today, lag + pc.everyDays))[0];
  if (!next) return null;
  return { current: periodForPayday(next, pc.everyDays, lag), previous: periodForPayday(addDays(next, -pc.everyDays), pc.everyDays, lag) };
}

export function rateNow(c = getWork()): { rate: number | null; source: "you" | "paystub" | null } {
  if (c.rate !== null) return { rate: c.rate, source: "you" };
  const r = get<{ rate: number | null }>("SELECT rate FROM paystubs WHERE rate IS NOT NULL ORDER BY pay_date DESC LIMIT 1");
  return r?.rate ? { rate: r.rate, source: "paystub" } : { rate: null, source: null };
}

/**
 * Confirmed hours in a pay period, split into regular and overtime by the week they fall in.
 * A day you marked as double time (or another rate) pays that for all its hours. Where the day is also overtime, the
 * better of the two applies, not both on top of each other.
 */
export function expectedFor(p: Pick<Period, "start" | "end">, tz = getPrefs().tz, c = getWork()): Expected {
  const rate = rateNow(c).rate;
  const rows = all<ShiftRow>("SELECT * FROM shifts WHERE status IN ('confirmed','pending') AND end_at IS NOT NULL ORDER BY start_at");
  const weekTotal = new Map<string, number>();
  const special = new Map(payDays(p.start, p.end).map((d) => [d.date, { ...d, hours: 0 }]));
  let regular = 0, overtime = 0, shifts = 0, pendingHours = 0, pendingShifts = 0, pay = 0;
  for (const s of rows) {
    const day = localDate(s.start_at, tz);
    const h = paidHours(s, c.roundMin);
    if (s.status === "pending") {
      if (day >= p.start && day <= p.end) { pendingHours += h; pendingShifts += 1; }
      continue; // not counted until you confirm it, in the week totals either
    }
    const wk = weekStart(day);
    const before = weekTotal.get(wk) ?? 0;
    weekTotal.set(wk, before + h);
    if (day < p.start || day > p.end) continue;
    const ot = c.otAfter === null ? 0 : Math.max(0, Math.min(h, before + h - c.otAfter));
    regular += h - ot; overtime += ot; shifts += 1;
    const d = special.get(day), usual = rate ?? 0;
    if (d) d.hours = round2(d.hours + h);
    if (d && d.amount !== null) continue;             // paid by the day, added below
    const base = d?.rate ?? usual * (d?.mult ?? 1);
    pay += (h - ot) * base + ot * Math.max(base, usual * c.otMult);
  }
  for (const d of special.values()) pay += (d.amount ?? 0) + (d.extra ?? 0);
  const hours = round2(regular + overtime);
  return {
    hours, regular: round2(regular), overtime: round2(overtime), shifts,
    gross: rate === null ? null : round2(pay),
    pendingHours: round2(pendingHours), pendingShifts, days: [...special.values()],
  };
}

/** Take-home as a share of gross, from your last few paystubs. Null until there is one. */
export function netRatio(): number | null {
  const r = all<{ gross: number; net: number }>("SELECT gross, net FROM paystubs WHERE gross > 0 ORDER BY pay_date DESC LIMIT 4");
  if (r.length === 0) return null;
  return r.reduce((n, x) => n + x.net / x.gross, 0) / r.length;
}

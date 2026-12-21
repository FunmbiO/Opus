import { all, get, kvGet, kvSet, logActivity, nowIso, run } from "./db.js";
import { raise, getPrefs } from "./notifications.js";
import { buildFinance } from "./finance.js";
import { buildMoney } from "./spending.js";
import { NON_SPEND } from "./categorize.js";
import { dayBounds, eventsBetween, fmtEvent, hasFeed } from "./calendar.js";
import { stillWaiting, takeNew, describe as describeWaiting } from "./followups.js";
import { getPayConfig, paydaysBetween } from "./pay.js";
import type { Mailbox } from "./gmail.js";
import { fmt, fmt0, niceDate, plusDays, type OutlookResult, type Status } from "./outlook.js";
import { getOutlook } from "./outlookdata.js";
import { outlookChange } from "./outlookwatch.js";
import { googleStatus } from "./reminders.js";

/**
 * The morning brief and the weekly money review. They are written by plain code from your own numbers, not by a model:
 * that makes them free, instant, always the same shape, and impossible to talk into saying something untrue. Each is kept
 * in a list on the Today page and sent as one short notification.
 */

export interface BriefPrefs { morning: { on: boolean; time: string }; weekly: { on: boolean; day: number; time: string } }
const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
export const DEFAULT_BRIEF: BriefPrefs = { morning: { on: true, time: "07:30" }, weekly: { on: true, day: 0, time: "18:00" } };

export function getBriefPrefs(): BriefPrefs { try { return normaliseBrief(JSON.parse(kvGet("brief_prefs") ?? "{}")); } catch { return structuredClone(DEFAULT_BRIEF); } }
export function normaliseBrief(raw: unknown): BriefPrefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as { morning?: Partial<BriefPrefs["morning"]>; weekly?: Partial<BriefPrefs["weekly"]> };
  const d = DEFAULT_BRIEF;
  return {
    morning: { on: typeof r.morning?.on === "boolean" ? r.morning.on : d.morning.on, time: typeof r.morning?.time === "string" && HHMM.test(r.morning.time) ? r.morning.time : d.morning.time },
    weekly: { on: typeof r.weekly?.on === "boolean" ? r.weekly.on : d.weekly.on, day: Number.isInteger(r.weekly?.day) && r.weekly!.day! >= 0 && r.weekly!.day! <= 6 ? r.weekly!.day! : d.weekly.day, time: typeof r.weekly?.time === "string" && HHMM.test(r.weekly.time) ? r.weekly.time : d.weekly.time },
  };
}
export function setBriefPrefs(raw: unknown) { const p = normaliseBrief(raw); kvSet("brief_prefs", JSON.stringify(p)); return p; }

const usd = (n: number) => `$${Math.abs(n).toLocaleString("en-CA", { minimumFractionDigits: n % 1 === 0 ? 0 : 2, maximumFractionDigits: 2 })}`;
const round2 = (n: number) => Math.round(n * 100) / 100;
const plural = (n: number, w: string) => `${n} ${w}${n === 1 ? "" : "s"}`;

/** The local date, hour and weekday in your time zone. */
export function localParts(now: Date, tz = getPrefs().tz) {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", weekday: "short", hourCycle: "h23" }).formatToParts(now).map((x) => [x.type, x.value]));
  return { date: `${p.year}-${p.month}-${p.day}`, hm: `${p.hour}:${p.minute}`, dow: ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"].indexOf(p.weekday!) };
}

export interface Brief { kind: "morning" | "weekly"; title: string; text: string; short: string }

// ---- morning ----------------------------------------------------------------------------------------------------------------

export async function buildMorning(mailbox: Mailbox | null, now = new Date()): Promise<Brief> {
  const tz = getPrefs().tz;
  const parts: string[] = [];
  const short: string[] = [];

  if (hasFeed()) {
    const [from, to] = dayBounds(now, tz);
    const today = eventsBetween(from, to);
    if (today.length) {
      parts.push(`On today: ${today.slice(0, 5).map((e) => fmtEvent(e, tz).replace(/^\w+ \w+ \d+ /, "")).join("; ")}${today.length > 5 ? `; and ${today.length - 5} more` : ""}.`);
      short.push(plural(today.length, "event") + " today");
    } else parts.push("Nothing on your calendar today.");
  }

  const f = buildFinance(now);
  let waitingReply = 0;
  if (mailbox) {
    try {
      const wait = await stillWaiting(mailbox, now);
      const fresh = takeNew(wait);
      if (wait.length) { parts.push(`Waiting on your reply: ${wait.slice(0, 3).map(describeWaiting).join("; ")}${wait.length > 3 ? `; and ${wait.length - 3} more` : ""}.`); waitingReply = wait.length; if (fresh.length) short.push(`${plural(wait.length, "reply")} waiting`); }
    } catch (err) { console.warn("[brief] could not check replies:", err instanceof Error ? err.message : err); }
  }
  const needs = get<{ n: number }>("SELECT COUNT(*) AS n FROM threads WHERE needs_reply = 1 AND received_at >= ?", new Date(now.getTime() - 3 * 86_400_000).toISOString())!.n;
  if (needs && !waitingReply) parts.push(`${plural(needs, "message")} from the last three days want an answer.`);

  const approvals = get<{ n: number }>("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'")!.n;
  const drafts = get<{ n: number }>("SELECT COUNT(*) AS n FROM drafts WHERE status = 'waiting'")!.n;
  if (approvals || drafts) { parts.push(`${approvals ? plural(approvals, "change") + " to approve" : ""}${approvals && drafts ? " and " : ""}${drafts ? plural(drafts, "draft") + " to look at" : ""}.`); short.push(`${approvals + drafts} waiting for you`); }

  const [dayStart, dayEnd] = dayBounds(now, tz);
  const reminders = all<{ text: string }>("SELECT text FROM reminders WHERE status = 'waiting' AND due_at >= ? AND due_at < ? ORDER BY due_at LIMIT 5", dayStart.toISOString(), dayEnd.toISOString());
  if (reminders.length) parts.push(`Reminders today: ${reminders.map((r) => r.text).join("; ")}.`);

  // Money: the outlook when a bank is linked (worked out by code in outlook.ts), else the budget pace as before.
  const money = moneySections(now, f, tz);
  parts.push(...money.parts);
  short.push(...money.short);

  const pendingShifts = get<{ n: number }>("SELECT COUNT(*) AS n FROM shifts WHERE status = 'pending'")!.n;
  if (pendingShifts) parts.push(`${plural(pendingShifts, "shift")} to confirm in Budget.`);

  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, weekday: "long", month: "long", day: "numeric" }).format(now);
  if (parts.length === 0) parts.push("Nothing needs you this morning.");
  return { kind: "morning", title: `Good morning. ${day}`, text: parts.join("\n"), short: short.length ? short.join(", ") : "Nothing needs you this morning." };
}

// ---- the money sections of the brief -------------------------------------------------------------------------------------

const DOW = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
const dayWord = (date: string, today: string) => {
  const d = Math.round((Date.parse(`${date}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000);
  return d === 0 ? "today" : d === 1 ? "tomorrow" : DOW[new Date(`${date}T12:00:00Z`).getUTCDay()]!;
};
interface LastOutlook { status: Status; low: number; lowDate: string; day: string }

/**
 * Outlook, Upcoming, Spending guidance, Savings and Changes. A section with nothing to say is left out, and an outlook
 * that has not changed since yesterday's brief gets one line instead of three.
 */
export function moneySections(now: Date, f: ReturnType<typeof buildFinance>, tz: string): { parts: string[]; short: string[] } {
  const parts: string[] = [];
  const short: string[] = [];
  const today = localParts(now, tz).date;
  let o: OutlookResult | null = null;
  try { o = getOutlook(now); } catch (err) { console.warn("[brief] outlook skipped:", err instanceof Error ? err.message : err); }

  if (!o || !o.available) {
    // No bank linked: the budget view, as before.
    const soon = f.upcoming.filter((u) => u.days <= 3);
    if (soon.length) { parts.push(`Charges in the next three days: ${soon.slice(0, 4).map((u) => `${u.name} ${usd(u.amount)} ${u.days === 0 ? "today" : u.days === 1 ? "tomorrow" : `in ${u.days} days`}`).join("; ")}.`); short.push(`${usd(soon.reduce((n, u) => n + u.amount, 0))} due soon`); }
    try {
      const m = buildMoney(now, f);
      if (m.pace) parts.push(m.pace.remaining >= 0 ? `Safe to spend: about ${usd(m.pace.perDay)} a day for the rest of the month.` : `You are ${usd(m.pace.remaining)} over your free money this month.`);
    } catch { /* money is optional */ }
    const pay = getPayConfig();
    if (pay) {
      const next = paydaysBetween(pay, today, localParts(new Date(now.getTime() + 14 * 86_400_000), tz).date)[0];
      if (next) { const days = Math.round((Date.parse(`${next}T12:00:00Z`) - Date.parse(`${today}T12:00:00Z`)) / 86_400_000); parts.push(days === 0 ? "Payday is today." : `Payday is ${days === 1 ? "tomorrow" : `in ${days} days`}.`); if (days <= 1) short.push("payday"); }
    }
    return { parts, short };
  }

  let last: LastOutlook | null = null;
  try { last = JSON.parse(kvGet("brief-outlook-last") ?? "null") as LastOutlook | null; } catch { last = null; }
  const unchanged = !!last && last.day !== today && last.status === o.status && !outlookChange(o, last);
  const calm = o.status === "comfortable" || o.status === "stable";

  // Outlook
  if (unchanged && calm) parts.push(`Outlook: ${o.label}, as before. About ${fmt0(o.safeToday)} is free to spend today.`);
  else parts.push(`Outlook: ${o.label}. ${o.headline}${o.confidence === "low" ? " (Low confidence: " + o.confidenceWhy[0] + ")" : ""}`);
  if (!calm) short.push(`outlook ${o.label.toLowerCase()}`);
  if (o.nextPay && o.nextPay.date <= plusDays(today, 1)) { parts.push(o.nextPay.date === today ? "Payday is today." : "Payday is tomorrow."); short.push("payday"); }

  // Upcoming obligations: the next seven days, with the account each comes from.
  const week = o.obligations.filter((x) => x.kind !== "savings" && x.date <= plusDays(today, 6));
  if (week.length) {
    parts.push(`Due this week: ${week.slice(0, 5).map((x) => `${x.name} ${fmt(x.amount)} ${dayWord(x.date, today)}${x.accountLabel ? ` (${x.kind === "card-payment" ? "from " : ""}${x.accountLabel}${x.basis === "predicted" || x.basis === "assumed" ? ", estimated" : ""})` : ""}`).join("; ")}${week.length > 5 ? `; and ${week.length - 5} more` : ""}.`);
    const soonTotal = week.filter((x) => x.date <= plusDays(today, 3)).reduce((n, x) => n + x.amount, 0);
    if (soonTotal > 0) short.push(`${fmt0(soonTotal)} due soon`);
  }

  // Spending guidance: only when there is something to act on.
  if (!calm || (o.window && !o.window.now)) parts.push(`Spending: ${o.recommendation}`);

  // Savings progress: when a goal is behind, or a set-aside is coming in the next two days.
  const open = f.goals.filter((g) => g.status !== "reached");
  const setAsideSoon = o.obligations.find((x) => x.kind === "savings" && x.date <= plusDays(today, 2));
  const behind = open.filter((g) => g.status === "short");
  if (behind.length || setAsideSoon) {
    const bits: string[] = [];
    if (setAsideSoon) bits.push(`${fmt(setAsideSoon.amount)} to set aside ${dayWord(setAsideSoon.date, today)}`);
    if (behind.length) bits.push(`behind plan: ${behind.map((g) => g.name).join(", ")}`);
    parts.push(`Savings: ${bits.join("; ")}.`);
  }

  // Important changes since the last brief.
  const changes: string[] = [];
  const moved = outlookChange(o, last);
  if (moved) changes.push(moved);
  if (o.impact) changes.push(o.impact);
  const g = googleStatus();
  if (g.status === "reconnect" || g.status === "missing-scope") changes.push(`Google: ${g.label.toLowerCase()}. Run npm run auth on the server.`);
  const bankErr = get<{ institution: string }>("SELECT institution FROM bank_items WHERE error IS NOT NULL LIMIT 1");
  if (bankErr) changes.push(`${bankErr.institution} needs you to sign in again, so balances may be out of date.`);
  if (changes.length) parts.push(`Changes: ${changes.join(" ")}`);

  if (!last || last.day !== today) kvSet("brief-outlook-last", JSON.stringify({ status: o.status, low: o.low.balance, lowDate: o.low.date, day: today } satisfies LastOutlook));
  return { parts, short };
}

// ---- weekly money review ---------------------------------------------------------------------------------------------------

const spendBetween = (from: string, to: string) => {
  const skip = [...NON_SPEND];
  return all<{ category: string; total: number }>(
    `SELECT t.category AS category, ROUND(SUM(t.amount), 2) AS total FROM transactions t JOIN bank_accounts a ON a.id = t.account_id
     WHERE a.tracked = 1 AND t.date >= ? AND t.date < ? AND t.category NOT IN (${skip.map(() => "?").join(",")}) GROUP BY t.category ORDER BY total DESC`, from, to, ...skip);
};

export function buildWeekly(now = new Date()): Brief {
  const tz = getPrefs().tz;
  const end = localParts(now, tz).date;                                     // exclusive: through yesterday
  const add = (ymd: string, n: number) => new Date(Date.parse(`${ymd}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);
  const start = add(end, -7), prevStart = add(end, -14);
  const thisWeek = spendBetween(start, end), lastWeek = spendBetween(prevStart, start);
  const sum = (r: { total: number }[]) => round2(r.filter((x) => x.total > 0).reduce((n, x) => n + x.total, 0));
  const a = sum(thisWeek), b = sum(lastWeek);
  const parts: string[] = [];
  if (a === 0 && b === 0) parts.push("No card spending was recorded this week.");
  else {
    const diff = round2(a - b);
    parts.push(`You spent ${usd(a)} this week${b > 0 ? `, ${diff === 0 ? "the same as" : `${usd(diff)} ${diff > 0 ? "more" : "less"} than`} last week (${usd(b)})` : ""}.`);
    const top = thisWeek.filter((x) => x.total > 0).slice(0, 3);
    if (top.length) parts.push(`Biggest: ${top.map((x) => `${x.category} ${usd(x.total)}`).join(", ")}.`);
  }
  const f = buildFinance(now);
  try {
    const m = buildMoney(now, f);
    const hot = m.lines.filter((l) => l.planned > 0 && l.spent / l.planned >= 0.85).sort((x, y) => y.spent / y.planned - x.spent / x.planned).slice(0, 3);
    if (hot.length) parts.push(`Budget lines close to or past their limit this month: ${hot.map((l) => `${l.name} ${usd(l.spent)} of ${usd(l.planned)}`).join("; ")}.`);
    if (m.pace) parts.push(m.pace.remaining >= 0 ? `Free money left this month: ${usd(m.pace.remaining)}, about ${usd(m.pace.perDay)} a day.` : `You are ${usd(m.pace.remaining)} over free money this month.`);
  } catch { /* optional */ }
  try {
    const o = getOutlook(now);
    if (o.available) {
      const next7 = o.horizons.find((h) => h.key === "7")!;
      parts.push(`Outlook: ${o.label}. Next 7 days: ${fmt(next7.obligations)} of payments${next7.income ? ` and ${fmt(next7.income)} of pay` : ""}; lowest chequing ${fmt(next7.lowest)} on ${niceDate(next7.lowestDate)}.`);
    }
  } catch { /* optional */ }
  const goals = f.goals.filter((g) => g.status !== "reached");
  if (goals.length) { const s = goals.filter((g) => g.status === "short"); parts.push(s.length ? `Goals behind plan: ${s.map((g) => g.name).join(", ")}.` : `${plural(goals.length, "goal")} on track.`); }
  const hours = get<{ h: number | null }>("SELECT ROUND(SUM((julianday(end_at) - julianday(start_at)) * 24), 1) AS h FROM shifts WHERE status = 'confirmed' AND end_at IS NOT NULL AND start_at >= ?", new Date(now.getTime() - 7 * 86_400_000).toISOString());
  if (hours?.h) parts.push(`Hours worked in the last 7 days: ${hours.h}.`);
  return { kind: "weekly", title: "Your week in money", text: parts.join("\n"), short: parts[0]!.slice(0, 120) };
}

// ---- storing and sending --------------------------------------------------------------------------------------------------

export interface BriefRow { id: number; kind: "morning" | "weekly"; day: string; ts: string; title: string; text: string }
export const recentBriefs = (limit = 6) => all<BriefRow>("SELECT * FROM briefs ORDER BY id DESC LIMIT ?", limit);

/** Saves a brief (one per kind per day) and notifies once. Returns false if one was already made today. */
export async function publish(b: Brief, day: string): Promise<boolean> {
  const r = run("INSERT OR IGNORE INTO briefs (kind, day, ts, title, text) VALUES (?, ?, ?, ?, ?)", b.kind, day, nowIso(), b.title, b.text);
  if (!r.changes) return false;
  run("DELETE FROM briefs WHERE id NOT IN (SELECT id FROM briefs ORDER BY id DESC LIMIT 40)");
  logActivity({ kind: "system", job: "brief", summary: `Wrote your ${b.kind === "morning" ? "morning brief" : "weekly money review"}` });
  try { await raise({ kind: "system", level: "notify", tab: b.kind === "weekly" ? "budget" : "today", title: b.title, body: b.short.slice(0, 300), why: b.kind === "morning" ? "Your morning brief." : "Your weekly money review." }); }
  catch (err) { console.warn("[brief] could not notify:", err instanceof Error ? err.message : err); }
  return true;
}

/** Runs about once a minute. Makes each brief once, at or after its time, on its day. */
export async function runBriefs(mailbox: Mailbox | null, now = new Date()): Promise<string[]> {
  const prefs = getBriefPrefs(), here = localParts(now), made: string[] = [];
  if (prefs.morning.on && here.hm >= prefs.morning.time && here.hm < "12:00" && await publish(await buildMorning(mailbox, now), here.date)) made.push("morning");
  if (prefs.weekly.on && here.dow === prefs.weekly.day && here.hm >= prefs.weekly.time && await publish(buildWeekly(now), here.date)) made.push("weekly");
  return made;
}

/** The "make it now" button. Replaces today's brief of that kind. */
export async function makeNow(kind: "morning" | "weekly", mailbox: Mailbox | null, now = new Date()) {
  const day = localParts(now).date;
  run("DELETE FROM briefs WHERE kind = ? AND day = ?", kind, day);
  await publish(kind === "morning" ? await buildMorning(mailbox, now) : buildWeekly(now), day);
}

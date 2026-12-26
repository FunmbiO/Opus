import { kvGet, kvSet, nowIso } from "./db.js";
import { addDays, deposits, depositFor, getPayConfig } from "./pay.js";
import { getPrefs, raise } from "./notifications.js";
import { closeStale, describePayDay, expectedFor, getWork, lagDays, localDate, netRatio, periodForPayday, periods, type Expected, type Period } from "./work.js";
import { askForPassword, listStubs, scanPaystubs, type Stub } from "./paystubs.js";
import type { Mailbox } from "./gmail.js";
import type { LLM } from "./llm.js";

/**
 * Does the paycheque match the hours? Three questions, asked in order:
 *   1. Your confirmed shifts, at your rate, with overtime: what should the paystub say?
 *   2. What does the paystub actually say? (hours, gross)
 *   3. Did the bank get what the paystub says it would? (net)
 * Opus tells you the gap and shows the working. It does not accuse anyone: a gap can be a missed shift, a late
 * correction, a bonus or a deduction, and only you know which.
 */

const usd = (n: number) => `$${Math.abs(n).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const hrs = (h: number) => `${(Math.round(h * 100) / 100).toString()}h`;
const nice = (ymd: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${ymd}T00:00:00Z`));

export type Verdict = "match" | "under" | "over" | "unchecked";
export interface Check {
  stubId: string; payDate: string; period: Period; rate: number | null; rateSource: "you" | "paystub" | null;
  expected: Expected; stub: { hours: number | null; gross: number; net: number; rate: number | null };
  hoursDiff: number | null; grossDiff: number | null;
  verdict: Verdict; summary: string; reasons: string[];
  deposit: { amount: number; date: string } | null; depositDiff: number | null;
}

const HOURS_TOL = 0.25;
const grossTol = (expected: number) => Math.max(5, expected * 0.01);

/** What a paystub says next to what your own hours say. */
export function checkStub(stub: Stub, now = new Date(), tz = getPrefs().tz): Check {
  const cfg = getWork();
  const pc = getPayConfig();
  const lag = lagDays(cfg).days;
  const period: Period = stub.period_start && stub.period_end
    ? { start: stub.period_start, end: stub.period_end, payday: stub.pay_date }
    : periodForPayday(stub.pay_date, pc?.everyDays ?? 14, lag);
  const rateUsed = cfg.rate ?? stub.rate ?? null;
  const expected = expectedFor(period, tz, { ...cfg, rate: rateUsed });
  const reasons: string[] = [];

  const hoursDiff = stub.hours === null ? null : Math.round((stub.hours - expected.hours) * 100) / 100;
  const grossDiff = expected.gross === null ? null : Math.round((stub.gross - expected.gross) * 100) / 100;

  let verdict: Verdict;
  let summary: string;
  const range = `${nice(period.start)} to ${nice(period.end)}`;
  if (expected.shifts === 0 && expected.pendingShifts === 0) {
    verdict = "unchecked";
    summary = `Paystub for ${range}: ${usd(stub.gross)} gross, ${usd(stub.net)} net. I had no shifts recorded for that period, so I cannot check it.`;
  } else if (grossDiff === null) {
    verdict = "unchecked";
    summary = `Paystub for ${range}: ${usd(stub.gross)} gross. Set your hourly rate so I can check it against your ${hrs(expected.hours)}.`;
  } else {
    const hoursOff = hoursDiff !== null && Math.abs(hoursDiff) > HOURS_TOL;
    const grossOff = Math.abs(grossDiff) > grossTol(expected.gross!);
    verdict = !hoursOff && !grossOff ? "match" : grossDiff < 0 || (hoursDiff !== null && hoursDiff < 0 && grossDiff === 0) ? "under" : "over";
    if (hoursOff) reasons.push(`The paystub pays ${hrs(stub.hours!)}; you confirmed ${hrs(expected.hours)} (${hrs(Math.abs(hoursDiff!))} ${hoursDiff! < 0 ? "fewer" : "more"}).`);
    if (cfg.rate !== null && stub.rate !== null && Math.abs(stub.rate - cfg.rate) > 0.005) reasons.push(`The paystub's rate is ${usd(stub.rate)} an hour; yours is ${usd(cfg.rate)}.`);
    if (expected.overtime > 0) reasons.push(`Your hours include ${hrs(expected.overtime)} of overtime at ${cfg.otMult}×.`);
    for (const d of expected.days) reasons.push(`You said ${nice(d.date)} pays ${describePayDay(d, rateUsed)}, which is counted here.`);
    if (expected.pendingHours > 0) reasons.push(`${hrs(expected.pendingHours)} more are still waiting for you to confirm, so they are not counted here.`);
    summary = verdict === "match"
      ? `Paystub for ${range} matches your hours: ${hrs(expected.hours)}, ${usd(stub.gross)} gross, ${usd(stub.net)} net.`
      : `Paystub for ${range} is ${usd(grossDiff)} ${verdict === "under" ? "less" : "more"} than your hours come to. It pays ${usd(stub.gross)} gross; ${hrs(expected.hours)} should be about ${usd(expected.gross!)}.`;
  }

  const dep = depositFor(stub.pay_date, null, deposits(60, now));
  const deposit = dep ? { amount: dep.amount, date: dep.date } : null;
  const depositDiff = deposit ? Math.round((deposit.amount - stub.net) * 100) / 100 : null;
  return { stubId: stub.id, payDate: stub.pay_date, period, rate: rateUsed, rateSource: cfg.rate !== null ? "you" : stub.rate !== null ? "paystub" : null, expected, stub: { hours: stub.hours, gross: stub.gross, net: stub.net, rate: stub.rate }, hoursDiff, grossDiff, verdict, summary, reasons, deposit, depositDiff };
}

/** About what lands in the bank for a period, before the paystub exists: gross scaled by your usual take-home share. */
export function estimateNet(gross: number | null): { net: number; ratio: number } | null {
  const ratio = netRatio();
  return gross === null || ratio === null ? null : { net: Math.round(gross * ratio * 100) / 100, ratio };
}

/** The state of the pay period you are in, for the dashboard and for Ask. */
export function outlookNow(now = new Date(), tz = getPrefs().tz) {
  const p = periods(now, tz);
  if (!p) return null;
  const expected = expectedFor(p.current, tz);
  return { period: p.current, expected, estimate: estimateNet(expected.gross) };
}

const once = (key: string) => { if (kvGet(`work-evt:${key}`)) return false; kvSet(`work-evt:${key}`, nowIso()); return true; };

/** Raises what a new paystub, and the deposit that follows it, mean. Each is told once. */
export async function reportStub(stub: Stub, now = new Date()) {
  const c = checkStub(stub, now);
  if (once(`stub:${stub.id}`)) {
    await raise({ kind: "money", tab: "budget", title: "Opus", body: c.summary + (c.reasons.length && c.verdict !== "match" ? ` ${c.reasons[0]}` : ""),
      level: c.verdict === "under" || c.verdict === "over" ? "notify" : "quiet",
      why: c.verdict === "match" ? "Your paystub agrees with your hours." : c.verdict === "unchecked" ? "Opus could not compare it with your hours." : "Your paystub and your hours do not agree." });
  }
  await reportDeposit(c);
}

async function reportDeposit(c: Check) {
  if (!c.deposit || c.depositDiff === null) return;
  if (Math.abs(c.depositDiff) <= 1) { once(`dep:${c.stubId}`); return; } // the bank agrees with the stub; nothing to say
  if (!once(`dep:${c.stubId}`)) return;
  await raise({ kind: "money", tab: "budget", title: "Opus", level: "notify",
    body: `The deposit on ${nice(c.deposit.date)} was ${usd(c.depositDiff)} ${c.depositDiff < 0 ? "less" : "more"} than your paystub's net of ${usd(c.stub.net)}. The bank received ${usd(c.deposit.amount)}.`,
    why: "The money in your account is not what your paystub says was sent." });
}

const SCAN_EVERY_MS = 3 * 3_600_000;

/** Everything that runs on a timer: forgotten shifts, new paystubs, deposits that arrived since. */
export async function watchWork(mailbox: Mailbox | null, llm: LLM, opts: { force?: boolean } = {}, now = new Date()) {
  await closeStale(now);

  if (mailbox && (opts.force || !kvGet("stub-last-scan") || now.getTime() - Date.parse(kvGet("stub-last-scan")!) >= SCAN_EVERY_MS)) {
    const r = await scanPaystubs(mailbox, llm, now);
    if (r.needsPassword) await askForPassword(false);
    if (r.wrongPassword) await askForPassword(true);
    for (const s of r.added) await reportStub(s, now);
  }

  // A deposit that lands a day or two after its paystub.
  const cutoff = addDays(localDate(now, getPrefs().tz), -45);
  for (const s of listStubs(6).filter((x) => x.pay_date >= cutoff)) if (!kvGet(`work-evt:dep:${s.id}`)) await reportDeposit(checkStub(s, now));
}

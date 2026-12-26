import { all } from "./db.js";
import { getPrefs } from "./notifications.js";
import { describePayDay, getWork, hoursOf, lagDays, lastPhoneEvent, localDate, payDays, rateNow, trackerSet, TRACKER_USER, type ShiftRow } from "./work.js";
import { hasStubPassword, lastScan, listStubs } from "./paystubs.js";
import { checkStub, outlookNow } from "./workcheck.js";
import { netRatio } from "./work.js";

const hm = (iso: string, tz: string) => new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(new Date(iso));

/** Everything the Hours and pay panel shows. Never contains the paystub password or the phone key. */
export function buildWork(now = new Date()) {
  const tz = getPrefs().tz;
  const cfg = getWork();
  const rate = rateNow(cfg);
  const lag = lagDays(cfg);
  const row = (s: ShiftRow) => ({ id: s.id, date: localDate(s.start_at, tz), from: hm(s.start_at, tz), to: s.end_at ? hm(s.end_at, tz) : null, hours: Math.round(hoursOf(s) * 100) / 100, edited: s.edited === 1, source: s.source });
  const open = all<ShiftRow>("SELECT * FROM shifts WHERE status = 'open' ORDER BY start_at DESC LIMIT 1")[0];
  const since = new Date(now.getTime() - 21 * 86_400_000).toISOString();
  const outlook = outlookNow(now, tz);
  return {
    place: cfg.place, rate: rate.rate, rateSource: rate.source, otAfter: cfg.otAfter, otMult: cfg.otMult,
    lagDays: lag.days, lagSource: lag.source, roundMin: cfg.roundMin, stubFrom: cfg.stubFrom,
    tracker: { set: trackerSet(), user: TRACKER_USER, lastEventAt: lastPhoneEvent() },
    stubPassword: hasStubPassword(), lastScan: lastScan(),
    open: open ? { id: open.id, since: open.start_at, date: localDate(open.start_at, tz), from: hm(open.start_at, tz) } : null,
    pending: all<ShiftRow>("SELECT * FROM shifts WHERE status = 'pending' ORDER BY start_at DESC LIMIT 20").map((s) => ({ ...row(s), forgotten: s.end_at === null })),
    recent: all<ShiftRow>("SELECT * FROM shifts WHERE status = 'confirmed' AND start_at >= ? ORDER BY start_at DESC LIMIT 40", since).map(row),
    current: outlook ? { period: outlook.period, expected: outlook.expected, estimatedNet: outlook.estimate?.net ?? null } : null,
    days: payDays(localDate(since, tz)).map((d) => ({ date: d.date, pays: describePayDay(d, rate.rate), note: d.note })),
    netShare: netRatio(),
    stubs: listStubs(4).map((s) => { const c = checkStub(s, now, tz); return { id: s.id, payDate: s.pay_date, period: c.period, hours: s.hours, gross: s.gross, net: s.net, expectedHours: c.expected.hours, expectedGross: c.expected.gross, verdict: c.verdict, summary: c.summary, reasons: c.reasons, deposit: c.deposit, depositDiff: c.depositDiff }; }),
  };
}
export type WorkState = ReturnType<typeof buildWork>;

const usd = (n: number | null) => (n === null ? "unknown" : `$${n.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`);
/** Plain text for Opus in chat: what the hours add up to and how the last paystubs compared. */
export function workSummary(now = new Date()): string {
  const w = buildWork(now);
  const lines: string[] = [];
  if (!w.tracker.set) lines.push("Hours tracking is not set up yet (OwnTracks key not made). Hours below come only from shifts typed in by hand.");
  if (w.open) lines.push(`Currently at ${w.place} since ${w.open.from}.`);
  if (w.pending.length) lines.push(`${w.pending.length} shift${w.pending.length === 1 ? "" : "s"} waiting for the user to confirm: ${w.pending.map((p) => `[#${p.id}] ${p.date} ${p.from}${p.to ? `-${p.to}` : " (no end)"}`).join(", ")}. They are not counted yet.`);
  if (w.current) {
    const e = w.current.expected;
    lines.push(`Current pay period ${w.current.period.start} to ${w.current.period.end}, payday ${w.current.period.payday}: ${e.hours}h confirmed (${e.overtime}h overtime), rate ${usd(w.rate)}, gross ${usd(e.gross)}${w.current.estimatedNet !== null ? `, about ${usd(w.current.estimatedNet)} after tax (estimated from earlier paystubs)` : ""}.${e.pendingHours ? ` Another ${e.pendingHours}h unconfirmed.` : ""}`);
    for (const d of e.days) lines.push(`${d.date} pays ${describePayDay(d, w.rate)}${d.note ? ` (${d.note})` : ""}: ${d.hours}h confirmed that day, already in the gross above.`);
  } else lines.push("No pay schedule is known yet, so pay periods cannot be worked out.");
  if (w.recent.length) lines.push(`Confirmed shifts, newest first: ${w.recent.slice(0, 15).map((s) => `[#${s.id}] ${s.date} ${s.from}-${s.to} ${s.hours}h`).join("; ")}.`);
  for (const s of w.stubs) lines.push(`Paystub ${s.payDate}: ${s.summary}${s.reasons.length && s.verdict !== "match" ? ` ${s.reasons.join(" ")}` : ""}${s.deposit ? ` Bank deposit ${usd(s.deposit.amount)} on ${s.deposit.date}.` : ""}`);
  if (!w.stubs.length) lines.push(w.stubPassword ? "No paystubs read yet." : "No paystubs read yet; the paystub password has not been saved.");
  return lines.join("\n");
}

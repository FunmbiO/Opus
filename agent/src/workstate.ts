import { all } from "./db.js";
import { getPrefs } from "./notifications.js";
import { getWork, hoursOf, lagDays, lastPhoneEvent, localDate, rateNow, trackerSet, TRACKER_USER, type ShiftRow } from "./work.js";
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
    netShare: netRatio(),
    stubs: listStubs(4).map((s) => { const c = checkStub(s, now, tz); return { id: s.id, payDate: s.pay_date, period: c.period, hours: s.hours, gross: s.gross, net: s.net, expectedHours: c.expected.hours, expectedGross: c.expected.gross, verdict: c.verdict, summary: c.summary, reasons: c.reasons, deposit: c.deposit, depositDiff: c.depositDiff }; }),
  };
}
export type WorkState = ReturnType<typeof buildWork>;

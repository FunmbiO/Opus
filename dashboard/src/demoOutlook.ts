import type { Outlook, OutlookData, OutlookFlow, OutlookStatus, Simulation } from "./types";

/**
 * A sample outlook for the public preview, built from the sample accounts (Chequing •••• 0377, Visa •••• 4821,
 * Savings •••• 5518). It follows the same rules as the agent's calculation in a simplified form, so the card and the
 * purchase test behave sensibly. The live app always uses the agent's figures, never this file.
 */

const DAY = 86_400_000;
const iso = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const LABEL: Record<OutlookStatus, string> = { comfortable: "Comfortable", stable: "Stable", tightening: "Tightening", tight: "Tight", at_risk: "At risk" };
const $ = (c: number) => `$${Math.floor(Math.abs(c) / 100).toLocaleString("en-CA")}`;
const nice = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" });

const START = 145_340, MIN = 30_000, DAILY = 3_400, PAY = 120_000;

function flows(today: Date): OutlookFlow[] {
  const at = (n: number) => iso(new Date(today.getTime() + n * DAY));
  const f = (n: number, name: string, amount: number, kind: OutlookFlow["kind"], label: string | null, basis: string, note?: string): OutlookFlow =>
    ({ date: at(n), name, amount, kind, accountId: label, accountLabel: label, basis, committed: kind !== "savings", note });
  const out: OutlookFlow[] = [];
  for (let k = 9; k < 90; k += 14) out.push(f(k, "Pay", -PAY, "income", "Chequing •••• 0377", "schedule"));
  for (let m = 0; m < 3; m++) {
    out.push(f(4 + m * 30, "Netflix", 2_099, "subscription", "Visa •••• 4821", "confirmed"));
    out.push(f(2 + m * 30, "Fido", 6_250, "bill", "Chequing •••• 0377", "confirmed"));
    out.push(f(16 + m * 30, "Spotify", 1_199, "subscription", "Visa •••• 4821", "historical"));
    out.push(f(9 + m * 30, "Set aside for savings", 15_000, "savings", "Chequing •••• 0377", "you"));
  }
  out.push(f(12, "Visa •••• 4821 payment", 81_240, "card-payment", "Chequing •••• 0377", "history", "full balance owed; due date estimated from past payments"));
  return out.filter((x) => x.date <= at(89)).sort((a, b) => a.date.localeCompare(b.date));
}

function series(fl: OutlookFlow[], today: Date, extra: { amount: number; day: number } | null) {
  const exp: number[] = [], com: number[] = [];
  let e = START, c = START;
  for (let k = 0; k < 90; k++) {
    const d = iso(new Date(today.getTime() + k * DAY));
    for (const x of fl) if (x.date === d) { e -= x.amount; if (x.committed) c -= x.amount; }
    if (extra && extra.day === k) { e -= extra.amount; c -= extra.amount; }
    e -= DAILY;
    exp.push(e); com.push(c);
  }
  return { exp, com };
}
const lowest = (xs: number[], a: number, b: number) => { let v = Infinity, at = a; for (let k = a; k <= b; k++) if (xs[k]! < v) { v = xs[k]!; at = k; } return { v, at }; };

function statusOf(exp: number[], com: number[]): OutlookStatus {
  if (lowest(com, 0, 29).v < 0 || lowest(exp, 0, 6).v < 0) return "at_risk";
  if (lowest(exp, 0, 13).v < MIN) return "tight";
  if (lowest(exp, 0, 29).v < MIN) return "tightening";
  return lowest(exp, 0, 29).v - MIN < Math.max(20_000, 14 * DAILY) ? "stable" : "comfortable";
}

export function demoOutlook(now = new Date()): Outlook {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const at = (n: number) => iso(new Date(today.getTime() + n * DAY));
  const fl = flows(today);
  const { exp, com } = series(fl, today, null);
  const status = statusOf(exp, com);
  const low = lowest(exp, 0, 29);
  const cap = (k: number) => Math.max(0, lowest(exp, k, k + 29).v - MIN);
  const caps = Array.from({ length: 31 }, (_, k) => cap(k));
  const best = Math.max(...caps);
  const start = caps.findIndex((c) => c >= best * 0.85);
  let end = start; while (end + 1 < caps.length && caps[end + 1]! >= best * 0.85) end++;
  const before = fl.filter((x) => x.kind !== "income" && x.kind !== "savings" && x.date < at(9)).reduce((n, x) => n + x.amount, 0);
  const h = (key: string, label: string, a: number, b: number) => {
    const inside = fl.filter((x) => x.date >= at(a) && x.date <= at(b));
    const lo = lowest(exp, a, b);
    return { key, label, from: at(a), to: at(b), income: -inside.filter((x) => x.kind === "income").reduce((n, x) => n + x.amount, 0), obligations: inside.filter((x) => x.kind !== "income" && x.kind !== "savings").reduce((n, x) => n + x.amount, 0), savings: inside.filter((x) => x.kind === "savings").reduce((n, x) => n + x.amount, 0), everyday: (b - a + 1) * DAILY, endBalance: exp[b]!, lowest: lo.v, lowestDate: at(lo.at) };
  };
  const o: OutlookData = {
    available: true, today: at(0), status, label: LABEL[status],
    headline: status === "comfortable" ? `You have room. About ${$(caps[0]!)} is free to spend today without dipping below your minimum in the next month.` : status === "stable" ? `On track, with a modest cushion. About ${$(caps[0]!)} is free to spend today.` : `Things get tighter around ${nice(at(low.at))}. About ${$(caps[0]!)} is free to spend today.`,
    reasons: [
      `$${(before / 100).toFixed(2)} is due before your next pay on ${nice(at(9))} (Fido, Netflix).`,
      `Lowest projected chequing balance in the next 30 days: $${(low.v / 100).toLocaleString("en-CA", { minimumFractionDigits: 2 })} on ${nice(at(low.at))}.`,
      `Visa •••• 4821: $812.40 owed. Opus estimates it is paid in full on ${nice(at(12))} from past payments.`,
    ],
    confidence: "medium", confidenceWhy: ["A card due date is estimated from past payments."], lastSync: new Date(now.getTime() - 240_000).toISOString(),
    cashNow: START, minBalance: MIN, minBalanceSet: true, safeToday: caps[0]!,
    nextPay: { date: at(9), amount: PAY, balanceAfter: exp[9]!, capacityAfter: cap(9) },
    paydays: fl.filter((x) => x.kind === "income").map((x) => ({ date: x.date, amount: -x.amount, accountLabel: x.accountLabel })),
    low: { date: at(low.at), balance: low.v, belowMin: low.v < MIN },
    window: best > 0 ? { start: at(start), end: at(end), capacity: caps[start]!, why: start === 0 ? "Now is as good as it gets in the next month." : `After your pay on ${nice(at([9, 23, 37].filter((p) => p <= start).pop() ?? 9))}.`, now: start === 0 } : null,
    obligations: fl.filter((x) => x.kind !== "income" && x.date <= at(29)),
    beforeNextPay: before,
    horizons: [h("7", "Next 7 days", 0, 6), h("14", "Next 14 days", 0, 13), h("30", "Next 30 days", 0, 29), h("90", "Next 90 days", 0, 89)],
    accounts: [
      { id: "a2", label: "Chequing •••• 0377", kind: "chequing", balance: START, limit: null, availableCredit: null, asOf: null, nextPayment: fl.find((x) => x.accountLabel === "Chequing •••• 0377" && x.kind !== "income" && x.kind !== "savings") ?? null, projectedLow: null, projectedLowDate: null },
      { id: "a3", label: "Savings •••• 5518", kind: "savings", balance: 230_000, limit: null, availableCredit: null, asOf: null, nextPayment: null, projectedLow: null, projectedLowDate: null },
      { id: "a1", label: "Visa •••• 4821", kind: "credit", balance: 81_240, limit: 300_000, availableCredit: 218_760, asOf: null, nextPayment: fl.find((x) => x.kind === "card-payment") ?? null, projectedLow: null, projectedLowDate: null },
    ],
    dailySpend: DAILY, impact: null,
    recommendation: start > 0 ? `Larger purchases fit best after your pay on ${nice(at([9, 23, 37].filter((p) => p <= start).pop() ?? 9))}.` : "Nothing needs doing. Larger purchases fit now if you want them.",
    series: exp.map((e, k) => ({ date: at(k), expected: e, committed: com[k]! })),
  };
  return o;
}

/** The outlook line of the sample morning brief, from the same sample figures. */
export function demoBriefOutlook(now = new Date()): string {
  const o = demoOutlook(now);
  return o.available ? `Outlook: ${o.label}. ${o.headline}` : "";
}

/** The purchase test for the preview, on the sample figures. */
export function demoSimulate(o: OutlookData, b: { amount: number; date: string; accountId: string }, now = new Date()): Simulation {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const amount = Math.round(b.amount * 100);
  const credit = b.accountId === "a1";
  const dayOf = (d: string) => Math.max(0, Math.round((new Date(`${d}T00:00:00`).getTime() - today.getTime()) / DAY));
  const k = credit ? Math.max(12, dayOf(b.date)) : dayOf(b.date);
  const fl = flows(today);
  const base = series(fl, today, null), after = series(fl, today, { amount, day: k });
  const lb = lowest(base.exp, 0, 29), la = lowest(after.exp, 0, 29);
  const ok = la.v >= MIN && statusOf(after.exp, after.com) !== "at_risk";
  let better: string | null = null;
  if (!ok && !credit) for (let d = k + 1; d <= k + 45 && d < 60; d++) { const t = series(fl, today, { amount, day: d }); if (lowest(t.exp, 0, 29).v >= MIN) { better = iso(new Date(today.getTime() + d * DAY)); break; } }
  const at = (n: number) => iso(new Date(today.getTime() + n * DAY));
  return {
    ok: true, amount, date: b.date, account: o.accounts.find((x) => x.id === b.accountId)?.label ?? null, onCredit: credit,
    before: { status: o.status, low: lb.v, lowDate: at(lb.at), safe: o.safeToday },
    after: { status: statusOf(after.exp, after.com), low: la.v, lowDate: at(la.at), safe: Math.max(0, la.v - MIN) },
    staysAboveMin: ok,
    creditNote: credit ? (amount > 218_760 ? "That is more than the $2,187.60 of credit left on Visa •••• 4821; the card may decline it." : `Leaves $${((218_760 - amount) / 100).toFixed(2)} of credit on Visa •••• 4821. Credit is not spending money: it is paid back from chequing.`) : null,
    betterDate: better,
    goalNote: amount >= 15_000 ? `That is about ${Math.max(1, Math.round(amount / 15_000))} month${Math.round(amount / 15_000) > 1 ? "s" : ""} of what you set aside for savings.` : null,
    verdict: ok
      ? `Based on your balances and scheduled payments, chequing stays above your $300 minimum: the lowest point would be $${(la.v / 100).toFixed(2)} on ${nice(at(la.at))}.`
      : `This would take chequing to about $${(la.v / 100).toFixed(2)} on ${nice(at(la.at))}, below your $300 minimum.${better ? ` Waiting until ${nice(better)} keeps you above it.` : " No date in the next six weeks keeps you above it at your usual spending."}`,
    caveat: "Sample figures. In the live app this is worked out from your real balances.",
  };
}

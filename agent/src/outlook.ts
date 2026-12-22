/**
 * The financial outlook: the one place where Opus works out where your money is heading.
 *
 * Everything here is plain arithmetic on whole cents, with no model involved, so the same inputs always give the same
 * answer. The model only reads the result and puts it into words. The function is pure (no database, no clock), which
 * is what lets the scenario tests check it against figures worked out by hand.
 *
 * How money is counted, so nothing is counted twice:
 * - Spending money is the chequing (cash) accounts only. Savings is set aside. Available credit is never spending money.
 * - What you owe on a card today is paid from chequing on the card's due date (as an estimate when the bank does not
 *   give a statement). A card payment moves cash; it is not new spending.
 * - Anything charged from now on (subscriptions, typical day-to-day spending) is counted on the day it happens, even if
 *   it goes on a card. That is earlier than the cash really leaves, so the forecast errs on the cautious side, and it
 *   never appears again inside a later card payment because only today's balance owed is scheduled as a payment.
 * - Pay that is late is left out until it lands.
 */

import type { AccountBasis, AccountKind } from "./accounts.js";

export type Status = "comfortable" | "stable" | "tightening" | "tight" | "at_risk";
export const STATUS_LABEL: Record<Status, string> = { comfortable: "Comfortable", stable: "Stable", tightening: "Tightening", tight: "Tight", at_risk: "At risk" };
const RANK: Record<Status, number> = { comfortable: 0, stable: 1, tightening: 2, tight: 3, at_risk: 4 };
export const worse = (a: Status, b: Status) => RANK[a] > RANK[b];

export type Cents = number;
export const toCents = (dollars: number): Cents => Math.round(dollars * 100);
export const toDollars = (c: Cents) => Math.round(c) / 100;
export const fmt = (c: Cents) => `${c < 0 ? "-" : ""}$${(Math.abs(c) / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const fmt0 = (c: Cents) => `${c < 0 ? "-" : ""}$${Math.floor(Math.abs(c) / 100).toLocaleString("en-CA")}`;

// ---- dates (YYYY-MM-DD, calendar arithmetic in UTC so time zones and clock changes cannot shift a day) -------------
const ms = (s: string) => Date.parse(`${s}T00:00:00Z`);
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
export const plusDays = (s: string, n: number) => ymd(ms(s) + n * 86_400_000);
export const dayDiff = (a: string, b: string) => Math.round((ms(b) - ms(a)) / 86_400_000);
/** Same day of the month, n months on; the 31st becomes the last day of a shorter month. */
export function plusMonths(s: string, n: number, day = Number(s.slice(8, 10))): string {
  const y = Number(s.slice(0, 4)), m = Number(s.slice(5, 7)) - 1 + n;
  const yy = y + Math.floor(m / 12), mm = ((m % 12) + 12) % 12;
  const last = new Date(Date.UTC(yy, mm + 1, 0)).getUTCDate();
  return ymd(Date.UTC(yy, mm, Math.min(day, last)));
}
export const monthEndOf = (s: string) => ymd(Date.UTC(Number(s.slice(0, 4)), Number(s.slice(5, 7)), 0));
const nice = (s: string) => new Date(ms(s)).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric", timeZone: "UTC" });
export const niceDate = nice;

// ---- inputs ---------------------------------------------------------------------------------------------------
export interface OAccount {
  id: string; label: string; kind: AccountKind;
  /** Cash accounts: what you can use now (available, else current less pending). Cards: what you owe, pending included. */
  balance: Cents | null;
  limit: Cents | null;
  asOf: string | null;
}
export type FlowKind = "subscription" | "bill" | "card-payment" | "savings" | "income" | "purchase";
export interface Recurring { name: string; amount: Cents; next: string; cycle: string; accountId: string | null; basis: AccountBasis; kind: "subscription" | "bill" }
export interface CardPlan {
  accountId: string;
  /** Owed now, pending included. */
  owed: Cents;
  due: string | null;
  dueBasis: "you" | "history" | "assumed";
  payFromId: string | null;
  /** Set when you pay a fixed amount each month rather than the full balance. */
  fixedAmount: Cents | null;
  /** True when Opus has a real statement (it does not today: Plaid's statement data needs an extra product). */
  statement: boolean;
}
export interface Inputs {
  today: string;
  accounts: OAccount[];
  primaryId: string | null;
  pay: { dates: string[]; amount: Cents | null; accountId: string | null; late: string | null; source: "you" | "detected" } | null;
  recurring: Recurring[];
  cards: CardPlan[];
  savings: { name: string; amount: Cents; date: string }[];
  /** Typical everyday spending per day (excludes bills, subscriptions, transfers and one-off big purchases). */
  dailySpend: Cents;
  spendBasis: "history" | "budget" | "none";
  historyDays: number;
  /** A light week and a heavy week, per day, from your own last eight weeks. Null without enough history. */
  spendRange?: { low: Cents; high: Cents } | null;
  /** Already spent today: today's typical spending is reduced by this so it is not counted twice. */
  spentToday: Cents;
  minBalance: Cents;
  minBalanceSet: boolean;
  lastSync: string | null;
  /** A recent single purchase worth explaining (posted or pending, last 3 days). */
  recentPurchases: { name: string; amount: Cents; date: string; accountId: string }[];
  /** Extra one-off spending to test, used by the purchase simulator. */
  extra?: { amount: Cents; date: string; accountId: string | null }[];
}

export interface Flow { date: string; name: string; amount: Cents; kind: FlowKind; accountId: string | null; accountLabel: string | null; basis: AccountBasis | "you" | "history" | "assumed" | "schedule"; committed: boolean; note?: string }

const HORIZON = 90;
const WINDOW = 30;

// ---- the calculation -------------------------------------------------------------------------------------------

/** Every dated movement of money in the next 90 days (or `horizon` days). Out is positive, in is negative. */
export function flowsFor(i: Inputs, horizon = HORIZON): Flow[] {
  const end = plusDays(i.today, horizon - 1);
  const byId = new Map(i.accounts.map((a) => [a.id, a]));
  const lab = (id: string | null) => (id ? byId.get(id)?.label ?? null : null);
  const out: Flow[] = [];

  if (i.pay && i.pay.amount !== null) {
    for (const d of i.pay.dates) if (d >= i.today && d <= end)
      out.push({ date: d, name: "Pay", amount: -i.pay.amount, kind: "income", accountId: i.pay.accountId, accountLabel: lab(i.pay.accountId), basis: "schedule", committed: true });
  }

  for (const r of i.recurring) {
    if (r.amount <= 0) continue;
    let d = r.next;
    const step = (s: string, k: number) => (r.cycle === "weekly" ? plusDays(s, 7 * k) : r.cycle === "yearly" ? plusMonths(s, 12 * k) : plusMonths(s, k, Number(r.next.slice(8, 10))));
    if (r.cycle === "unknown") { if (d >= i.today && d <= end) out.push(mk(r, d)); continue; }
    let k = 0;
    while (d < i.today && k < 400) { k += 1; d = step(r.next, k); }
    while (d <= end && k < 400) { out.push(mk(r, d)); k += 1; d = step(r.next, k); }
  }
  function mk(r: Recurring, d: string): Flow {
    return { date: d, name: r.name, amount: r.amount, kind: r.kind, accountId: r.accountId, accountLabel: lab(r.accountId), basis: r.basis, committed: true };
  }

  for (const c of i.cards) {
    if (c.owed <= 0) continue;
    const due = c.due ?? plusDays(i.today, 21);
    if (due > end) continue;
    const amount = c.fixedAmount !== null ? Math.min(c.fixedAmount, c.owed) : c.owed;
    const card = byId.get(c.accountId);
    out.push({
      date: due < i.today ? i.today : due, name: `${card?.label ?? "Card"} payment`, amount, kind: "card-payment", accountId: c.payFromId, accountLabel: lab(c.payFromId),
      basis: c.dueBasis === "you" ? "you" : c.dueBasis === "history" ? "history" : "assumed", committed: true,
      note: c.statement ? undefined : `${c.fixedAmount !== null ? "your usual amount" : "full balance owed"}; ${c.dueBasis === "you" ? "due date you set" : c.dueBasis === "history" ? "due date estimated from past payments" : "due date assumed (no statement)"}`,
    });
  }

  for (const s of i.savings) if (s.date >= i.today && s.date <= end && s.amount > 0)
    out.push({ date: s.date, name: s.name, amount: s.amount, kind: "savings", accountId: i.primaryId, accountLabel: lab(i.primaryId), basis: "you", committed: false });

  for (const x of i.extra ?? []) out.push({ date: x.date < i.today ? i.today : x.date, name: "Purchase being tested", amount: x.amount, kind: "purchase", accountId: x.accountId, accountLabel: lab(x.accountId), basis: "you", committed: true });

  return out.sort((a, b) => a.date.localeCompare(b.date) || b.amount - a.amount);
}

interface Projection { days: string[]; committed: Cents[]; expected: Cents[]; start: Cents }

function project(i: Inputs, flows: Flow[], horizon = HORIZON): Projection {
  const cash = i.accounts.filter((a) => a.kind === "chequing" && a.balance !== null);
  const start = cash.reduce((n, a) => n + a.balance!, 0);
  const days = Array.from({ length: horizon }, (_, k) => plusDays(i.today, k));
  const idx = new Map(days.map((d, k) => [d, k]));
  const committedDelta = new Array<number>(horizon).fill(0);
  const expectedDelta = new Array<number>(horizon).fill(0);
  for (const f of flows) {
    const k = idx.get(f.date);
    if (k === undefined) continue;
    if (f.committed) committedDelta[k]! -= f.amount;
    expectedDelta[k]! -= f.amount;
  }
  for (let k = 0; k < horizon; k++) expectedDelta[k]! -= k === 0 ? Math.max(0, i.dailySpend - i.spentToday) : i.dailySpend;
  const committed: Cents[] = [], expected: Cents[] = [];
  let c = start, e = start;
  for (let k = 0; k < horizon; k++) { c += committedDelta[k]!; e += expectedDelta[k]!; committed.push(c); expected.push(e); }
  return { days, committed, expected, start };
}

const minOf = (xs: Cents[], from: number, to: number) => {
  let best = Infinity, at = from;
  for (let k = from; k <= Math.min(to, xs.length - 1); k++) if (xs[k]! < best) { best = xs[k]!; at = k; }
  return { value: best, at };
};

/** What you could spend as a one-off on day k and still stay at or above your minimum for the 30 days after. */
const capacityAt = (p: Projection, k: number, minBalance: Cents) => Math.max(0, minOf(p.expected, k, k + WINDOW - 1).value - minBalance);

export interface Outlook {
  available: true;
  today: string;
  status: Status;
  label: string;
  headline: string;
  reasons: string[];
  confidence: "high" | "medium" | "low";
  confidenceWhy: string[];
  lastSync: string | null;
  cashNow: Cents;
  minBalance: Cents;
  minBalanceSet: boolean;
  safeToday: Cents;
  nextPay: { date: string; amount: Cents | null; balanceAfter: Cents; capacityAfter: Cents } | null;
  low: { date: string; balance: Cents; belowMin: boolean };
  window: { start: string; end: string; capacity: Cents; why: string; now: boolean } | null;
  obligations: Flow[];
  /** Paydays in the next 30 days that have not landed yet. */
  paydays: { date: string; amount: Cents; accountLabel: string | null }[];
  beforeNextPay: Cents;
  horizons: { key: string; label: string; from: string; to: string; income: Cents; obligations: Cents; savings: Cents; everyday: Cents; endBalance: Cents; lowest: Cents; lowestDate: string }[];
  accounts: { id: string; label: string; kind: AccountKind; balance: Cents | null; limit: Cents | null; availableCredit: Cents | null; asOf: string | null; nextPayment: Flow | null; projectedLow: Cents | null; projectedLowDate: string | null }[];
  dailySpend: Cents;
  recommendation: string;
  impact: string | null;
  series: { date: string; expected: Cents; committed: Cents }[];
}
export type OutlookResult = Outlook | { available: false; reason: string };

export function computeOutlook(i: Inputs, opts: { skipImpact?: boolean } = {}): OutlookResult {
  const cash = i.accounts.filter((a) => a.kind === "chequing");
  if (cash.length === 0) return { available: false, reason: "Link a chequing account so Opus can see your spending money." };
  if (cash.every((a) => a.balance === null)) return { available: false, reason: "Your bank has not sent balances yet. They arrive with the next sync." };

  const flows = flowsFor(i);
  const p = project(i, flows);
  const min = i.minBalance;
  const exp30 = minOf(p.expected, 0, WINDOW - 1);
  const exp14 = minOf(p.expected, 0, 13);
  const exp7 = minOf(p.expected, 0, 6);
  const com30 = minOf(p.committed, 0, WINDOW - 1);
  const cushion = Math.max(20_000, 14 * i.dailySpend);

  let status: Status;
  if (p.start < 0 || com30.value < 0 || exp7.value < 0) status = "at_risk";
  else if (exp14.value < min) status = "tight";
  else if (exp30.value < min) status = "tightening";
  else if (exp30.value - min < cushion) status = "stable";
  else status = "comfortable";

  const nextPayDate = i.pay?.amount != null ? i.pay.dates.find((d) => d >= i.today) ?? null : null;
  const payIdx = nextPayDate ? dayDiff(i.today, nextPayDate) : -1;
  const nextPay = nextPayDate && payIdx >= 0 && payIdx < HORIZON
    ? { date: nextPayDate, amount: i.pay!.amount, balanceAfter: p.expected[payIdx]!, capacityAfter: payIdx <= HORIZON - WINDOW ? capacityAt(p, payIdx, min) : 0 }
    : null;

  const obligations = flows.filter((f) => f.kind !== "income" && f.date <= plusDays(i.today, WINDOW - 1));
  const beforeNextPay = flows.filter((f) => f.kind !== "income" && f.kind !== "savings" && (!nextPayDate || f.date < nextPayDate) && f.date <= plusDays(i.today, WINDOW - 1)).reduce((n, f) => n + f.amount, 0);

  // Favourable window: the first stretch in the next 30 days where a one-off purchase leaves the most room.
  const caps = Array.from({ length: WINDOW + 1 }, (_, k) => capacityAt(p, k, min));
  const best = Math.max(...caps);
  let window: Outlook["window"] = null;
  if (best > 0) {
    const good = (k: number) => caps[k]! >= best * 0.85;
    const start = caps.findIndex((_, k) => good(k));
    let end = start;
    while (end + 1 < caps.length && good(end + 1)) end += 1;
    const payIn = i.pay?.amount != null ? i.pay.dates.filter((d) => d > i.today && d <= p.days[start]!).pop() : undefined;
    const why = start === 0 ? "Now is as good as it gets in the next month." : payIn ? `After your pay on ${nice(payIn)}.` : `Once the charges before ${nice(p.days[start]!)} have gone through.`;
    window = { start: p.days[start]!, end: p.days[end]!, capacity: caps[start]!, why, now: start === 0 };
  }

  const safeToday = caps[0]!;

  // Reasons, most useful first. Short, factual, built from the numbers above.
  const reasons: string[] = [];
  const lowDate = p.days[exp30.at]!;
  if (p.start < 0) reasons.push(`Your chequing is overdrawn by ${fmt(-p.start)} right now.`);
  if (com30.value < 0) {
    const d = p.days[com30.at]!;
    reasons.push(`Scheduled payments alone take chequing to ${fmt(com30.value)} on ${nice(d)}, before any everyday spending.`);
  }
  if (beforeNextPay > 0 && nextPayDate) {
    const top = flows.filter((f) => f.kind !== "income" && f.kind !== "savings" && f.date < nextPayDate).sort((a, b) => b.amount - a.amount).slice(0, 3).map((f) => f.name);
    reasons.push(`${fmt(beforeNextPay)} is due before your next pay on ${nice(nextPayDate)}${top.length ? ` (${top.join(", ")})` : ""}.`);
  }
  if (exp30.value < min) reasons.push(`With your usual spending, chequing is projected to reach ${fmt(exp30.value)} on ${nice(lowDate)}${i.minBalanceSet ? `, under your ${fmt0(min)} minimum` : ""}.`);
  else reasons.push(`Lowest projected chequing balance in the next 30 days: ${fmt(exp30.value)} on ${nice(lowDate)}.`);
  if (i.pay?.late) reasons.push(`Your pay due ${nice(i.pay.late)} has not arrived, so it is left out until it lands.`);
  for (const c of i.cards) if (c.owed > 0 && c.dueBasis === "assumed" && !c.statement) {
    const card = i.accounts.find((a) => a.id === c.accountId);
    reasons.push(`${card?.label ?? "Card"}: ${fmt(c.owed)} owed. Without a statement Opus assumes it is paid in full by ${nice(c.due ?? plusDays(i.today, 21))}.`);
    break;
  }

  // How much to trust it.
  const why: string[] = [];
  let score = 3;
  const newest = cash.map((a) => a.asOf).filter(Boolean).sort().pop() ?? i.lastSync;
  if (!newest) { score -= 1; why.push("Balances have no timestamp."); }
  else {
    const ageH = (ms(i.today) + 86_400_000 - Date.parse(newest)) / 3_600_000;
    if (ageH > 48) { score -= 1; why.push("Balances are more than two days old."); }
  }
  if (!i.pay || i.pay.amount === null) { score -= 1; why.push("Opus does not know your pay yet."); }
  if (i.pay?.late) { score -= 1; why.push("A paycheque is late."); }
  if (i.cards.some((c) => c.owed > 0 && c.dueBasis === "assumed")) { score -= 1; why.push("A card due date is assumed."); }
  if (i.spendBasis === "none") { score -= 1; why.push("Not enough history to know your everyday spending."); }
  else if (i.historyDays < 30) { score -= 1; why.push(`Only ${i.historyDays} days of spending history.`); }
  const unknownAcct = flows.filter((f) => f.kind !== "income" && f.accountId === null && f.date <= plusDays(i.today, WINDOW - 1)).length;
  if (unknownAcct) why.push(`${unknownAcct} upcoming payment${unknownAcct === 1 ? " has" : "s have"} no known account; counted against chequing.`);
  const confidence = score >= 3 ? "high" : score === 2 ? "medium" : "low";

  // Horizons
  const span = (key: string, label: string, from: string, to: string) => {
    const a = Math.max(0, dayDiff(i.today, from)), b = Math.min(HORIZON - 1, dayDiff(i.today, to));
    const inside = flows.filter((f) => f.date >= from && f.date <= to);
    const lo = minOf(p.expected, a, b);
    return {
      key, label, from, to,
      income: -inside.filter((f) => f.kind === "income").reduce((n, f) => n + f.amount, 0),
      obligations: inside.filter((f) => f.kind !== "income" && f.kind !== "savings").reduce((n, f) => n + f.amount, 0),
      savings: inside.filter((f) => f.kind === "savings").reduce((n, f) => n + f.amount, 0),
      everyday: (b - a + 1) * i.dailySpend - (a === 0 ? Math.min(i.dailySpend, i.spentToday) : 0),
      endBalance: p.expected[b]!, lowest: lo.value, lowestDate: p.days[lo.at]!,
    };
  };
  const nm = plusMonths(`${i.today.slice(0, 7)}-01`, 1, 1);
  const horizons = [
    span("7", "Next 7 days", i.today, plusDays(i.today, 6)),
    span("14", "Next 14 days", i.today, plusDays(i.today, 13)),
    span("30", "Next 30 days", i.today, plusDays(i.today, 29)),
    span("month", "Rest of this month", i.today, monthEndOf(i.today)),
    span("next", "Next month", nm, monthEndOf(nm)),
    span("90", "Next 90 days", i.today, plusDays(i.today, HORIZON - 1)),
  ];

  // Per account: cash accounts get their own committed low point (a bill can bounce one account while the total looks fine).
  const accounts = i.accounts.map((a) => {
    const next = a.kind === "credit"
      ? flows.find((f) => f.kind === "card-payment" && f.name === `${a.label} payment`) ?? null
      : flows.find((f) => f.kind !== "income" && f.kind !== "savings" && f.accountId === a.id) ?? null;
    let low: { v: Cents; d: string } | null = null;
    if (a.kind === "chequing" && a.balance !== null) {
      let bal = a.balance;
      low = { v: bal, d: i.today };
      for (const d of p.days.slice(0, WINDOW)) {
        for (const f of flows) if (f.date === d && f.committed && (f.accountId === a.id || (f.accountId === null && a.id === i.primaryId))) bal -= f.amount;
        if (bal < low.v) low = { v: bal, d };
      }
    }
    return {
      id: a.id, label: a.label, kind: a.kind, balance: a.balance, limit: a.limit,
      availableCredit: a.kind === "credit" && a.limit !== null && a.balance !== null ? Math.max(0, a.limit - a.balance) : null,
      asOf: a.asOf, nextPayment: next, projectedLow: low?.v ?? null, projectedLowDate: low?.d ?? null,
    };
  });
  for (const a of accounts) if (a.kind === "chequing" && a.projectedLow !== null && a.projectedLow < 0 && cash.length > 1)
    reasons.push(`${a.label} alone would go to ${fmt(a.projectedLow)} on ${nice(a.projectedLowDate!)} from its own scheduled payments; move money in before then.`);

  const label = STATUS_LABEL[status];
  const free = safeToday < 100 ? "Nothing extra is free to spend today." : `About ${fmt0(safeToday)} is free to spend today.`;
  const headline = {
    comfortable: `You have room. About ${fmt0(safeToday)} is free to spend today without dipping below ${i.minBalanceSet ? "your minimum" : "zero"} in the next month.`,
    stable: `On track, with a modest cushion. ${free}`,
    tightening: `Things get tighter around ${nice(lowDate)}. ${free}`,
    tight: `The next two weeks are tight. Chequing is projected to reach ${fmt(exp30.value)} on ${nice(lowDate)}.`,
    at_risk: com30.value < 0 || p.start < 0 ? `Scheduled payments are more than chequing can cover in the next month.` : `Chequing could go below zero within a week at your usual spending.`,
  }[status];

  const recommendation = status === "comfortable" || status === "stable"
    ? window && !window.now ? `Larger purchases fit best ${whenText(window)}.` : "Nothing needs doing. Larger purchases fit now if you want them."
    : status === "tightening"
      ? window && !window.now ? `Hold larger purchases until ${whenText(window).replace(/^from /, "")}.` : `Keep everyday spending a little under your usual ${fmt0(i.dailySpend * 7)} a week until ${nice(lowDate)}.`
      : status === "tight"
        ? `Keep to essentials until ${nextPayDate ? `your pay on ${nice(nextPayDate)}` : nice(lowDate)}${window && !window.now ? `; larger purchases fit better from ${nice(window.start)}` : ""}.`
        : `Check the payments due before ${nice(p.days[com30.at]!)} and move money from savings or pause something if you need to. Opus will not move money for you.`;

  let impact: string | null = null;
  if (!opts.skipImpact && i.recentPurchases.length) {
    const big = [...i.recentPurchases].sort((a, b) => b.amount - a.amount)[0]!;
    const without = computeOutlook({ ...i, accounts: i.accounts.map((a) => a.id === big.accountId ? (a.kind === "credit" ? { ...a, balance: (a.balance ?? 0) - big.amount } : { ...a, balance: (a.balance ?? 0) + big.amount }) : a), cards: i.cards.map((c) => c.accountId === big.accountId ? { ...c, owed: c.owed - big.amount } : c), recentPurchases: [] }, { skipImpact: true });
    if (without.available && (worse(status, without.status) || (exp30.value < min && without.low.balance >= min))) {
      const horizon = exp7.value < min ? "seven days" : exp14.value < min ? "two weeks" : "month";
      impact = `Your recent ${fmt0(big.amount)} purchase at ${big.name} has made the next ${horizon} tighter.${exp30.value < min ? ` Chequing is projected to fall below ${i.minBalanceSet ? "your preferred minimum" : "zero"} on ${nice(lowDate)}.` : ""}`;
    }
  }

  return {
    available: true, today: i.today, status, label, headline, reasons: reasons.slice(0, 5), confidence, confidenceWhy: why, lastSync: i.lastSync,
    cashNow: p.start, minBalance: min, minBalanceSet: i.minBalanceSet, safeToday,
    nextPay, low: { date: lowDate, balance: exp30.value, belowMin: exp30.value < min },
    window, obligations, paydays: flows.filter((f) => f.kind === "income" && f.date <= plusDays(i.today, WINDOW - 1)).map((f) => ({ date: f.date, amount: -f.amount, accountLabel: f.accountLabel })), beforeNextPay, horizons, accounts, dailySpend: i.dailySpend, recommendation, impact,
    series: p.days.map((d, k) => ({ date: d, expected: p.expected[k]!, committed: p.committed[k]! })),
  };
}

/** "after your pay on Fri, Jan 22" when a payday opens the window, else "from Tue, Jan 12". */
function whenText(w: NonNullable<Outlook["window"]>): string {
  const pay = /^After your pay on (.+)\.$/.exec(w.why);
  return pay ? `after your pay on ${pay[1]}` : `from ${nice(w.start)}`;
}

// ---- the purchase simulator -------------------------------------------------------------------------------------

export interface Simulation {
  ok: true;
  amount: Cents; date: string; account: string | null; onCredit: boolean;
  before: { status: Status; low: Cents; lowDate: string; safe: Cents };
  after: { status: Status; low: Cents; lowDate: string; safe: Cents };
  staysAboveMin: boolean;
  creditNote: string | null;
  betterDate: string | null;
  /** How the purchase compares with what you set aside for goals. Null when you set nothing aside. */
  goalNote: string | null;
  verdict: string;
  caveat: string;
}

/**
 * "What happens if I buy this?" Adds the purchase to the forecast and compares. On a card it is counted when the card
 * is paid (its next due date); from chequing it leaves on the day. Never says a purchase is affordable for certain,
 * and never suggests borrowing to make it work.
 */
export function simulatePurchase(i: Inputs, amount: Cents, date: string, accountId: string | null): Simulation | { ok: false; reason: string } {
  if (!Number.isFinite(amount) || amount <= 0) return { ok: false, reason: "Enter an amount above zero." };
  if (amount > 100_000_000) return { ok: false, reason: "That amount is too large to test." };
  if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) return { ok: false, reason: "Pick a date." };
  if (date > plusDays(i.today, 60)) return { ok: false, reason: "Pick a date within the next two months." };
  const base = computeOutlook({ ...i, recentPurchases: [] }, { skipImpact: true });
  if (!base.available) return { ok: false, reason: base.reason };
  const acct = accountId ? i.accounts.find((a) => a.id === accountId) ?? null : i.accounts.find((a) => a.id === i.primaryId) ?? null;
  const onCredit = acct?.kind === "credit";
  const when = date < i.today ? i.today : date;

  let creditNote: string | null = null;
  if (onCredit && acct) {
    const room = acct.limit !== null && acct.balance !== null ? acct.limit - acct.balance : null;
    if (room !== null && amount > room) creditNote = `That is more than the ${fmt(room)} of credit left on ${acct.label}; the card may decline it.`;
    else if (room !== null) creditNote = `Leaves ${fmt(room - amount)} of credit on ${acct.label}. Credit is not spending money: it is paid back from chequing.`;
  }
  // On a card the money leaves chequing when the card is next due after the purchase; from chequing it leaves on the day.
  const plan = onCredit ? i.cards.find((c) => c.accountId === acct!.id) : undefined;
  const leaves = (bought: string) => {
    if (!onCredit) return bought;
    let due = plan?.due ?? plusDays(bought, 21);
    for (let k = 1; due < bought && k < 6; k++) due = plusMonths(plan!.due!, k);
    return due;
  };
  const buying = (bought: string): Inputs => ({ ...i, recentPurchases: [], extra: [...(i.extra ?? []), { amount, date: leaves(bought), accountId: onCredit ? plan?.payFromId ?? i.primaryId : acct?.id ?? i.primaryId }] });
  const trial = buying(when);
  const after = computeOutlook(trial, { skipImpact: true });
  if (!after.available) return { ok: false, reason: after.reason };

  // The outlook's own low point covers 30 days. A purchase later than that is judged on the 30 days after the money leaves.
  const lowAround = (o: Outlook, leaving: string) => {
    const end = Math.min(HORIZON - 1, Math.max(WINDOW - 1, dayDiff(i.today, leaving) + WINDOW - 1));
    const m = minOf(o.series.map((s) => s.expected), 0, end);
    return { balance: m.value, date: o.series[m.at]!.date };
  };
  const beforeLow = lowAround(base, leaves(when)), afterLow = lowAround(after, leaves(when));
  const fits = (o: Outlook, leaving: string) => lowAround(o, leaving).balance >= i.minBalance && o.status !== "at_risk";
  const staysAboveMin = fits(after, leaves(when));
  let betterDate: string | null = null;
  if (!staysAboveMin) {
    for (let k = 1; k <= 45; k++) {
      const d = plusDays(when, k);
      if (dayDiff(i.today, leaves(d)) > HORIZON - WINDOW) break; // too far out to see the month after it
      const t = computeOutlook(buying(d), { skipImpact: true });
      if (t.available && fits(t, leaves(d))) { betterDate = d; break; }
    }
  }
  const minWord = i.minBalanceSet ? `your ${fmt0(i.minBalance)} minimum` : "zero";
  const verdict = staysAboveMin
    ? `Based on your balances and scheduled payments, chequing stays above ${minWord}: the lowest point would be ${fmt(afterLow.balance)} on ${nice(afterLow.date)}.${after.status !== base.status ? ` Your outlook would move from ${base.label} to ${after.label}.` : ""}`
    : `This would take chequing to about ${fmt(afterLow.balance)} on ${nice(afterLow.date)}, below ${minWord}.${betterDate ? ` Waiting until ${nice(betterDate)} keeps you above it.` : " No date in the next few weeks keeps you above it at your usual spending."}`;
  return {
    ok: true, amount, date: when, account: acct?.label ?? null, onCredit,
    before: { status: base.status, low: beforeLow.balance, lowDate: beforeLow.date, safe: base.safeToday },
    after: { status: after.status, low: afterLow.balance, lowDate: afterLow.date, safe: after.safeToday },
    staysAboveMin, creditNote, betterDate, goalNote: goalNoteFor(i, amount, staysAboveMin ? 0 : i.minBalance - afterLow.balance, afterLow.date), verdict,
    caveat: "An estimate from what Opus can see. It cannot know about spending or income that has not happened yet.",
  };
}

/** Goal plans are the first thing a big purchase competes with, so say how much of them it is worth. Never tells you to skip one. */
function goalNoteFor(i: Inputs, amount: Cents, short: Cents, lowDate: string): string | null {
  const next = i.savings.filter((s) => s.date >= i.today).sort((a, b) => a.date.localeCompare(b.date));
  const monthly = next[next.length - 1]?.amount ?? 0;
  if (monthly <= 0) return null;
  const months = amount / monthly;
  const size = months < 0.75 ? `${Math.round(months * 100)}% of a month` : `about ${months < 9.5 ? (Math.round(months * 2) / 2).toString().replace(/\.5$/, "½") : Math.round(months)} month${months < 1.25 ? "" : "s"}`;
  const before = next.filter((s) => s.date <= lowDate).reduce((n, s) => n + s.amount, 0);
  const cover = short > 0 && before > 0 ? ` The ${fmt0(before)} set aside before ${nice(lowDate)} ${before >= short ? "would cover the gap, but your goals would slip" : "would not cover the gap"}.` : "";
  return `That is ${size} of what you set aside for savings (${fmt0(monthly)} a month).${cover}`;
}

// ---- what if pay is late ------------------------------------------------------------------------------------------

export interface LatePay {
  ok: true; days: number; payDate: string; newDate: string;
  before: { status: Status; low: Cents; lowDate: string }; after: { status: Status; low: Cents; lowDate: string };
  /** Payments that fall while you are waiting. */
  atRisk: { date: string; name: string; amount: Cents }[];
  staysAboveMin: boolean; verdict: string;
}
/** "What happens if my next pay arrives a week late?" Moves that one payday and compares. Later paydays stay put. */
export function simulateLatePay(i: Inputs, days: number): LatePay | { ok: false; reason: string } {
  if (!Number.isInteger(days) || days < 1 || days > 30) return { ok: false, reason: "Pick between 1 and 30 days." };
  if (!i.pay || i.pay.amount === null) return { ok: false, reason: "Opus needs your pay schedule and amount first." };
  const payDate = i.pay.dates.find((d) => d >= i.today);
  if (!payDate) return { ok: false, reason: "No payday is coming up." };
  const newDate = plusDays(payDate, days);
  const base = computeOutlook({ ...i, recentPurchases: [] }, { skipImpact: true });
  const after = computeOutlook({ ...i, recentPurchases: [], pay: { ...i.pay, dates: [...i.pay.dates.filter((d) => d !== payDate), newDate].sort() } }, { skipImpact: true });
  if (!base.available || !after.available) return { ok: false, reason: base.available ? "Could not test that." : base.reason };
  const staysAboveMin = !after.low.belowMin && after.status !== "at_risk";
  const atRisk = flowsFor(i).filter((f) => f.kind !== "income" && f.kind !== "savings" && f.date >= payDate && f.date < newDate).map((f) => ({ date: f.date, name: f.name, amount: f.amount })).slice(0, 8);
  const minWord = i.minBalanceSet ? `your ${fmt0(i.minBalance)} minimum` : "zero";
  const verdict = `If your ${fmt(i.pay.amount)} due ${nice(payDate)} came on ${nice(newDate)} instead, ${staysAboveMin
    ? `you would still stay above ${minWord}: the lowest point would be ${fmt(after.low.balance)} on ${nice(after.low.date)}.`
    : `chequing would reach about ${fmt(after.low.balance)} on ${nice(after.low.date)}, below ${minWord}.`}${atRisk.length ? ` ${fmt(atRisk.reduce((n, f) => n + f.amount, 0))} is due while you wait.` : ""}`;
  return { ok: true, days, payDate, newDate, before: { status: base.status, low: base.low.balance, lowDate: base.low.date }, after: { status: after.status, low: after.low.balance, lowDate: after.low.date }, atRisk, staysAboveMin, verdict };
}

// ---- the longer view ------------------------------------------------------------------------------------------------

export interface Trajectory {
  /** Chequing at the end of each month on three paths. Savings set aside is shown apart, because it is still yours. */
  months: { month: string; date: string; careful: Cents; expected: Cents; hopeful: Cents; saved: Cents }[];
  marks: { months: 3 | 6 | 12; date: string; careful: Cents; expected: Cents; hopeful: Cents; saved: Cents }[];
  /** What separates the three paths, in words. */
  basis: string;
  /** What each month adds or takes on the expected path, averaged. */
  monthly: Cents;
}
/**
 * Three, six and twelve months out. The same dated pay, bills and savings as the outlook; the paths differ only in
 * everyday spending, using your own light and heavy weeks. One-off costs, raises and price changes are unknowable, so the
 * further out, the rougher, and the page says so.
 */
export function trajectory(i: Inputs): Trajectory | null {
  const cash = i.accounts.filter((a) => a.kind === "chequing" && a.balance !== null);
  if (!cash.length || !i.pay || i.pay.amount === null || i.spendBasis === "none") return null;
  const YEAR = 366;
  const flows = flowsFor(i, YEAR);
  const range = i.spendRange ?? { low: Math.round(i.dailySpend * 0.85), high: Math.round(i.dailySpend * 1.15) };
  const path = (daily: Cents) => project({ ...i, dailySpend: daily }, flows, YEAR);
  const mid = path(i.dailySpend), careful = path(Math.max(range.high, i.dailySpend)), hopeful = path(Math.min(range.low, i.dailySpend));
  const savedBy = (date: string) => flows.filter((f) => f.kind === "savings" && f.date <= date).reduce((n, f) => n + f.amount, 0);
  const at = (date: string) => { const k = Math.max(0, Math.min(YEAR - 1, dayDiff(i.today, date))); return { date: mid.days[k]!, careful: careful.expected[k]!, expected: mid.expected[k]!, hopeful: hopeful.expected[k]!, saved: savedBy(mid.days[k]!) }; };
  const months = Array.from({ length: 12 }, (_, k) => { const end = monthEndOf(plusMonths(`${i.today.slice(0, 7)}-01`, k, 1)); return { month: end.slice(0, 7), ...at(end) }; });
  const marks = ([3, 6, 12] as const).map((m) => ({ months: m, ...at(plusMonths(i.today, m)) }));
  return {
    months, marks,
    basis: i.spendRange
      ? `The range uses your own lighter weeks (${fmt0(range.low * 7)}) and heavier weeks (${fmt0(range.high * 7)}) of everyday spending.`
      : "The range assumes everyday spending 15% above and below your usual, because there is not enough history for your own range yet.",
    monthly: Math.round((marks[2]!.expected - mid.start) / 12),
  };
}

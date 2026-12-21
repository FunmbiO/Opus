import { all, get, kvGet, kvSet, logActivity, run } from "./db.js";
import { listAccounts, primaryChequing, subscriptionAccount, type Account } from "./accounts.js";
import { FIXED_KINDS, NON_SPEND } from "./categorize.js";
import { localYmd } from "./clock.js";
import { buildFinance, shares } from "./finance.js";
import { getPrefs } from "./notifications.js";
import { depositFor, deposits, getPayConfig, paydaysBetween, payAmount } from "./pay.js";
import { computeOutlook, dayDiff, fmt, niceDate, plusDays, STATUS_LABEL, plusMonths, simulateLatePay, simulatePurchase, toCents, trajectory, type CardPlan, type Inputs, type LatePay, type OAccount, type OutlookResult, type Recurring, type Trajectory } from "./outlook.js";

/**
 * Reads everything the outlook needs from the database and hands it to the pure calculation in outlook.ts.
 * Nothing here talks to the bank or a model; it works from what the last sync stored.
 */

export class OutlookError extends Error {}
const bad = (m: string): never => { throw new OutlookError(m); };

// ---- your settings -----------------------------------------------------------------------------------------------
export interface CardSetting { dueDay: number | null; payFrom: string | null; amount: number | null }
export interface OutlookSettings { minBalance: number | null; cards: Record<string, CardSetting> }

export function getOutlookSettings(): OutlookSettings {
  try {
    const raw = JSON.parse(kvGet("outlook-settings") ?? "{}") as Partial<OutlookSettings>;
    return { minBalance: typeof raw.minBalance === "number" ? raw.minBalance : null, cards: raw.cards && typeof raw.cards === "object" ? raw.cards : {} };
  } catch { return { minBalance: null, cards: {} }; }
}

const dollars = (v: unknown, what: string): number | null => {
  if (v === null || v === undefined || v === "") return null;
  const n = typeof v === "number" ? v : Number(v);
  if (!Number.isFinite(n) || n < 0 || n > 1_000_000) bad(`Enter ${what} as an amount of zero or more.`);
  return Math.round(n * 100) / 100;
};

/** Saves the preferred minimum chequing balance and, per card, the due day, paying account and usual payment. */
export function setOutlookSettings(body: Record<string, unknown>): OutlookSettings {
  const cur = getOutlookSettings();
  if ("minBalance" in body) cur.minBalance = dollars(body.minBalance, "your minimum balance");
  if (body.card && typeof body.card === "object") {
    const c = body.card as Record<string, unknown>;
    const accounts = listAccounts();
    const card = accounts.find((a) => a.id === c.accountId && a.kind === "credit") ?? bad("That card is not linked.");
    const dueDay = c.dueDay === null || c.dueDay === undefined || c.dueDay === "" ? null : Number(c.dueDay);
    if (dueDay !== null && (!Number.isInteger(dueDay) || dueDay < 1 || dueDay > 31)) bad("Pick a due day from 1 to 31.");
    const payFrom = typeof c.payFrom === "string" && c.payFrom ? (accounts.find((a) => a.id === c.payFrom && a.kind === "chequing") ?? bad("Pick a chequing account to pay from.")).id : null;
    cur.cards[card.id] = { dueDay, payFrom, amount: dollars(c.amount, "the usual payment") };
  }
  kvSet("outlook-settings", JSON.stringify(cur));
  logActivity({ kind: "system", job: "outlook", summary: "You updated your outlook settings" });
  return cur;
}

/** You say which account pays a subscription. Empty clears it, and Opus goes back to working it out from your bank. */
export function setSubscriptionAccount(subId: string, accountId: unknown) {
  const sub = get<{ id: string; name: string }>("SELECT id, name FROM subscriptions WHERE id = ?", subId) ?? bad("That subscription is gone.");
  const id = typeof accountId === "string" && accountId ? (listAccounts().find((a) => a.id === accountId) ?? bad("That account is not linked.")).id : null;
  run("UPDATE subscriptions SET account_id = ? WHERE id = ?", id, sub.id);
  logActivity({ kind: "system", job: "outlook", summary: id ? `You set which account pays ${sub.name}` : `Opus works out which account pays ${sub.name} again` });
}

// ---- gathering -----------------------------------------------------------------------------------------------------
const SKIP = [...NON_SPEND, ...FIXED_KINDS];
const skipSql = SKIP.map(() => "?").join(", ");

function balanceOf(a: Account): number | null {
  if (a.kind === "credit") {
    if (a.current === null) return null;
    // Owed, pending included: limit less available credit captures pending purchases when the bank gives both.
    const owedWithPending = a.limit !== null && a.available !== null ? a.limit - a.available : a.current;
    return toCents(Math.max(a.current, owedWithPending));
  }
  if (a.available !== null) return toCents(a.available);
  if (a.current === null) return null;
  const pendingOut = get<{ s: number | null }>("SELECT SUM(amount) AS s FROM transactions WHERE account_id = ? AND pending = 1 AND amount > 0", a.id)?.s ?? 0;
  return toCents(a.current - pendingOut);
}

function cardDue(card: Account, setting: CardSetting | undefined, today: string): { due: string | null; basis: CardPlan["dueBasis"]; lastPayment: { date: string; amount: number } | null } {
  const last = get<{ date: string; amount: number }>("SELECT date, -amount AS amount FROM transactions WHERE account_id = ? AND amount < 0 AND category = 'Transfers' AND pending = 0 ORDER BY date DESC LIMIT 1", card.id) ?? null;
  const after = last ? (plusDays(last.date, 15) > today ? plusDays(last.date, 15) : today) : today;
  if (setting?.dueDay) {
    let d = plusMonths(`${today.slice(0, 7)}-01`, 0, setting.dueDay);
    for (let k = 1; d < after && k < 4; k++) d = plusMonths(`${today.slice(0, 7)}-01`, k, setting.dueDay);
    return { due: d, basis: "you", lastPayment: last };
  }
  if (last) {
    let d = last.date;
    for (let k = 1; d < after && k < 4; k++) d = plusMonths(last.date, k);
    return { due: d, basis: "history", lastPayment: last };
  }
  return { due: null, basis: "assumed", lastPayment: null };
}

function payerFor(card: Account, lastPayment: { date: string; amount: number } | null, setting: CardSetting | undefined, primary: string | null): string | null {
  if (setting?.payFrom) return setting.payFrom;
  if (lastPayment) {
    const hit = get<{ account_id: string }>(
      `SELECT t.account_id FROM transactions t JOIN bank_accounts a ON a.id = t.account_id
       WHERE a.type = 'depository' AND t.category = 'Transfers' AND t.amount > 0 AND ABS(t.amount - ?) < 1.01 AND t.date BETWEEN ? AND ? LIMIT 1`,
      lastPayment.amount, plusDays(lastPayment.date, -4), plusDays(lastPayment.date, 4),
    );
    if (hit) return hit.account_id;
  }
  return primary;
}

export function gatherInputs(now = new Date()): Inputs {
  const tz = getPrefs().tz;
  const today = localYmd(now, tz);
  const settings = getOutlookSettings();
  const accounts = listAccounts().filter((a) => a.tracked);
  const primary = primaryChequing(accounts)?.id ?? null;

  const oaccounts: OAccount[] = accounts.map((a) => ({ id: a.id, label: a.label, kind: a.kind, balance: balanceOf(a), limit: a.limit === null ? null : toCents(a.limit), asOf: a.balanceAt }));

  // Pay
  const cfg = getPayConfig();
  let pay: Inputs["pay"] = null;
  if (cfg) {
    const each = payAmount(cfg);
    const deps = deposits(30, now);
    const dates = paydaysBetween(cfg, today, plusDays(today, 370)).filter((d) => !(d === today && depositFor(d, each, deps)));
    const recent = paydaysBetween(cfg, plusDays(today, -7), plusDays(today, -1));
    const hasBank = accounts.length > 0;
    const late = hasBank && each !== null ? recent.filter((d) => dayDiff(d, today) >= 2 && !depositFor(d, each, deps)).pop() ?? null : null;
    pay = { dates, amount: each === null ? null : toCents(each), accountId: primary, late, source: cfg.source };
  }

  // Subscriptions and bills, with the account each is paid from.
  const subs = all<{ id: string; name: string; plan: string; amount: number | null; cycle: string; next_charge: string | null; account_id: string | null }>(
    "SELECT id, name, plan, amount, cycle, next_charge, account_id FROM subscriptions WHERE status != 'lapsed' AND amount IS NOT NULL AND next_charge IS NOT NULL",
  );
  const recentTx = all<{ merchant: string; amount: number; date: string }>("SELECT merchant, amount, date FROM transactions WHERE amount > 0 AND date >= ?", plusDays(today, -6));
  const recurring: Recurring[] = [];
  for (const s of subs) {
    const acct = subscriptionAccount(s, accounts);
    let next = s.next_charge!;
    // Already charged (pending or posted) in the last few days: the next one is a cycle later.
    const charged = next <= plusDays(today, 3) && recentTx.some((t) => shares(s.name, t.merchant) && Math.abs(t.amount - s.amount!) <= Math.max(0.011, s.amount! * 0.15) && t.date >= plusDays(next, -5));
    if (charged) {
      if (s.cycle === "unknown") continue;
      next = s.cycle === "weekly" ? plusDays(next, 7) : s.cycle === "yearly" ? plusMonths(next, 12) : plusMonths(next, 1);
    }
    recurring.push({ name: s.name, amount: toCents(s.amount!), next, cycle: s.cycle, accountId: acct.accountId, basis: acct.basis, kind: /bill/i.test(s.plan) ? "bill" : "subscription" });
  }

  // Cards
  const cards: CardPlan[] = accounts.filter((a) => a.kind === "credit").map((card) => {
    const setting = settings.cards[card.id];
    const due = cardDue(card, setting, today);
    return {
      accountId: card.id, owed: Math.max(0, balanceOf(card) ?? 0), due: due.due, dueBasis: due.basis,
      payFromId: payerFor(card, due.lastPayment, setting, primary), fixedAmount: setting?.amount != null ? toCents(setting.amount) : null, statement: false,
    };
  });

  // Savings commitments: regular saving lines plus this month's goal plans, set aside on the first payday of each month.
  const savings: Inputs["savings"] = [];
  try {
    const f = buildFinance(now);
    const regular = f.lines.filter((l) => l.kind === "saving").reduce((n, l) => n + l.amount, 0);
    const goalsLeft = f.goals.filter((g) => g.status !== "reached" && g.setAside === null).reduce((n, g) => n + g.plan, 0);
    // What each open goal still needs after this month, so a goal that gets there stops taking money.
    const need = f.goals.filter((g) => g.status !== "reached").map((g) => ({ plan: g.plan, left: g.remaining - (g.setAside === null ? g.plan : 0) }));
    const firstPay = (month: string) => (cfg ? paydaysBetween(cfg, `${month}-01`, plusDays(`${month}-01`, 30)).find((d) => d.startsWith(month)) : undefined) ?? `${month}-01`;
    const thisMonth = today.slice(0, 7);
    const first = firstPay(thisMonth);
    if (first >= today && regular + goalsLeft > 0) savings.push({ name: "Set aside for savings", amount: toCents(regular + goalsLeft), date: first });
    else if (goalsLeft > 0) {
      const nextInMonth = pay?.dates.find((d) => d.startsWith(thisMonth));
      if (nextInMonth) savings.push({ name: "Set aside for goals", amount: toCents(goalsLeft), date: nextInMonth });
    }
    for (let k = 1; k <= 12; k++) {
      const m = plusMonths(`${thisMonth}-01`, k, 1).slice(0, 7);
      const goals = need.reduce((n, g) => { const part = Math.max(0, Math.min(g.plan, g.left)); g.left -= part; return n + part; }, 0);
      if (regular + goals > 0) savings.push({ name: "Set aside for savings", amount: toCents(regular + goals), date: firstPay(m) });
    }
  } catch (e) { console.warn("[outlook] savings skipped:", e instanceof Error ? e.message : e); }

  // Everyday spending: the last 60 days, without bills, subscriptions, transfers, income, or one-off big purchases.
  const since = plusDays(today, -60);
  const firstTx = get<{ d: string | null }>("SELECT MIN(t.date) AS d FROM transactions t JOIN bank_accounts a ON a.id = t.account_id WHERE a.tracked = 1")?.d ?? null;
  const historyDays = firstTx ? Math.max(0, Math.min(60, dayDiff(firstTx < since ? since : firstTx, today))) : 0;
  const rows = all<{ amount: number; date: string }>(
    `SELECT t.amount, t.date FROM transactions t JOIN bank_accounts a ON a.id = t.account_id
     WHERE a.tracked = 1 AND t.date >= ? AND t.date < ? AND t.category NOT IN (${skipSql})`, since, today, ...SKIP,
  );
  const total = rows.reduce((n, r) => n + r.amount, 0);
  const oneOff = Math.max(250, total * 0.2);
  let dailySpend = 0, spendBasis: Inputs["spendBasis"] = "none";
  if (historyDays >= 14) {
    const kept = rows.filter((r) => r.amount <= oneOff).reduce((n, r) => n + r.amount, 0);
    dailySpend = Math.max(0, Math.round(toCents(kept) / historyDays));
    spendBasis = "history";
  } else {
    const planned = all<{ amount: number }>("SELECT amount FROM budget_lines WHERE kind = 'expense'").reduce((n, l) => n + l.amount, 0);
    if (planned > 0) { dailySpend = Math.round(toCents(planned) / 30); spendBasis = "budget"; }
  }
  // Your own light and heavy weeks: the second lowest and second highest of the last eight, so one odd week does not set them.
  let spendRange: Inputs["spendRange"] = null;
  if (historyDays >= 56) {
    const weeks = new Array<number>(8).fill(0);
    for (const r of rows) if (r.amount <= oneOff) { const w = Math.floor((dayDiff(r.date, today) - 1) / 7); if (w >= 0 && w < 8) weeks[w]! += r.amount; }
    weeks.sort((a, b) => a - b);
    spendRange = { low: Math.max(0, Math.round(toCents(weeks[1]!) / 7)), high: Math.max(0, Math.round(toCents(weeks[6]!) / 7)) };
  }
  const spentToday = toCents(all<{ amount: number }>(
    `SELECT t.amount FROM transactions t JOIN bank_accounts a ON a.id = t.account_id WHERE a.tracked = 1 AND t.date = ? AND t.amount > 0 AND t.category NOT IN (${skipSql})`, today, ...SKIP,
  ).reduce((n, r) => n + r.amount, 0));

  const bigOver = Math.max(10_000, dailySpend * 3);
  const recentPurchases = all<{ merchant: string; amount: number; date: string; account_id: string }>(
    `SELECT t.merchant, t.amount, t.date, t.account_id FROM transactions t JOIN bank_accounts a ON a.id = t.account_id
     WHERE a.tracked = 1 AND t.date >= ? AND t.amount > 0 AND t.category NOT IN (${skipSql}) ORDER BY t.amount DESC LIMIT 5`, plusDays(today, -3), ...SKIP,
  ).filter((t) => toCents(t.amount) >= bigOver).map((t) => ({ name: t.merchant, amount: toCents(t.amount), date: t.date, accountId: t.account_id }));

  const lastSync = get<{ s: string | null }>("SELECT MAX(last_sync) AS s FROM bank_items")?.s ?? null;

  return {
    today, accounts: oaccounts, primaryId: primary, pay, recurring, cards, savings,
    dailySpend, spendBasis, historyDays, spendRange, spentToday,
    minBalance: toCents(settings.minBalance ?? 0), minBalanceSet: settings.minBalance !== null,
    lastSync, recentPurchases,
  };
}

export function getOutlook(now = new Date()): OutlookResult {
  if (all("SELECT 1 FROM bank_accounts LIMIT 1").length === 0) return { available: false, reason: "Link your bank on the Spending page to see your outlook." };
  return computeOutlook(gatherInputs(now));
}

/** The 3, 6 and 12 month view. Null until Opus knows your balance, your pay and what you usually spend. */
export function getTrajectory(now = new Date()): Trajectory | null {
  if (all("SELECT 1 FROM bank_accounts LIMIT 1").length === 0) return null;
  return trajectory(gatherInputs(now));
}

/** Late pay, from the page or from Ask. Nothing is saved. */
export function simulateLate(days: unknown, now = new Date()): LatePay {
  const r = simulateLatePay(gatherInputs(now), Number(days));
  if (!r.ok) throw new OutlookError(r.reason);
  return r;
}

export function simulate(body: Record<string, unknown>, now = new Date()) {
  const amount = Number(body.amount);
  if (!Number.isFinite(amount) || amount <= 0) bad("Enter an amount above zero.");
  const i = gatherInputs(now);
  const date = typeof body.date === "string" && body.date ? body.date : i.today;
  const accountId = typeof body.accountId === "string" && body.accountId ? body.accountId : null;
  if (accountId && !i.accounts.some((a) => a.id === accountId)) bad("That account is not linked.");
  const r = simulatePurchase(i, toCents(amount), date, accountId);
  if (!r.ok) throw new OutlookError(r.reason);
  return r;
}

// ---- for the model -----------------------------------------------------------------------------------------------

/**
 * The outlook as plain text for Ask and the briefs. Figures only (no shop history beyond the next payments), worked out
 * by code. The model's job is to explain them, never to redo the arithmetic.
 */
export function outlookSummary(now = new Date()): string {
  const r = getOutlook(now);
  if (!r.available) return `No financial outlook: ${r.reason}`;
  const lines = [
    `Financial outlook (worked out by Opus code; quote these figures, do not recalculate). Today ${r.today}. Currency CAD.`,
    `Status: ${STATUS_LABEL[r.status]}. ${r.headline}`,
    `Why: ${r.reasons.join(" ")}`,
    r.impact ? `Recent change: ${r.impact}` : "",
    `Chequing now: ${fmt(r.cashNow)}. Preferred minimum: ${r.minBalanceSet ? fmt(r.minBalance) : "not set (zero used)"}. Free to spend today without dropping below it in the next 30 days: ${fmt(r.safeToday)}.`,
    r.nextPay ? `Next pay: ${niceDate(r.nextPay.date)}${r.nextPay.amount !== null ? `, about ${fmt(r.nextPay.amount)}` : ""}. Chequing after it: about ${fmt(r.nextPay.balanceAfter)}; free to spend then: ${fmt(r.nextPay.capacityAfter)}.` : "Next pay: unknown.",
    `Lowest projected chequing in 30 days: ${fmt(r.low.balance)} on ${niceDate(r.low.date)}.`,
    r.window ? `Best window for a larger purchase: ${r.window.now ? "now" : `from ${niceDate(r.window.start)}`} to ${niceDate(r.window.end)}, room about ${fmt(r.window.capacity)}. ${r.window.why}` : "No comfortable window for a larger purchase in the next 30 days.",
    `Recommendation: ${r.recommendation}`,
    `Payments in the next 30 days (date, what, amount, account, how sure Opus is of the account):`,
    ...r.obligations.slice(0, 25).map((f) => `- ${f.date} ${f.name} ${fmt(f.amount)} ${f.accountLabel ? `from ${f.accountLabel}` : "account unknown"} (${f.basis})${f.note ? ` [${f.note}]` : ""}`),
    `Accounts: ${r.accounts.map((a) => a.kind === "credit" ? `${a.label} owes ${a.balance === null ? "unknown" : fmt(a.balance)}${a.availableCredit !== null ? `, ${fmt(a.availableCredit)} credit left (not spending money)` : ""}` : `${a.label} ${a.balance === null ? "balance unknown" : fmt(a.balance)}${a.kind === "savings" ? " (savings, set aside)" : ""}`).join("; ")}.`,
    `Horizons: ${r.horizons.map((h) => `${h.label}: in ${fmt(h.income)}, payments ${fmt(h.obligations)}, savings ${fmt(h.savings)}, everyday ${fmt(h.everyday)}, lowest ${fmt(h.lowest)} on ${h.lowestDate}`).join("; ")}.`,
    `Confidence: ${r.confidence}${r.confidenceWhy.length ? ` (${r.confidenceWhy.join(" ")})` : ""}. Balances last synced ${r.lastSync ?? "never"}.`,
  ];
  return lines.filter(Boolean).join("\n");
}

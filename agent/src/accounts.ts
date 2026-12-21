import { all, get, memo } from "./db.js";
import { shares } from "./finance.js";

/**
 * Your linked accounts, named the short way ("Visa •••• 4821") and sorted into what they are for: chequing is where
 * spending money lives, savings is set aside, a credit card is money you owe. Only the last four digits Plaid gives are
 * ever shown; Opus never has, stores or shows a full account number.
 */

export type AccountKind = "chequing" | "savings" | "credit" | "other";
export type AccountBasis = "confirmed" | "historical" | "predicted" | "unknown";

export interface AccountRow {
  id: string; item_id: string; name: string; mask: string; type: string; subtype: string; tracked: number;
  balance_current: number | null; balance_available: number | null; credit_limit: number | null; currency: string | null; balance_at: string | null;
}
export interface Account {
  id: string; itemId: string; type: string; label: string; name: string; mask: string; kind: AccountKind; institution: string; tracked: boolean;
  current: number | null; available: number | null; limit: number | null; currency: string; balanceAt: string | null;
}

export function kindOf(type: string, subtype: string): AccountKind {
  const t = type.toLowerCase(), s = subtype.toLowerCase();
  if (t === "credit") return "credit";
  if (t === "depository") {
    if (/saving|money market|\bcd\b|tfsa|hsa|gic/.test(s)) return "savings";
    return "chequing"; // checking, prepaid, paypal, cash management: money you spend from
  }
  return "other"; // loans and investments: shown, never counted as spending money
}

/** "Visa •••• 4821", "Chequing •••• 0377": the product word people use, plus the last four. */
export function shortName(name: string, kind: AccountKind): string {
  const n = name.toLowerCase();
  const brand = /visa/.test(n) ? "Visa" : /master ?card|\bmc\b/.test(n) ? "Mastercard" : /amex|american express/.test(n) ? "Amex" : null;
  if (kind === "credit") return brand ?? "Credit card";
  if (kind === "savings") return "Savings";
  if (kind === "chequing") return /business/.test(n) ? "Business chequing" : "Chequing";
  return name.trim().slice(0, 24) || "Account";
}
export const labelFor = (name: string, mask: string, kind: AccountKind) => `${shortName(name, kind)}${mask ? ` •••• ${mask.slice(-4)}` : ""}`;

/** "Charged to" for cards, "Withdrawn from" for bank accounts. */
export const verbFor = (kind: AccountKind, incoming = false) => (incoming ? "Deposited to" : kind === "credit" ? "Charged to" : "Withdrawn from");

export function listAccounts(): Account[] {
  const inst = new Map(all<{ id: string; institution: string }>("SELECT id, institution FROM bank_items").map((r) => [r.id, r.institution.replace(/\s*\(demo\)$/, "")]));
  return all<AccountRow>("SELECT * FROM bank_accounts ORDER BY type DESC, name").map((a) => {
    const kind = kindOf(a.type, a.subtype);
    return {
      id: a.id, itemId: a.item_id, type: a.type, label: labelFor(a.name, a.mask, kind), name: a.name, mask: a.mask, kind, institution: inst.get(a.item_id) ?? "", tracked: !!a.tracked,
      current: a.balance_current, available: a.balance_available, limit: a.credit_limit, currency: a.currency ?? "CAD", balanceAt: a.balance_at,
    };
  });
}

export function accountById(id: string | null | undefined): Account | null {
  if (!id) return null;
  return listAccounts().find((a) => a.id === id) ?? null;
}

interface Charge { account_id: string; merchant: string; amount: number; date: string; rank: number }
/** The last 2,000 charges, newest first, grouped by shop. Read once and shared by every subscription until the data changes. */
export const chargesByShop = () => memo("charges-by-shop", () => {
  const by = new Map<string, Charge[]>();
  all<Omit<Charge, "rank">>(
    "SELECT account_id, merchant, amount, date FROM transactions WHERE amount > 0 AND pending = 0 AND category NOT IN ('Transfers', 'Income') ORDER BY date DESC LIMIT 2000",
  ).forEach((t, rank) => { const c = { ...t, rank }; const have = by.get(t.merchant); if (have) have.push(c); else by.set(t.merchant, [c]); });
  return by;
});

export interface SubAccount { accountId: string | null; label: string | null; kind: AccountKind | null; basis: AccountBasis; seen: number }

/**
 * Which account a subscription is paid from, and how sure Opus is:
 * - confirmed: you said so, or the last two bank charges came from the same account
 * - historical: the last charge Opus saw came from this account (only once, or history is mixed)
 * - predicted: no charge matched by price yet, but this shop has charged this account before
 * - unknown: no evidence at all. Opus never guesses an account with nothing behind it.
 */
export function subscriptionAccount(sub: { id: string; name: string; amount: number | null; account_id?: string | null }, accounts = listAccounts()): SubAccount {
  const byId = new Map(accounts.map((a) => [a.id, a]));
  const out = (id: string | null, basis: AccountBasis, seen = 0): SubAccount => {
    const a = id ? byId.get(id) : undefined;
    return a ? { accountId: a.id, label: a.label, kind: a.kind, basis, seen } : { accountId: null, label: null, kind: null, basis: "unknown", seen };
  };
  if (sub.account_id && byId.has(sub.account_id)) return out(sub.account_id, "confirmed");

  const rows = [...chargesByShop()].filter(([shop]) => shares(sub.name, shop)).flatMap(([, r]) => r).sort((a, b) => a.rank - b.rank);
  if (rows.length === 0) return out(null, "unknown");
  const priced = sub.amount === null ? rows : rows.filter((t) => Math.abs(t.amount - sub.amount!) <= Math.max(0.011, sub.amount! * 0.15));
  if (priced.length >= 2 && priced[0]!.account_id === priced[1]!.account_id) return out(priced[0]!.account_id, "confirmed", priced.length);
  if (priced.length >= 1) return out(priced[0]!.account_id, "historical", priced.length);
  return out(rows[0]!.account_id, "predicted", 0);
}

/** The cash account your pay lands in: where most Income deposits went, else the busiest chequing account. */
export function primaryChequing(accounts = listAccounts()): Account | null {
  const cash = accounts.filter((a) => a.kind === "chequing" && a.tracked);
  if (cash.length <= 1) return cash[0] ?? null;
  const pick = (sql: string) => get<{ account_id: string }>(sql)?.account_id;
  const dep = pick("SELECT account_id, COUNT(*) AS n FROM transactions WHERE category = 'Income' AND amount < 0 GROUP BY account_id ORDER BY n DESC LIMIT 1");
  const busy = pick("SELECT account_id, COUNT(*) AS n FROM transactions WHERE amount > 0 GROUP BY account_id ORDER BY n DESC LIMIT 1");
  return cash.find((a) => a.id === dep) ?? cash.find((a) => a.id === busy) ?? cash[0]!;
}

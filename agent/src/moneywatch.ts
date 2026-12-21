import { all } from "./db.js";
import { watchOutlook } from "./outlookwatch.js";
import type { LLM } from "./llm.js";
import { buildFinance } from "./finance.js";
import { buildMoney } from "./spending.js";
import { getPrefs, type Tab } from "./notifications.js";
import { getPayConfig, paydaysBetween, payAmount } from "./pay.js";
import { handle, moneyContext, pruneSeen, type MoneyEvent } from "./moneyalerts.js";
import { expectedFor, periods } from "./work.js";
import { estimateNet } from "./workcheck.js";

/**
 * The money alerts that are not about a new transaction: payday, budget lines filling up, and the problems Opus already
 * shows on the Today page (a bill due soon, a price change, pay that is late, a bank that needs you to sign in again).
 * Runs every 15 minutes and after each bank sync. Each event is raised once.
 */

const usd = (n: number) => `$${n.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const ymd = (d: Date, tz: string) => new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d);

/** How each kind of Today alert becomes a money event. */
export function fromAlert(a: { id: string; title: string; detail: string }): MoneyEvent | null {
  const base = { key: `alert:${a.id}`, message: a.title, facts: { kind: "heads-up from Opus", title: a.title, detail: a.detail }, signals: [] as string[] };
  if (a.id.startsWith("bank-login-")) return { ...base, type: "bills", what: "bank", tab: "budget" as Tab, floor: "notify", essential: true, decided: { level: "notify", why: "Until you sign in again, new purchases won't show up." } };
  if (a.id.startsWith("budget-paylate-")) return { ...base, type: "income", what: "pay-late", tab: "budget" as Tab, floor: "notify", essential: true, signals: ["payday has passed and no deposit has landed"] };
  if (a.id.startsWith("budget-due-")) return { ...base, type: "bills", what: "bill", tab: "subs" as Tab, floor: "quiet", signals: ["a charge is coming up"] };
  if (a.id.startsWith("price-")) return { ...base, type: "bills", what: "price", tab: "subs" as Tab, floor: "notify", signals: ["a subscription charged a different price"] };
  if (a.id.startsWith("budget-over-")) return { ...base, type: "budget", what: "budget", tab: "budget" as Tab, floor: "notify", signals: ["your plan spends more than you earn"] };
  if (a.id.startsWith("budget-goal-")) return { ...base, type: "budget", what: "goal", tab: "budget" as Tab, floor: "quiet", signals: ["a savings goal can't be fully funded this month"] };
  if (a.id.startsWith("budget-extrapay-")) return { ...base, type: "income", what: "extra-pay", tab: "budget" as Tab, floor: "quiet" };
  return null; // everything else already notifies on its own
}

export async function watchMoney(llm: LLM, now = new Date()) {
  const prefs = getPrefs();
  const today = ymd(now, prefs.tz);
  const events: MoneyEvent[] = [];

  // Payday
  const cfg = getPayConfig();
  if (cfg && paydaysBetween(cfg, today, today).length > 0) {
    const each = payAmount(cfg);
    // If Opus has been counting your hours, say what they come to for the period being paid today.
    let hoursNote = "";
    try {
      const prev = periods(now, prefs.tz)?.previous;
      const e = prev && prev.payday === today ? expectedFor(prev, prefs.tz) : null;
      if (e && e.hours > 0 && e.gross !== null) {
        const net = estimateNet(e.gross);
        hoursNote = `. Your ${e.hours}h come to ${usd(e.gross)} before tax${net ? `, about ${usd(net.net)} after` : ""}`;
      }
    } catch { /* hours are optional */ }
    events.push({ key: `payday:${today}`, type: "income", what: "payday", tab: "budget", floor: "notify",
      message: (each ? `Payday today: about ${usd(each)} should arrive` : "Payday today") + hoursNote, facts: { kind: "payday", expected: each }, signals: [],
      decided: { level: "notify", why: "Today is your payday." } });
  }

  // Budget lines filling up: once at 80%, once at 100%, each month.
  try {
    const f = buildFinance(now);
    const money = buildMoney(now, f);
    for (const l of money.lines) {
      if (l.planned <= 0) continue;
      const pct = Math.floor((l.spent / l.planned) * 100);
      const tier = pct >= 100 ? 100 : pct >= 80 ? 80 : 0;
      if (!tier) continue;
      const left = Math.round((l.planned - l.spent) * 100) / 100;
      events.push({ key: `budget:${l.id}:${f.month}:${tier}`, type: "budget", what: "budget", tab: "budget", floor: tier === 100 ? "notify" : "quiet",
        message: tier === 100 ? `${l.name} is over budget: ${usd(l.spent)} of ${usd(l.planned)}` : `${l.name}: ${usd(l.spent)} of ${usd(l.planned)} used (${pct}%)`,
        facts: { kind: "budget line", line: l.name, planned: l.planned, spent: l.spent, percentUsed: pct, left, daysLeftInMonth: f.daysLeft },
        signals: tier === 100 ? [`${usd(-left)} over what you planned`] : [`${usd(left)} left with ${f.daysLeft} days to go`] });
    }
  } catch (e) { console.warn("[money] budget check skipped:", e instanceof Error ? e.message : e); }

  // The heads-ups Opus already shows on Today. Only ones still open, and only the kinds above.
  for (const a of all<{ id: string; title: string; detail: string }>("SELECT id, title, detail FROM alerts WHERE dismissed = 0 AND (id LIKE 'bank-login-%' OR id LIKE 'budget-%' OR id LIKE 'price-%')")) {
    const e = fromAlert(a);
    if (e) events.push(e);
  }

  if (events.length > 0) await handle(llm, events, moneyContext(now, prefs.tz));
  pruneSeen(now);
  // The outlook: is a tight stretch coming, or did one pass? Plain code, no model.
  await watchOutlook(now).catch((e) => console.warn("[outlook]", e instanceof Error ? e.message : e));
}

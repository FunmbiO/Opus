// The financial outlook against scenarios worked out by hand. Run: npm run test:outlook
// Part 1 runs the pure calculation on made-up inputs. Part 2 checks how the inputs are read from a throwaway database.
// Every expected figure below was calculated by hand first (the arithmetic is in the comments); none was copied from output.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-outlook-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const O = await import("../src/outlook.js");
type Inputs = import("../src/outlook.js").Inputs;
type Outlook = import("../src/outlook.js").Outlook;

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const $ = (d: number) => Math.round(d * 100);
const TODAY = "2027-01-04"; // a Monday
const FRESH = "2027-01-04T09:00:00.000Z";
const CHQ = { id: "chq", label: "Chequing •••• 0377", kind: "chequing" as const, limit: null, asOf: FRESH };
const VISA = { id: "visa", label: "Visa •••• 4821", kind: "credit" as const, asOf: FRESH };
const PAYDAYS = ["2027-01-08", "2027-01-22", "2027-02-05", "2027-02-19", "2027-03-05", "2027-03-19", "2027-04-02"];

function inputs(over: Partial<Inputs>): Inputs {
  return {
    today: TODAY, accounts: [{ ...CHQ, balance: $(1000) }], primaryId: "chq",
    pay: { dates: PAYDAYS, amount: $(1500), accountId: "chq", late: null, source: "you" },
    recurring: [], cards: [], savings: [], dailySpend: $(30), spendBasis: "history", historyDays: 60, spentToday: 0,
    minBalance: $(500), minBalanceSet: true, lastSync: FRESH, recentPurchases: [], ...over,
  };
}
const run = (i: Inputs) => { const r = O.computeOutlook(i); assert.ok(r.available, "outlook should be available"); return r as Outlook; };

console.log("Outlook: scenarios");

// A. Comfortable. Chequing $3,000; Visa owes $400, due Jan 20; phone $60 Jan 10 from chequing; Netflix $20 Jan 15 on the Visa.
// $30/day everyday spending, $500 minimum, $1,500 pay on Jan 8 and Jan 22.
// Expected path: Jan 4 2970, 5 2940, 6 2910, 7 2880, 8 (+1500) 4350, 9 4320, 10 (-60) 4230 ... 15 (-20) 4060 ... 20 (-400) 3510, 21 3480, 22 (+1500) 4950.
// Lowest in 30 days: $2,880 on Jan 7. Above $500 by $2,380, well over the cushion (14 x $30 = $420): Comfortable. Safe today = 2880 - 500 = $2,380.
const A = inputs({
  accounts: [{ ...CHQ, balance: $(3000) }, { ...VISA, balance: $(400), limit: $(3000) }],
  recurring: [
    { name: "Phone", amount: $(60), next: "2027-01-10", cycle: "monthly", accountId: "chq", basis: "confirmed", kind: "bill" },
    { name: "Netflix", amount: $(20), next: "2027-01-15", cycle: "monthly", accountId: "visa", basis: "historical", kind: "subscription" },
  ],
  cards: [{ accountId: "visa", owed: $(400), due: "2027-01-20", dueBasis: "history", payFromId: "chq", fixedAmount: null, statement: false }],
});
{
  const r = run(A);
  assert.equal(r.status, "comfortable");
  assert.equal(r.low.balance, $(2880)); assert.equal(r.low.date, "2027-01-07");
  assert.equal(r.safeToday, $(2380));
  assert.equal(r.nextPay?.date, "2027-01-08"); assert.equal(r.nextPay?.balanceAfter, $(4350));
  assert.equal(r.confidence, "high");
  const netflix = r.obligations.find((f) => f.name === "Netflix")!;
  assert.equal(netflix.accountLabel, "Visa •••• 4821"); assert.equal(netflix.basis, "historical");
  assert.equal(r.accounts.find((a) => a.id === "visa")!.availableCredit, $(2600));
  ok("A comfortable: low $2,880 on Jan 7, $2,380 free today, Netflix shown on Visa •••• 4821 (historical), $2,600 credit is not counted as cash");
}

// B. Tight. Chequing $900; Visa owes $700, due Jan 6 (you set it); phone $60 Jan 10; $40/day; $300 minimum.
// Jan 4 860, 5 820, 6 (-700) 80, 7 40, 8 (+1500) 1500. Lowest $40 on Jan 7, under $300 within 14 days: Tight. Nothing free today.
// Window: until Jan 21 the lowest ahead is $920 on Jan 21 (room $620); from Jan 22 the lowest ahead is $1,860 on Feb 4 (room $1,560). 85% of best = $1,326, first reached Jan 22.
const B = inputs({
  accounts: [{ ...CHQ, balance: $(900) }, { ...VISA, balance: $(700), limit: $(3000) }],
  recurring: [{ name: "Phone", amount: $(60), next: "2027-01-10", cycle: "monthly", accountId: "chq", basis: "confirmed", kind: "bill" }],
  cards: [{ accountId: "visa", owed: $(700), due: "2027-01-06", dueBasis: "you", payFromId: "chq", fixedAmount: null, statement: false }],
  dailySpend: $(40), minBalance: $(300),
});
{
  const r = run(B);
  assert.equal(r.status, "tight");
  assert.equal(r.low.balance, $(40)); assert.equal(r.low.date, "2027-01-07");
  assert.equal(r.safeToday, 0);
  assert.equal(r.window?.start, "2027-01-22"); assert.equal(r.window?.capacity, $(1560));
  assert.match(r.window!.why, /pay on Fri, Jan 22/);
  assert.match(r.recommendation, /essentials until your pay on Fri, Jan 8/);
  ok("B tight: low $40 on Jan 7, $0 free today, best window from Jan 22 ($1,560 room), 'essentials until your pay'");
}

// C. Subscriptions clustered before payday. Chequing $600; five charges Jan 5-7 totalling $250; $20/day; $200 minimum.
// Jan 4 580, 5 (-80) 480, 6 (-70-50) 340, 7 (-30-20) 270, 8 (+1500) 1750. Lowest $270: above $200 but by less than the $280 cushion: Stable.
// $250 due before the next pay. Free today: 270 - 200 = $70.
const C = inputs({
  accounts: [{ ...CHQ, balance: $(600) }], dailySpend: $(20), minBalance: $(200),
  recurring: [
    ["Gym", 80, "2027-01-05"], ["Spotify", 70, "2027-01-06"], ["Cloud", 50, "2027-01-06"], ["News", 30, "2027-01-07"], ["Game Pass", 20, "2027-01-07"],
  ].map(([name, amt, next]) => ({ name: name as string, amount: $(amt as number), next: next as string, cycle: "monthly", accountId: "chq", basis: "confirmed" as const, kind: "subscription" as const })),
});
{
  const r = run(C);
  assert.equal(r.status, "stable");
  assert.equal(r.beforeNextPay, $(250));
  assert.equal(r.safeToday, $(70));
  assert.equal(r.low.balance, $(270));
  assert.ok(r.reasons[0]!.startsWith("$250.00 is due before your next pay on Fri, Jan 8 (Gym, Spotify, Cloud)"), r.reasons[0]);
  ok("C clustered subscriptions: $250 before payday named in the reason, low $270, $70 free today, Stable");
}

// D. A large purchase before payments. Same as B, but $350 at Best Buy two days ago (chequing was $1,250 before it).
// Without it: Jan 4 1210, 5 1170, 6 (-700) 430, 7 390, then pay. Lowest $390, above $300 but inside the $560 cushion: Stable.
// With it (B): Tight. So the purchase made the next seven days tighter, and the low ($40 on Jan 7) is under the minimum.
{
  const r = run({ ...B, recentPurchases: [{ name: "Best Buy", amount: $(350), date: "2027-01-02", accountId: "chq" }] });
  assert.equal(r.status, "tight");
  assert.equal(r.impact, "Your recent $350 purchase at Best Buy has made the next seven days tighter. Chequing is projected to fall below your preferred minimum on Thu, Jan 7.");
  const without = run({ ...B, accounts: [{ ...CHQ, balance: $(1250) }, { ...VISA, balance: $(700), limit: $(3000) }] });
  assert.equal(without.status, "stable"); assert.equal(without.low.balance, $(390));
  ok("D large purchase: 'Your recent $350 purchase at Best Buy has made the next seven days tighter…' (Stable without it, Tight with it)");
}

// E. Delayed income. Pay due Jan 1 has not arrived; next pay Jan 15. Chequing $400; rent $350 Jan 10; $25/day; $100 minimum.
// Late pay is left out. Jan 4 375, 5 350, 6 325, 7 300, 8 275, 9 250, 10 (-350) -125: below zero within 7 days: At risk.
// Confidence: late pay takes it from high to medium.
const E = inputs({
  accounts: [{ ...CHQ, balance: $(400) }], dailySpend: $(25), minBalance: $(100),
  pay: { dates: ["2027-01-15", "2027-01-29", "2027-02-12", "2027-02-26", "2027-03-12", "2027-03-26"], amount: $(1500), accountId: "chq", late: "2027-01-01", source: "detected" },
  recurring: [{ name: "Rent", amount: $(350), next: "2027-01-10", cycle: "monthly", accountId: "chq", basis: "confirmed", kind: "bill" }],
});
{
  const r = run(E);
  assert.equal(r.status, "at_risk");
  assert.equal(r.confidence, "medium");
  assert.ok(r.reasons.some((x) => x === "Your pay due Fri, Jan 1 has not arrived, so it is left out until it lands."), r.reasons.join(" | "));
  assert.ok(r.confidenceWhy.includes("A paycheque is late."));
  ok("E delayed income: late pay left out, chequing below zero on Jan 10, At risk, confidence medium with the reason");
}

// F. A big card payment. Chequing $2,000; Visa owes $1,800, due Jan 12; $30/day; $500 minimum.
// Jan 4 1970, 5 1940, 6 1910, 7 1880, 8 (+1500) 3350 ... 11 3260, 12 (-1800) 1430 ... 21 1160, 22 (+1500) 2630.
// Lowest $1,160 on Jan 21; $660 above the minimum, over the $420 cushion: Comfortable.
// The card payment appears once, as a payment from chequing, and is the only obligation in the 30 days.
{
  const r = run(inputs({
    accounts: [{ ...CHQ, balance: $(2000) }, { ...VISA, balance: $(1800), limit: $(5000) }],
    cards: [{ accountId: "visa", owed: $(1800), due: "2027-01-12", dueBasis: "history", payFromId: "chq", fixedAmount: null, statement: false }],
  }));
  assert.equal(r.status, "comfortable");
  assert.equal(r.low.balance, $(1160)); assert.equal(r.low.date, "2027-01-21");
  const pays = r.obligations.filter((f) => f.kind === "card-payment");
  assert.equal(pays.length, 1); assert.equal(pays[0]!.amount, $(1800)); assert.equal(pays[0]!.accountLabel, "Chequing •••• 0377");
  assert.equal(r.horizons.find((h) => h.key === "30")!.obligations, $(1800));
  assert.equal(r.accounts.find((a) => a.id === "visa")!.nextPayment?.date, "2027-01-12");
  ok("F big card payment: $1,800 counted once, from Chequing •••• 0377 on Jan 12; low $1,160 on Jan 21; Comfortable");
}

// G. A high-expense month. Yearly insurance $1,200 on Feb 3; chequing $1,000; $50/day; $250 minimum.
// Next month: Feb 1 2550, 2 2500, 3 (-1200) 1250, 4 1200, 5 (+1500) 2650 ... 18 2000, 19 (+1500) 3450. Lowest next month: $1,200 on Feb 4.
{
  const r = run(inputs({
    accounts: [{ ...CHQ, balance: $(1000) }], dailySpend: $(50), minBalance: $(250),
    recurring: [{ name: "Car insurance", amount: $(1200), next: "2027-02-03", cycle: "yearly", accountId: "chq", basis: "confirmed", kind: "bill" }],
  }));
  const next = r.horizons.find((h) => h.key === "next")!;
  assert.equal(next.from, "2027-02-01"); assert.equal(next.to, "2027-02-28");
  assert.equal(next.obligations, $(1200)); assert.equal(next.lowest, $(1200)); assert.equal(next.lowestDate, "2027-02-04");
  assert.equal(next.income, $(3000));
  assert.equal(r.status, "stable"); // this month's low is $800 on Jan 7: $550 over the minimum, under the $700 cushion
  ok("G high-expense month: next month shows the $1,200 insurance, 2 paydays, lowest $1,200 on Feb 4");
}

// H. A temporary shortage. Chequing $300; a $500 bill on Jan 5 before the Jan 8 pay. Scheduled payments alone go to -$200: At risk.
{
  const r = run(inputs({
    accounts: [{ ...CHQ, balance: $(300) }], dailySpend: $(20), minBalance: $(0), minBalanceSet: false,
    recurring: [{ name: "Tuition instalment", amount: $(500), next: "2027-01-05", cycle: "unknown", accountId: "chq", basis: "confirmed", kind: "bill" }],
  }));
  assert.equal(r.status, "at_risk");
  assert.ok(r.reasons.includes("Scheduled payments alone take chequing to -$200.00 on Tue, Jan 5, before any everyday spending."), r.reasons.join(" | "));
  assert.match(r.recommendation, /Opus will not move money for you/);
  ok("H temporary shortage: -$200 on Jan 5 from scheduled payments alone, At risk, advice never moves money");
}

// I. Reserved savings. Chequing $500, savings $5,000; $300 to savings on payday; $1,000 pay; $20/day; no minimum set.
// Savings is not spending money: cash now $500. Jan 4 480, 5 460, 6 440, 7 420, 8 (+1000 -300) 1100. Lowest $420. Free today $420.
{
  const r = run(inputs({
    accounts: [{ ...CHQ, balance: $(500) }, { id: "sav", label: "Savings •••• 5518", kind: "savings", balance: $(5000), limit: null, asOf: FRESH }],
    pay: { dates: PAYDAYS, amount: $(1000), accountId: "chq", late: null, source: "you" },
    savings: [{ name: "Set aside for savings", amount: $(300), date: "2027-01-08" }],
    dailySpend: $(20), minBalance: 0, minBalanceSet: false,
  }));
  assert.equal(r.cashNow, $(500));
  assert.equal(r.safeToday, $(420));
  assert.equal(r.series[4]!.expected, $(1100));
  assert.equal(r.series[4]!.committed, $(1500)); // savings is a plan, not a bill: left out of the must-pay line
  assert.equal(r.status, "comfortable");
  ok("I reserved savings: the $5,000 savings is not counted as cash; $300 set aside on payday; $420 free today");
}

// J. Recurring dates: monthly on the 31st falls on the last day of shorter months; weekly steps 7 days.
{
  const flows = O.flowsFor(inputs({
    recurring: [
      { name: "Rent", amount: $(900), next: "2027-01-31", cycle: "monthly", accountId: "chq", basis: "confirmed", kind: "bill" },
      { name: "Lessons", amount: $(40), next: "2027-01-06", cycle: "weekly", accountId: null, basis: "unknown", kind: "subscription" },
    ],
  }));
  assert.deepEqual(flows.filter((f) => f.name === "Rent").map((f) => f.date), ["2027-01-31", "2027-02-28", "2027-03-31"]);
  assert.equal(flows.filter((f) => f.name === "Lessons").length, 13); // Jan 6 + 12 more weeks inside 90 days (to Apr 3)
  assert.equal(flows.find((f) => f.name === "Lessons")!.accountLabel, null);
  ok("J dates: the 31st becomes Feb 28 then Mar 31; weekly charges step 7 days; an unknown account stays unknown (never guessed)");
}

// K. No chequing or no balances: no forecast rather than a made-up one.
{
  const r1 = O.computeOutlook(inputs({ accounts: [{ ...VISA, balance: $(100), limit: $(1000) }] }));
  assert.equal(r1.available, false);
  const r2 = O.computeOutlook(inputs({ accounts: [{ ...CHQ, balance: null }] }));
  assert.equal(r2.available, false);
  ok("K no chequing or no balances yet: says so instead of forecasting");
}


console.log("\nOutlook: late pay, later purchases, goals and the year ahead");
// L1. Chequing $700, $400 rent on Jan 10, $30/day, $1,500 due Jan 8, $500 minimum. On time the low is $580 on Jan 7.
// A week late: 8th 550, 9th 520, 10th 520-400-30 = 90, 11th 60, 12th 30, 13th 0, 14th -30, 15th +1500-30 = 1440.
{
  const i = inputs({ accounts: [{ ...CHQ, balance: $(700) }], recurring: [{ name: "Rent", amount: $(400), next: "2027-01-10", cycle: "monthly", accountId: "chq", basis: "confirmed", kind: "bill" }] });
  const s = O.simulateLatePay(i, 7);
  assert.ok(s.ok);
  assert.equal(s.before.low, $(580)); assert.equal(s.after.low, $(-30)); assert.equal(s.after.lowDate, "2027-01-14"); assert.equal(s.newDate, "2027-01-15");
  assert.equal(s.staysAboveMin, false); assert.deepEqual(s.atRisk, [{ date: "2027-01-10", name: "Rent", amount: $(400) }]);
  assert.equal(O.simulateLatePay(i, 0).ok, false); assert.equal(O.simulateLatePay({ ...i, pay: null }, 7).ok, false);
  ok("L1 pay a week late: lowest -$30 on Jan 14, rent falls while waiting");
}
// L2. Break-even: $420 every 14 days against $30/day, starting at $1,000. The day before each payday is $880, for ever.
// $1,000 on Feb 20 (47 days out): the next day before payday, Mar 4, is 880 - 1000 = -$120. Judging only 30 days would call it fine.
{
  const i = inputs({ pay: { dates: PAYDAYS, amount: $(420), accountId: "chq", late: null, source: "you" } });
  const s = O.simulatePurchase(i, $(1000), "2027-02-20", "chq");
  assert.ok(s.ok);
  assert.equal(s.after.low, $(-120)); assert.equal(s.after.lowDate, "2027-03-04"); assert.equal(s.staysAboveMin, false);
  ok("L2 a purchase more than 30 days out is judged on the month after it");
}
// L3. $1,800 on a Visa due Jan 20 with $400 owed. Chequing 8th 2350, 19th 2020, 20th 2020-30-400-1800 = -210, 21st -240.
// Bought on Jan 21 it is due Feb 20 instead, two paydays later, and chequing never drops below 880.
{
  const i = inputs({ accounts: [{ ...CHQ, balance: $(1000) }, { ...VISA, balance: $(400), limit: $(5000) }], cards: [{ accountId: "visa", owed: $(400), due: "2027-01-20", dueBasis: "you", payFromId: "chq", fixedAmount: null, statement: false }] });
  const s = O.simulatePurchase(i, $(1800), TODAY, "visa");
  assert.ok(s.ok);
  assert.equal(s.after.low, $(-240)); assert.equal(s.after.lowDate, "2027-01-21"); assert.equal(s.betterDate, "2027-01-21");
  ok("L3 on a card, the better date is the one that moves it to the next bill");
}
// L4. $600 against $300 a month of savings is two months of it.
{
  const s = O.simulatePurchase(inputs({ accounts: [{ ...CHQ, balance: $(5000) }], savings: [{ name: "Set aside for savings", amount: $(300), date: "2027-01-08" }, { name: "Set aside for savings", amount: $(300), date: "2027-02-05" }] }), $(600), TODAY, "chq");
  assert.ok(s.ok);
  assert.equal(s.goalNote, "That is about 2 months of what you set aside for savings ($300 a month).");
  ok("L4 a purchase is compared with what you set aside for goals");
}
// L5. Three months from Jan 4 is Apr 4: 91 days of spending, 7 paydays of $1,500, starting from $1,000.
// $30/day: 1000 + 10500 - 2730 = 8770. Heavy weeks at $40: 7860. Light weeks at $25: 9225.
{
  const dates = Array.from({ length: 27 }, (_, k) => O.plusDays("2027-01-08", 14 * k));
  const t = O.trajectory(inputs({ pay: { dates, amount: $(1500), accountId: "chq", late: null, source: "you" }, spendRange: { low: $(25), high: $(40) } }))!;
  const m3 = t.marks[0]!;
  assert.deepEqual([m3.date, m3.expected, m3.careful, m3.hopeful], ["2027-04-04", $(8770), $(7860), $(9225)]);
  assert.equal(t.months.length, 12); assert.ok(t.marks.every((m) => m.careful <= m.expected && m.expected <= m.hopeful));
  assert.equal(O.trajectory(inputs({ pay: null })), null);
  ok("L5 three months out on three paths: $7,860, $8,770, $9,225");
}

console.log("\nOutlook: purchase simulator");
// S1. Scenario A, $2,000 from chequing today: lowest becomes 2880 - 2000 = $880 on Jan 7, above $500.
{
  const s = O.simulatePurchase(A, $(2000), TODAY, "chq");
  assert.ok(s.ok);
  assert.equal(s.after.low, $(880)); assert.equal(s.staysAboveMin, true);
  assert.match(s.verdict, /^Based on your balances and scheduled payments, chequing stays above your \$500 minimum: the lowest point would be \$880\.00 on Thu, Jan 7\./);
  assert.ok(!/afford/i.test(s.verdict + s.caveat));
  ok("S1 $2,000 today: lowest $880 on Jan 7, stays above the minimum (no 'you can afford it' wording)");
}
// S2. $2,600 today: 2880 - 2600 = $280, under $500. Bought Jan 5-7 it is the same; bought on payday Jan 8 the lowest ahead is
// min(2880 before it, 3480 - 2600 = 880 on Jan 21) = $880. So the first better date is Jan 8.
{
  const s = O.simulatePurchase(A, $(2600), TODAY, "chq");
  assert.ok(s.ok);
  assert.equal(s.after.low, $(280)); assert.equal(s.staysAboveMin, false); assert.equal(s.betterDate, "2027-01-08");
  assert.match(s.verdict, /Waiting until Fri, Jan 8 keeps you above it\./);
  ok("S2 $2,600 today: lowest $280, under the minimum; suggests waiting until payday Jan 8");
}
// S3. $500 on the Visa: counted when the card is paid (Jan 20), not today. Lowest stays $2,880; $2,100 credit left.
{
  const s = O.simulatePurchase(A, $(500), TODAY, "visa");
  assert.ok(s.ok);
  assert.equal(s.onCredit, true); assert.equal(s.after.low, $(2880));
  assert.equal(s.creditNote, "Leaves $2,100.00 of credit on Visa •••• 4821. Credit is not spending money: it is paid back from chequing.");
  const over = O.simulatePurchase(A, $(3000), TODAY, "visa");
  assert.ok(over.ok); assert.match(over.creditNote!, /more than the \$2,600\.00 of credit left/);
  ok("S3 on the Visa: hits chequing on the Jan 20 due date; credit left shown; over-limit warned, never 'use credit to afford it'");
}
// S4. Bad input
{
  assert.equal(O.simulatePurchase(A, 0, TODAY, "chq").ok, false);
  assert.equal(O.simulatePurchase(A, $(10), "2027-06-01", "chq").ok, false);
  ok("S4 zero amounts and far-off dates are refused");
}

// ---- Part 2: reading inputs from the database ---------------------------------------------------------------------
console.log("\nOutlook: reading the database");
const { run: sql, kvSet } = await import("../src/db.js");
const { config } = await import("../src/config.js");
const D = await import("../src/outlookdata.js");
const Acc = await import("../src/accounts.js");
config.mock = false;
kvSet("notify_prefs", JSON.stringify({ tz: "America/Halifax" }));
const now = new Date("2027-01-04T15:00:00Z"); // 11:00 in Halifax
const at = "2027-01-04T14:00:00.000Z";
sql("INSERT INTO bank_items (id, institution, access_token, last_sync, created_at) VALUES ('it', 'TD Canada Trust', 'x', ?, ?)", at, at);
const acct = (id: string, name: string, mask: string, type: string, subtype: string, cur: number | null, avail: number | null, limit: number | null) =>
  sql("INSERT INTO bank_accounts (id, item_id, name, mask, type, subtype, tracked, created_at, balance_current, balance_available, credit_limit, currency, balance_at) VALUES (?, 'it', ?, ?, ?, ?, 1, ?, ?, ?, ?, 'CAD', ?)", id, name, mask, type, subtype, at, cur, avail, limit, at);
acct("visa", "TD Cash Back Visa", "4821", "credit", "credit card", 800, 2187.6, 3000);
acct("chq", "TD Every Day Chequing", "0377", "depository", "checking", 1460.25, 1453.4, null);
acct("sav", "TD ePremium Savings", "5518", "depository", "savings", 2300, 2300, null);
let tid = 0;
const tx = (account: string, date: string, amount: number, merchant: string, category: string, pending = 0) =>
  sql("INSERT INTO transactions (id, account_id, date, amount, merchant, raw_name, category, pending, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", `t${++tid}`, account, date, amount, merchant, merchant.toUpperCase(), category, pending, at, at);
// Netflix twice on the Visa at its price; Spotify once on chequing; the gym once on the Visa at a different price.
tx("visa", "2026-11-15", 20.99, "Netflix", "Subscriptions"); tx("visa", "2026-12-15", 20.99, "Netflix", "Subscriptions");
tx("chq", "2026-12-20", 11.99, "Spotify", "Subscriptions");
tx("visa", "2026-12-01", 15, "GoodLife Fitness", "Subscriptions");
// Card paid Dec 14 from chequing ($300 each side).
tx("visa", "2026-12-14", -300, "Payment - thank you", "Transfers"); tx("chq", "2026-12-14", 300, "TD Visa payment", "Transfers");
// Pay
tx("chq", "2026-12-24", -1200, "Payroll", "Income"); tx("chq", "2026-12-10", -1200, "Payroll", "Income");
// Everyday spending over 60 days: 30 x $40 = $1,200, plus a one-off $900 laptop that should not count.
for (let k = 0; k < 30; k++) tx(k % 2 ? "visa" : "chq", new Date(Date.UTC(2026, 10, 6 + 2 * k)).toISOString().slice(0, 10), 40, "Sobeys", "Groceries");
tx("visa", "2026-12-28", 900, "Best Buy", "Shopping");
const sub = (id: string, name: string, amount: number, next: string, cycle = "monthly", account: string | null = null) =>
  sql("INSERT INTO subscriptions (id, name, amount, cycle, monthly_equivalent, next_charge, status, updated_at, account_id) VALUES (?, ?, ?, ?, ?, ?, 'active', ?, ?)", id, name, amount, cycle, amount, next, at, account);
sub("netflix", "Netflix", 20.99, "2027-01-15"); sub("spotify", "Spotify", 11.99, "2027-01-20"); sub("gym", "GoodLife Fitness", 25, "2027-01-02");
sub("hydro", "NB Power", 95, "2027-01-18"); sub("phone", "Fido", 62.5, "2027-01-09", "monthly", "chq");

{
  const accts = Acc.listAccounts();
  assert.deepEqual(accts.map((a) => a.label).sort(), ["Chequing •••• 0377", "Savings •••• 5518", "Visa •••• 4821"]);
  assert.deepEqual(accts.map((a) => a.kind).sort(), ["chequing", "credit", "savings"]);
  assert.equal(Acc.verbFor("credit"), "Charged to"); assert.equal(Acc.verbFor("chequing"), "Withdrawn from");
  ok("labels: Visa •••• 4821, Chequing •••• 0377, Savings •••• 5518; 'Charged to' for cards, 'Withdrawn from' for chequing");
}
{
  const basis = (id: string) => { const s = Acc.subscriptionAccount({ id, ...{ netflix: { name: "Netflix", amount: 20.99 }, spotify: { name: "Spotify", amount: 11.99 }, gym: { name: "GoodLife Fitness", amount: 25 }, hydro: { name: "NB Power", amount: 95 }, phone: { name: "Fido", amount: 62.5, account_id: "chq" } }[id]! }); return `${s.basis}:${s.label ?? "-"}`; };
  assert.equal(basis("netflix"), "confirmed:Visa •••• 4821");    // two charges at its price, same card
  assert.equal(basis("spotify"), "historical:Chequing •••• 0377"); // one charge seen
  assert.equal(basis("gym"), "predicted:Visa •••• 4821");         // the shop charged the Visa, but not at this price
  assert.equal(basis("hydro"), "unknown:-");                       // nothing in the bank: no guess
  assert.equal(basis("phone"), "confirmed:Chequing •••• 0377");   // you set it
  ok("which account pays: confirmed (2 matching charges or you said), historical (1), predicted (shop only), unknown (no evidence, no guess)");
}
{
  const i = D.gatherInputs(now);
  assert.equal(i.today, "2027-01-04");
  assert.equal(i.accounts.find((a) => a.id === "chq")!.balance, 145340);   // available, which already takes off pending
  assert.equal(i.accounts.find((a) => a.id === "visa")!.balance, 81240);   // 3000 - 2187.60: owed with pending
  assert.equal(i.accounts.find((a) => a.id === "sav")!.kind, "savings");
  const card = i.cards[0]!;
  assert.equal(card.owed, 81240); assert.equal(card.due, "2027-01-14"); assert.equal(card.dueBasis, "history"); assert.equal(card.payFromId, "chq");
  // Gym was due Jan 2 and not seen since Dec 1: the monthly roll moves it to Feb 2 inside the forecast, not today.
  assert.equal(i.recurring.find((r) => r.name === "GoodLife Fitness")!.next, "2027-01-02");
  assert.ok(!O.flowsFor(i).some((f) => f.name === "GoodLife Fitness" && f.date < "2027-01-04"));
  // History: first transaction Nov 6 (59 days back), $1,200 of groceries kept, the $900 one-off left out
  // (one-off = over the larger of $250 and 20% of $2,100). 120000 / 59 = 2033.9 -> 2034 cents a day.
  assert.equal(i.historyDays, 59); assert.equal(i.dailySpend, 2034); assert.equal(i.spendBasis, "history");
  assert.equal(i.minBalanceSet, false);
  ok("reads balances (available, owed incl. pending), card due Jan 14 from the Dec 14 payment, paid from chequing, $20.34/day without the one-off");
}
{
  D.setOutlookSettings({ minBalance: 250, card: { accountId: "visa", dueDay: 22, payFrom: "chq", amount: "" } });
  const i = D.gatherInputs(now);
  assert.equal(i.minBalance, 25000); assert.equal(i.minBalanceSet, true);
  assert.equal(i.cards[0]!.due, "2027-01-22"); assert.equal(i.cards[0]!.dueBasis, "you");
  assert.throws(() => D.setOutlookSettings({ card: { accountId: "visa", dueDay: 40 } }), /1 to 31/);
  assert.throws(() => D.setOutlookSettings({ card: { accountId: "chq", dueDay: 4 } }), /not linked/);
  assert.throws(() => D.setOutlookSettings({ minBalance: -5 }), /zero or more/);
  const r = D.getOutlook(now);
  assert.ok(r.available);
  assert.equal(r.obligations.find((f) => f.kind === "card-payment")!.date, "2027-01-22");
  ok("your settings win: $250 minimum and a due day of 22; bad values are refused");
}
{
  const s = D.simulate({ amount: 200, accountId: "chq" }, now);
  assert.equal(s.amount, 20000); assert.equal(s.account, "Chequing •••• 0377");
  assert.throws(() => D.simulate({ amount: 50, accountId: "nope" }, now), /not linked/);
  ok("simulate through the data layer: account by id, unknown accounts refused");
}

{
  const B = await import("../src/brief.js");
  const { buildFinance } = await import("../src/finance.js");
  const first = B.moneySections(now, buildFinance(now), "America/Halifax");
  assert.ok(first.parts[0]!.startsWith("Outlook: "), first.parts[0]);
  // Due this week (Jan 4-10): only Fido, $62.50 on Sat Jan 9, from chequing because you set it. Nothing invented for the rest.
  assert.ok(first.parts.includes("Due this week: Fido $62.50 Sat (Chequing •••• 0377)."), first.parts.join(" | "));
  assert.ok(!first.parts.some((x) => x.startsWith("Savings:")), "no goals, no savings section");
  assert.ok(!first.parts.some((x) => x.startsWith("Changes:")), "first brief: nothing to compare with");
  const r = D.getOutlook(now);
  assert.ok(r.available);
  const calm = r.status === "comfortable" || r.status === "stable";
  const next = B.moneySections(new Date(now.getTime() + 86_400_000), buildFinance(now), "America/Halifax");
  if (calm) assert.match(next.parts[0]!, /^Outlook: (Comfortable|Stable), as before\. About \$[\d,]+ is free to spend today\.$/);
  else assert.ok(next.parts[0]!.startsWith(`Outlook: ${r.label}.`));
  ok(`brief: Outlook first, 'Due this week' with accounts, empty sections left out, unchanged outlook shortened (${r.label})`);
}
console.log(`\n${n} groups passed`);

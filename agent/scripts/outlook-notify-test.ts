// Outlook notifications: once per problem, louder only when it gets worse, resolved when it passes. Run: npm run test:outlook-notify
// Throwaway database; outlooks come from the same hand-checked scenarios as outlook-test.ts. Nothing is pushed.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-outlook-notify-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { all, kvSet, run } = await import("../src/db.js");
const { config } = await import("../src/config.js");
const O = await import("../src/outlook.js");
const W = await import("../src/outlookwatch.js");
type Inputs = import("../src/outlook.js").Inputs;
config.mock = true; // saved to the bell, never pushed

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const $ = (d: number) => Math.round(d * 100);
const FRESH = "2027-01-04T09:00:00.000Z";
const CHQ = { id: "chq", label: "Chequing •••• 0377", kind: "chequing" as const, limit: null, asOf: FRESH };
const VISA = { id: "visa", label: "Visa •••• 4821", kind: "credit" as const, asOf: FRESH };
const PAYDAYS = ["2027-01-08", "2027-01-22", "2027-02-05", "2027-02-19", "2027-03-05", "2027-03-19", "2027-04-02"];
const base = (over: Partial<Inputs>): Inputs => ({
  today: "2027-01-04", accounts: [{ ...CHQ, balance: $(3000) }], primaryId: "chq",
  pay: { dates: PAYDAYS, amount: $(1500), accountId: "chq", late: null, source: "you" },
  recurring: [], cards: [], savings: [], dailySpend: $(30), spendBasis: "history", historyDays: 60, spentToday: 0,
  minBalance: $(500), minBalanceSet: true, lastSync: FRESH, recentPurchases: [], ...over,
});
const card = (owed: number, due: string) => ({ accountId: "visa", owed: $(owed), due, dueBasis: "you" as const, payFromId: "chq", fixedAmount: null, statement: false });
// Comfortable (scenario A without extras), Tight (scenario B), Tightening, At risk (scenario E).
const COMFY = base({});
const TIGHT = base({ accounts: [{ ...CHQ, balance: $(900) }, { ...VISA, balance: $(700), limit: $(3000) }], cards: [card(700, "2027-01-06")], dailySpend: $(40), minBalance: $(300) });
// Tight with room to fall: $1,500 minimum. Chequing $2,000: Jan 4 1960, 5 1920, 6 (-700) 1180, 7 1140 (< 1500 within 14 days).
// $1,800 instead: Jan 7 940, a $200 drop (over the $114 = 10% threshold and the $100 floor): materially worse.
const T2 = (chq: number) => base({ accounts: [{ ...CHQ, balance: $(chq) }, { ...VISA, balance: $(700), limit: $(3000) }], cards: [card(700, "2027-01-06")], dailySpend: $(40), minBalance: $(1500) });
const TIGHTER = base({ accounts: [{ ...CHQ, balance: $(870) }, { ...VISA, balance: $(700), limit: $(3000) }], cards: [card(700, "2027-01-06")], dailySpend: $(40), minBalance: $(300) });
// Scenario D: the same as TIGHT but before a $350 Best Buy purchase (Stable), and after it with the purchase noted.
const D_BEFORE = base({ accounts: [{ ...CHQ, balance: $(1250) }, { ...VISA, balance: $(700), limit: $(3000) }], cards: [card(700, "2027-01-06")], dailySpend: $(40), minBalance: $(300) });
const D_AFTER = { ...TIGHT, recentPurchases: [{ name: "Best Buy", amount: $(350), date: "2027-01-03", accountId: "chq" }] };
const AT_RISK = base({
  accounts: [{ ...CHQ, balance: $(400) }], dailySpend: $(25), minBalance: $(100),
  pay: { dates: ["2027-01-15", "2027-01-29", "2027-02-12"], amount: $(1500), accountId: "chq", late: "2027-01-01", source: "detected" },
  recurring: [{ name: "Rent", amount: $(350), next: "2027-01-10", cycle: "monthly", accountId: "chq", basis: "confirmed", kind: "bill" }],
});
// Tightening: low under the minimum only after day 14. Chequing $1,000, a $1,600 card payment on Jan 20, $30/day, $500 minimum.
// Jan 7 880, Jan 8 2350 ... Jan 19 2020, Jan 20 (-1600) 390 (< 500, day 16), Jan 21 360, Jan 22 1830: Tightening.
const TIGHTENING = base({ accounts: [{ ...CHQ, balance: $(1000) }, { ...VISA, balance: $(1600), limit: $(3000) }], cards: [card(1600, "2027-01-20")] });

const st = (i: Inputs) => { const r = O.computeOutlook(i); assert.ok(r.available); return r; };
assert.equal(st(COMFY).status, "comfortable"); assert.equal(st(TIGHT).status, "tight"); assert.equal(st(AT_RISK).status, "at_risk"); assert.equal(st(TIGHTENING).status, "tightening");
assert.equal(st(TIGHTER).status, "tight"); assert.equal(st(T2(2000)).status, "tight"); assert.equal(st(T2(1800)).status, "tight"); assert.equal(st(D_BEFORE).status, "stable");

const T0 = new Date("2027-01-04T15:00:00Z");
const later = (h: number) => new Date(T0.getTime() + h * 3_600_000);
const watch = (i: Inputs, at = T0) => W.watchOutlook(at, () => O.computeOutlook(i));
const notes = () => all<{ title: string; body: string; level: string | null; urgent: number; read_at: string | null; resolved_at: string | null; key: string | null }>("SELECT title, body, level, urgent, read_at, resolved_at, key FROM notifications ORDER BY id");
const reset = () => { run("DELETE FROM notifications"); run("DELETE FROM kv WHERE key = 'outlook-watch'"); };

console.log("Outlook notifications");

// 1. Comfortable: silence.
assert.equal((await watch(COMFY)).sent, null);
assert.equal(notes().length, 0);
ok("comfortable: no notification");

// 2. Worse to Tight: one important notification with the reason and what to do.
{
  const r = await watch(TIGHT, later(1));
  assert.equal(r.sent, "problem"); assert.equal(r.level, "notify");
  const [x] = notes();
  assert.equal(x!.title, "Outlook: Tight"); assert.equal(x!.key, "outlook"); assert.equal(x!.read_at, null);
  assert.match(x!.body, /The next two weeks are tight\. Chequing is projected to reach \$40\.00 on Thu, Jan 7\./);
  ok("Comfortable to Tight: one 'important' notification with the low point and advice");
}

// 3. The same picture five more times (syncs every few minutes): nothing new.
for (let k = 2; k <= 6; k++) assert.equal((await watch(TIGHT, later(k))).sent, null);
assert.equal(notes().length, 1);
ok("same Tight outlook on five more syncs: no repeats");

// 4. A little worse: low $10 instead of $40 is under the $100 threshold: quiet.
assert.equal((await watch(TIGHTER, later(8))).sent, null);
assert.equal(notes().length, 1);
ok("a small change ($40 to $10 low) is not news: quiet");

// 5. Materially worse: held back inside 24 hours, said once after.
reset();
assert.equal((await watch(T2(2000), T0)).sent, "problem");
assert.equal((await watch(T2(1800), later(9))).sent, null);
{
  const r = await watch(T2(1800), later(25));
  assert.equal(r.sent, "problem");
  assert.equal(notes().length, 2);
  const why = all<{ why: string }>("SELECT why FROM notifications ORDER BY id DESC LIMIT 1")[0]!.why;
  assert.equal(why, "Lowest point now $940.00 on Thu, Jan 7 (was $1,140.00 on Thu, Jan 7).");
  assert.equal((await watch(T2(1800), later(50))).sent, null);
}
ok("materially worse ($1,140 to $940 low): waits out the 24h cooldown, then one update; not repeated");

// 6. Escalation to At risk is urgent and skips the cooldown.
{
  const r = await watch(AT_RISK, later(26));
  assert.equal(r.sent, "problem"); assert.equal(r.level, "urgent");
  const last = notes().at(-1)!;
  assert.equal(last.title, "Outlook: At risk"); assert.equal(last.urgent, 1);
  ok("Tight to At risk: urgent at once, cooldown or not");
}

// 7. Recovery: open outlook alerts are resolved and one quiet note says so.
{
  const r = await watch(COMFY, later(30));
  assert.equal(r.sent, "resolved"); assert.equal(r.level, "quiet");
  const open = notes().filter((x) => x.key === "outlook" && !x.resolved_at);
  assert.equal(open.length, 0);
  const last = notes().at(-1)!;
  assert.equal(last.title, "Outlook: Comfortable again"); assert.ok(last.read_at, "quiet notes do not badge");
  assert.equal((await watch(COMFY, later(31))).sent, null);
  ok("back to Comfortable: earlier alerts marked resolved, one quiet 'Comfortable again', then silence");
}

// 8. A recent big purchase that made things worse: said in its own words, once.
reset();
assert.equal((await watch(D_BEFORE, T0)).sent, null);
{
  const r = await watch(D_AFTER, later(1));
  assert.equal(r.sent, "impact"); assert.equal(r.level, "notify");
  assert.ok(r.body!.startsWith("Your recent $350 purchase at Best Buy has made the next seven days tighter. Chequing is projected to fall below your preferred minimum on Thu, Jan 7."), String(r.body));
  assert.equal((await watch(D_AFTER, later(2))).sent, null);
  assert.equal(notes().length, 1);
  ok("Stable, then a $350 purchase: 'Your recent $350 purchase at Best Buy has made the next seven days tighter…' once");
}

// 9. Tightening is informational: in the bell, no buzz, no badge.
reset();
{
  const r = await watch(TIGHTENING, T0);
  assert.equal(r.sent, "problem"); assert.equal(r.level, "quiet");
  assert.ok(notes()[0]!.read_at);
  ok("Tightening: saved quietly (informational), no badge");
}

// 10. Budget alerts turned off: Tight stays quiet; At risk still gets through.
reset();
kvSet("notify_prefs", JSON.stringify({ money: { types: { spending: true, income: true, bills: true, budget: false } } }));
assert.equal((await watch(TIGHT, T0)).sent, null);
assert.equal((await watch(AT_RISK, later(1))).sent, "problem");
run("DELETE FROM kv WHERE key = 'notify_prefs'");
ok("budget alerts off: Tight is not sent, At risk still is");

// 11. Two checks at once (a sync and the timer) never both notify.
reset();
{
  await Promise.all([watch(TIGHT, T0), watch(TIGHT, T0), watch(TIGHT, T0)]);
  assert.equal(notes().length, 1);
  ok("a sync and the 15-minute timer landing together give one notification");
}

// 12. What the brief reports as changed.
{
  const r = O.computeOutlook(TIGHT);
  assert.equal(W.outlookChange(r, { status: "stable", low: $(390), lowDate: "2027-01-07" }), "Your outlook moved from Stable to Tight.");
  assert.equal(W.outlookChange(r, { status: "tight", low: $(45), lowDate: "2027-01-07" }), null);
  assert.equal(W.outlookChange(r, { status: "tight", low: $(400), lowDate: "2027-01-07" }), "Your lowest projected balance fell to $40.00 on Thu, Jan 7 (was $400.00).");
  assert.equal(W.outlookChange(r, null), null);
  ok("brief changes: status moves and big low-point moves are reported; small ones and first runs are not");
}

console.log(`\n${n} groups passed`);

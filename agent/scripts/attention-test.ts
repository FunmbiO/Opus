// What deserves attention, and the one timeline, against a made-up life with fixed dates. Run: npm run test:attention
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-attention-"));
Object.assign(process.env, { DB_PATH: join(dir, "t.db"), OPUS_KEY_DIR: join(dir, "keys"), HOME: dir, MOCK: "1" });
const { run, get, all, kvSet } = await import("../src/db.js");
const N = await import("../src/notifications.js");
N.setPrefs({ tz: "America/Halifax" });
const A = await import("../src/attention.js");
const V = await import("../src/overview.js");
const { setProgress } = await import("../src/clients.js");

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const now = new Date("2027-01-04T15:00:00Z"); // Monday, 11:00 in Halifax
const at = (days: number) => new Date(now.getTime() + days * 86_400_000).toISOString();
const items = () => V.buildOverview(now).attention;
const find = (start: string) => items().find((i) => i.id.startsWith(start));

console.log("Attention: a quiet life");
{
  assert.deepEqual(items(), []);
  assert.equal((await V.watchAttention(now)).told, 0);
  ok("nothing going on means an empty list, not filler");
}

console.log("\nAttention: calendar and timeline");
{
  kvSet("cal_events", JSON.stringify([
    { title: "Dentist", start: "2027-01-05T14:00:00.000Z", end: "2027-01-05T15:00:00.000Z", allDay: false, location: "Main St" },
    { title: "Client call", start: "2027-01-05T14:30:00.000Z", end: "2027-01-05T15:30:00.000Z", allDay: false, location: "" },
    { title: "dentist", start: "2027-01-05T14:00:00.000Z", end: "2027-01-05T15:00:00.000Z", allDay: false, location: "" },
    { title: "Lunch", start: "2027-01-05T15:30:00.000Z", end: "2027-01-05T16:30:00.000Z", allDay: false, location: "" },
    { title: "Holiday", start: "2027-01-05T04:00:00.000Z", end: "2027-01-06T04:00:00.000Z", allDay: true, location: "" },
  ]));
  const c = find("clash:")!;
  assert.ok(c); assert.equal(c.when, "2027-01-05"); assert.match(c.detail, /10:00/); assert.equal(c.lane, "act");
  assert.equal(A.clashes([{ title: "A", start: "1", end: "2", allDay: true, location: "" }]).length, 0);
  assert.ok(!items().some((i) => /Lunch|Holiday/.test(i.title)), "touching events and all-day events are not clashes");
  run("INSERT INTO reminders (text, due_at, created_at) VALUES ('Call the bank', ?, ?)", "2027-01-05T13:00:00.000Z", at(-1));
  run("INSERT INTO subscriptions (id, name, amount, cycle, next_charge, updated_at) VALUES ('phone', 'Phone', 60, 'monthly', '2027-01-05', ?)", at(-1));
  const tl = V.buildOverview(now).timeline.filter((m) => m.date === "2027-01-05");
  assert.deepEqual(tl.map((m) => `${m.time ?? "day"} ${m.title}`), ["day Phone", "day Holiday", "09:00 Call the bank", "10:00 Dentist", "10:00 dentist", "10:30 Client call", "11:30 Lunch"]);
  ok("overlaps are found, copies and back-to-back events are not; payments, events and reminders share one timeline in your time zone");
}

console.log("\nAttention: mail and promises");
{
  const thread = (id: string, sender: string, days: number, needs = 1) => run("INSERT INTO threads (id, subject, sender, received_at, category, needs_reply, reason, decided_by, triaged_at) VALUES (?, 'Hello', ?, ?, 'personal', ?, '', 'ai', ?)", id, sender, at(days), needs, at(days));
  thread("t1", "Sam Roy <sam@example.com>", -4); thread("t2", "Lee <lee@example.com>", -1); thread("t3", "News <n@example.com>", -1, 0);
  const m = find("mail:reply:")!;
  assert.equal(m.title, "2 people are waiting for a reply"); assert.match(m.detail, /Sam Roy and Lee/); assert.match(m.why, /4 days ago/);
  A.dismissInsight(m);
  assert.equal(find("mail:reply:"), undefined); assert.equal(get<{ needs_reply: number }>("SELECT needs_reply FROM threads WHERE id = 't1'")!.needs_reply, 0);
  ok("people waiting are one line, not one each; putting it away settles those threads everywhere");

  assert.equal(A.promiseIn("Thanks! I'll send the gallery by Friday.", "2027-01-04")!.due, "2027-01-08");
  assert.equal(A.promiseIn("I will call you tomorrow about it.", "2027-01-04")!.due, "2027-01-05");
  assert.equal(A.promiseIn("I'll send it Monday.", "2027-01-04")!.due, "2027-01-11");
  assert.equal(A.promiseIn("I'll send the files once you have signed.", "2027-01-04"), null);
  assert.equal(A.promiseIn("Could you send me the files?", "2027-01-04"), null);
  const sent = (body: string, days: number, to = "kit@example.com", tid = "s" + days) => run("INSERT INTO drafts (thread_id, subject, sender, category, body, status, created_at, to_addr, kind, sent_at) VALUES (?, 'Gallery', '', 'jaded', ?, 'sent', ?, ?, 'compose', ?)", tid, body, at(days), to, at(days));
  sent("I'll send the gallery by Tuesday.", -3); // sent Friday, so Tuesday is tomorrow
  const p = find("promise:")!;
  assert.equal(p.when, "2027-01-05"); assert.equal(p.basis, "estimated"); assert.equal(p.sources[0], "Emails you sent");
  sent("Here is the gallery.", -1, "kit@example.com", "other");
  assert.equal(find("promise:"), undefined);
  ok("a promise you made is noticed, marked as an estimate, and settled once you write to them again");

  sent("Does the 14th work for you?", -6, "ada@example.com", "q1");
  const w = find("mail:awaiting:")!;
  assert.equal(w.lane, "waiting"); assert.match(w.title, /ada@example\.com/);
  thread("q1", "Ada <ada@example.com>", -2, 0);
  assert.equal(find("mail:awaiting:"), undefined);
  ok("a question without an answer waits in its own group and clears when they write back");
}

console.log("\nAttention: charges");
{
  run("INSERT INTO bank_items (id, institution, access_token, created_at) VALUES ('it', 'Test Bank', 'x', ?)", at(-90));
  for (const [id, name, mask, type] of [["chq", "Chequing", "0377", "depository"], ["visa", "Visa", "4821", "credit"]] as const) run("INSERT INTO bank_accounts (id, item_id, name, mask, type, subtype, tracked, created_at) VALUES (?, 'it', ?, ?, ?, ?, 1, ?)", id, name, mask, type, type === "credit" ? "credit card" : "checking", at(-90));
  let t = 0;
  const tx = (merchant: string, amount: number, date: string, acct = "visa") => run("INSERT INTO transactions (id, account_id, date, amount, merchant, category, created_at, updated_at) VALUES (?, ?, ?, ?, ?, 'Other', ?, ?)", `x${++t}`, acct, date, amount, merchant, at(0), at(0));
  const sub = (id: string, name: string, amount: number, cycle: string, status = "active", next: string | null = null, seen: string | null = null) => run("INSERT INTO subscriptions (id, name, amount, cycle, status, next_charge, last_seen, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)", id, name, amount, cycle, status, next, seen, at(-1));
  sub("host", "Hostinger", 120, "yearly", "active", "2027-01-14");
  const r = find("renewal:host")!; assert.equal(r.lane, "act"); assert.match(r.title, /in 10 days/);
  sub("gymx", "Fitclub", 40, "monthly", "lapsed", null, "2026-11-01"); tx("Fitclub", 40, "2027-01-02");
  assert.match(find("resumed:gymx")!.detail, /\$40\.00/);
  sub("clip", "Clipster", 12, "monthly"); tx("Clipster", 12, "2027-01-03"); tx("Clipster", 12, "2026-12-28");
  assert.equal(find("twice:clip")!.basis, "estimated");
  sub("note", "Noteful", 9, "monthly"); tx("Noteful", 9, "2027-01-02", "chq"); tx("Noteful", 9, "2026-12-02"); tx("Noteful", 9, "2026-11-02");
  assert.match(find("moved:note")!.title, /Chequing •••• 0377/); assert.equal(find("twice:note"), undefined);
  tx("Best Buy", 89.99, "2027-01-03"); tx("Best Buy", 89.99, "2027-01-03");
  for (const d of ["2027-01-03", "2027-01-02", "2026-12-20"]) tx("Bus Pass", 20, d); // a price you pay there all the time
  tx("Tim Hortons", 4.5, "2027-01-03"); tx("Tim Hortons", 4.5, "2027-01-03");
  assert.ok(find("same:")!.title.includes("Best Buy")); assert.equal(items().filter((i) => i.id.startsWith("same:")).length, 1);
  ok("yearly renewals, a charge after an ending, two charges in one month, a new card and the same purchase twice are found; routine repeats are not");
}

console.log("\nAttention: clients");
{
  const client = (id: number, name: string, date: string | null, outcome: string | null = null) => run("INSERT INTO inquiries (id, thread_id, name, email, event_date, outcome, created_at) VALUES (?, ?, ?, '', ?, ?, ?)", id, `c${id}`, name, date, outcome, at(-20));
  client(1, "Ana Diaz", "2027-02-10", "booked"); client(2, "Bo Lin", "2027-02-10"); client(3, "Cy Fox", "2027-01-20"); client(4, "Dee Poe", "2027-01-05"); client(5, "Ed Moss", null, "declined");
  assert.match(find("client-clash:2027-02-10")!.detail, /Ana Diaz \(booked\)/);
  assert.match(find("client-busy:2027-01-05")!.title, /Dee Poe/);
  const contract = (id: number, status: string, sentAt: string | null) => run("INSERT INTO contracts (inquiry_id, terms, status, sent_at, created_at, updated_at) VALUES (?, '', ?, ?, ?, ?)", id, status, sentAt, at(-20), at(-20));
  contract(3, "draft", null); assert.ok(find("contract:unsent:3"));
  run("UPDATE contracts SET status = 'sent', sent_at = ? WHERE inquiry_id = 3", at(-8));
  assert.equal(find("contract:unsent:3"), undefined); assert.equal(find("contract:unsigned:3")!.lane, "waiting");
  assert.equal(setProgress(2, { phase: "editing" }), "Mark them as booked first."); assert.equal(setProgress(1, { phase: "nope" }), "That is not one of the steps."); assert.equal(setProgress(1, { deliverBy: "soon" }), "Pick a date.");
  assert.equal(setProgress(1, { phase: "editing", deliverBy: "2027-01-02" }), null);
  assert.match(find("deliver:1:")!.title, /2 days late/);
  setProgress(1, { phase: "delivered" }); assert.equal(find("deliver:1:"), undefined);
  ok("double-booked dates, plans on a client's date, contracts not sent or not answered, and late deliveries");
}

console.log("\nAttention: what it remembers and what it says aloud");
{
  const list = items();
  assert.ok(list.every((i, k) => k === 0 || list[k - 1]!.score >= i.score), "sorted");
  assert.equal(new Set(list.map((i) => i.id)).size, list.length, "ids are unique");
  assert.ok(list.every((i) => i.why && i.sources.length), "everything explains itself");
  const count = () => get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications")!.n;
  run("DELETE FROM kv WHERE key IN ('attention-started', 'attention-buzz')"); run("DELETE FROM alerts WHERE kind = 'insight'");
  const first = await V.watchAttention(now);
  assert.equal(first.told, 0); assert.equal(count(), 0);
  assert.deepEqual(await V.watchAttention(now), { added: 0, resolved: 0, told: 0 });
  ok("the first look only learns, and looking again adds nothing");

  let t = 100;
  const pair = (shop: string) => { for (let k = 0; k < 2; k++) run("INSERT INTO transactions (id, account_id, date, amount, merchant, category, created_at, updated_at) VALUES (?, 'visa', '2027-01-04', 55, ?, 'Other', ?, ?)", `y${++t}`, shop, at(0), at(0)); };
  ["Shop One", "Shop Two", "Shop Three", "Shop Four", "Shop Five"].forEach(pair);
  const r = await V.watchAttention(now);
  assert.equal(r.told, 5);
  const levels = all<{ level: string }>("SELECT level FROM notifications").map((x) => x.level).sort();
  assert.deepEqual(levels, ["notify", "notify", "notify", "quiet", "quiet"]);
  ok("at most three buzzes a day; the rest wait quietly in the list");

  const one = items().find((i) => i.title.endsWith("Shop One"))!;
  A.dismissInsight(one);
  assert.ok(!items().some((i) => i.id === one.id)); await V.watchAttention(now); assert.ok(!items().some((i) => i.id === one.id));
  assert.ok(A.dismissedInsights().some((p) => p.id === one.id));
  A.restoreInsight(one.id); assert.ok(items().some((i) => i.id === one.id));
  run("DELETE FROM transactions WHERE merchant = 'Shop Two'");
  assert.equal((await V.watchAttention(now)).resolved, 1); assert.ok(A.resolvedInsights().some((p) => p.title.endsWith("Shop Two")));
  ok("dismissed things stay away and can come back; things that went away are kept as resolved");

  run("INSERT INTO alerts (id, severity, title, detail) VALUES ('bank-login-it', 'medium', 'Sign in to your bank again', 'x')");
  const al = items().find((i) => i.id === "bank-login-it")!;
  A.dismissInsight(al); assert.equal(get<{ dismissed: number }>("SELECT dismissed FROM alerts WHERE id = 'bank-login-it'")!.dismissed, 1);
  run("INSERT INTO approvals (id, kind, title, reason, status, created_at) VALUES ('ap1', 'other', 'Cancel it', 'r', 'pending', ?)", at(0));
  const ap = items().find((i) => i.id === "approval:ap1")!;
  A.dismissInsight(ap); assert.ok(items().some((i) => i.id === "approval:ap1"));
  ok("older alerts live in the same list; a decision cannot be waved away");
  const text = V.overviewText(now, 7);
  assert.match(text, /Needs the user:/); assert.match(text, /Client call/); assert.ok(!text.includes("2027-02"));
  ok("Ask is given the same list");
}
console.log("\nBriefs");
{
  const B = await import("../src/brief.js");
  run("DELETE FROM kv WHERE key = 'brief-told'"); run("DELETE FROM alerts WHERE kind = 'insight'");
  const list = items(), said = B.noticedSection(list, now);
  assert.match(said.parts[0]!, /^Worth your attention: /); assert.ok(!said.parts.some((p) => p.startsWith("Still open")));
  await V.watchAttention(now);
  run("DELETE FROM transactions WHERE merchant = 'Shop One'"); await V.watchAttention(now);
  const tomorrow = new Date(now.getTime() + 86_400_000);
  const next = B.noticedSection(items(), tomorrow);
  assert.ok(!next.parts.some((p) => p.startsWith("Worth your attention"))); assert.ok(next.parts.some((p) => p.startsWith("Still open: ")));
  ok("the next brief does not repeat itself: what was said yesterday becomes 'still open'");

  const e = B.buildEvening(now);
  assert.match(e.text, /^Tomorrow: Holiday; Dee Poe \(not booked yet\); 09:00 Call the bank; 10:00 Dentist/); assert.match(e.text, /Due tomorrow: Phone \$60\.00/); assert.equal(e.quiet, false);
  const m = B.buildMonthly(now);
  assert.equal(m.title, "December in review"); assert.match(m.text, /^You spent \$/);
  // December 2026: Clipster 12, Noteful 9, Bus Pass 20 = $41. November: Noteful $9. So $32 more.
  assert.match(m.text, /You spent \$41 in December, \$32 more than November\./); assert.match(m.text, /1 booked job|Renewing soon: Hostinger/);
  ok("evening looks at tomorrow; monthly compares two real months ($41 against $9)");
  B.setBriefPrefs({ morning: { on: false }, weekly: { on: false }, evening: { on: true, time: "20:30" } });
  assert.deepEqual(await B.runBriefs(null, new Date("2027-01-02T14:00:00Z")), ["monthly"]); assert.deepEqual(await B.runBriefs(null, new Date("2027-01-03T14:00:00Z")), []);
  assert.deepEqual(await B.runBriefs(null, new Date("2027-01-05T00:40:00Z")), ["evening"]); assert.deepEqual(await B.runBriefs(null, new Date("2027-01-05T01:00:00Z")), []);
  B.setBriefPrefs({ weekly: { on: true, day: 3 } }); assert.equal(B.getBriefPrefs().evening.on, true); assert.equal(B.getBriefPrefs().weekly.day, 3);
  ok("each is made once, a missed first of the month is caught up, and saving one setting keeps the others");
}
console.log(`\n${n} groups passed`);

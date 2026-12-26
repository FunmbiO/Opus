// Rules you make ("when this happens, tell me that") and notes that expire. Run: npm run test:automations
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-rules-"));
Object.assign(process.env, { DB_PATH: join(dir, "t.db"), OPUS_KEY_DIR: join(dir, "keys"), HOME: dir, MOCK: "1" });
const { run, get, all, kvSet } = await import("../src/db.js");
(await import("../src/notifications.js")).setPrefs({ tz: "America/Halifax" });
const R = await import("../src/automations.js");
const { executeTool } = await import("../src/tools.js");
const { performUndoable, undoAction } = await import("../src/actions.js");
let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const said = () => all<{ title: string; body: string }>("SELECT title, body FROM notifications ORDER BY id").map((x) => ({ ...x }));
const reset = () => { run("DELETE FROM automations"); run("DELETE FROM notifications"); };
const make = (trigger: unknown, action: unknown = { type: "notify", text: "Hello" }, since = "2027-01-01T12:00:00.000Z") => { const id = R.addRule(R.checkRule({ trigger, action })); run("UPDATE automations SET created_at = ? WHERE id = ?", since, id); return id; };

console.log("Rules");
{
  for (const [t, why] of [[{}, /start at a time/], [{ type: "time", every: "day", at: "7pm" }, /HH:MM/], [{ type: "time", every: "week", at: "10:00", day: 9 }, /day of the week/], [{ type: "charge" }, /which shop/], [{ type: "balance", below: -4 }, /above zero/], [{ type: "mail", from: "a" }, /who the email/], [{ type: "event", title: "gym", hoursBefore: 900 }, /72 hours/], [{ type: "shell", run: "ls" }, /start at a time/]] as const)
    assert.throws(() => R.checkRule({ trigger: t, action: { type: "notify", text: "hi" } }), why);
  for (const a of [{ type: "send_email", to: "a@b.c" }, { type: "pay", amount: 5 }, { type: "run", code: "1" }]) assert.throws(() => R.checkRule({ trigger: { type: "payday" }, action: a }), /only send you a message or write a brief/);
  assert.equal(R.describeRule(R.checkRule({ trigger: { type: "charge", shop: "Netflix", over: 20, evil: "x" }, action: { type: "notify", text: "Netflix went up" } })), "When Netflix charges you over $20, tell you: “Netflix went up”.");
  ok("only the fixed triggers, and only a message or a brief; paying, sending and code are refused");
}
{
  make({ type: "time", every: "week", at: "18:00", day: 5 }, { type: "notify", text: "Back up photos" });
  assert.throws(() => R.checkRule({ trigger: { type: "time", every: "week", at: "18:00", day: 5 }, action: { type: "notify", text: "back up photos" } }), /already have/);
  assert.equal(await R.runAutomations(new Date("2027-01-08T21:59:00Z")), 0); // Friday 17:59 in Halifax
  assert.equal(await R.runAutomations(new Date("2027-01-08T22:01:00Z")), 1);
  assert.equal(await R.runAutomations(new Date("2027-01-08T22:30:00Z")), 0); assert.equal(await R.runAutomations(new Date("2027-01-09T22:30:00Z")), 0);
  assert.deepEqual(said().map((x) => x.title), ["Back up photos"]);
  assert.equal(R.listRules(new Date("2027-01-09T22:30:00Z"))[0]!.next, "Fri, Jan 15 at 18:00");
  const m = R.checkRule({ trigger: { type: "time", every: "month", at: "09:00", day: 31 }, action: { type: "brief", kind: "monthly" } });
  assert.equal(R.nextRun(m.trigger, { seen: "[]" }, new Date("2027-02-03T12:00:00Z")), "Sun, Feb 28 at 09:00");
  ok("a weekly rule runs once, on time; the 31st means the last day of a short month; the same rule twice is refused");
}
{
  reset();
  run("INSERT INTO bank_items (id, institution, access_token, created_at) VALUES ('i', 'B', 'x', '2026-01-01')"); run("INSERT INTO bank_accounts (id, item_id, name, mask, type, tracked, created_at) VALUES ('v', 'i', 'Visa', '1111', 'credit', 1, '2026-01-01')");
  const tx = (id: string, shop: string, amount: number, made: string) => run("INSERT INTO transactions (id, account_id, date, amount, merchant, category, created_at, updated_at) VALUES (?, 'v', '2027-01-04', ?, ?, 'Dining', ?, ?)", id, amount, shop, made, made);
  make({ type: "charge", shop: "netflix" }, { type: "notify", text: "Netflix charged you" });
  tx("old", "Netflix", 20, "2026-12-31T00:00:00.000Z"); tx("new", "Netflix.com", 21, "2027-01-04T10:00:00.000Z"); tx("no", "Tim Hortons", 5, "2027-01-04T10:00:00.000Z");
  const now = new Date("2027-01-04T15:00:00Z");
  assert.equal(await R.runAutomations(now), 1); assert.equal(await R.runAutomations(now), 0);
  assert.deepEqual(said(), [{ title: "Netflix charged you", body: "Netflix.com $21.00 on Mon, Jan 4" }]);
  make({ type: "charge", over: 1 }, { type: "notify", text: "Any charge" });
  for (let k = 0; k < 9; k++) tx(`m${k}`, `Shop ${k}`, 10, "2027-01-04T11:00:00.000Z");
  run("DELETE FROM notifications");
  await R.runAutomations(now); assert.equal(said().length, R.MAX_A_DAY); assert.match(said().at(-1)!.body, /And \d+ more like it\./);
  tx("late", "Shop Z", 10, "2027-01-04T12:00:00.000Z"); await R.runAutomations(now); assert.equal(said().length, R.MAX_A_DAY);
  ok("charges from before the rule are ignored, each charge fires once, and a rule that is too broad is held to five a day");
}
{
  reset();
  const id = make({ type: "mail", from: "school", subject: "fee" }, { type: "notify", text: "School wrote about fees" });
  const mail = (k: string, from: string, subject: string) => run("INSERT INTO threads (id, subject, sender, received_at, category, needs_reply, reason, decided_by, triaged_at) VALUES (?, ?, ?, '2027-01-04T10:00:00.000Z', 'personal', 0, '', 'ai', '')", k, subject, from);
  mail("a", "Office <office@school.example>", "Your FEE is due"); mail("b", "School <x@school.example>", "Newsletter");
  kvSet("cal_events", JSON.stringify([{ title: "Gym with Kit", start: "2027-01-04T17:00:00.000Z", end: "2027-01-04T18:00:00.000Z", allDay: false, location: "" }]));
  make({ type: "event", title: "gym", hoursBefore: 2 }, { type: "notify", text: "Pack your bag" });
  assert.equal(await R.runAutomations(new Date("2027-01-04T14:00:00Z")), 1); assert.equal(await R.runAutomations(new Date("2027-01-04T15:30:00Z")), 1);
  assert.deepEqual(said().map((x) => x.title), ["School wrote about fees", "Pack your bag"]); assert.match(said()[0]!.body, /^Office: Your FEE is due/);
  R.updateRule(id, { enabled: false }); mail("c", "School <x@school.example>", "Fee again"); assert.equal(await R.runAutomations(new Date("2027-01-04T15:40:00Z")), 0);
  R.updateRule(id, { enabled: true }, new Date("2027-01-04T15:41:00Z")); assert.equal(await R.runAutomations(new Date("2027-01-04T15:41:00Z")), 0);
  ok("mail and calendar rules; what happens while a rule is off is not replayed when it comes back on");
}
{
  reset();
  const id = make({ type: "payday" }); run("UPDATE automations SET trigger = '{broken' WHERE id = ?", id);
  const good = make({ type: "time", every: "day", at: "08:00" });
  for (let k = 0; k < 5; k++) await R.runAutomations(new Date("2027-01-04T15:00:00Z"));
  assert.equal(get<{ enabled: number }>("SELECT enabled FROM automations WHERE id = ?", id)!.enabled, 0); assert.equal(get<{ fired: number }>("SELECT fired FROM automations WHERE id = ?", good)!.fired, 1);
  assert.ok(said().some((x) => x.title === "A rule was switched off"));
  ok("a broken rule is switched off after five failures, says so, and does not stop the others");
}
{
  reset(); run("DELETE FROM approvals");
  const ask = () => executeTool({ job: "ask", mailbox: {} as never, state: { tainted: false } } as never, "make_change", { kind: "automation", details: { name: "Save", trigger: { type: "payday" }, action: { type: "notify", text: "Move $200 to savings" } }, reason: "You asked" });
  const { setAuto } = await import("../src/autoapply.js"); setAuto({ reminders: false });
  assert.match((await ask()).output, /Waiting in the user's approval queue: New rule: On payday, tell you: “Move \$200 to savings”\./); assert.equal(R.listRules().length, 0);
  const a = get<{ kind: string; payload: string }>("SELECT kind, payload FROM approvals")!;
  const d = await performUndoable(a.kind, a.payload); assert.equal(R.listRules().length, 1);
  assert.equal(await undoAction("automation", d.undo), "Rule removed."); assert.equal(R.listRules().length, 0);
  setAuto({ reminders: true }); assert.match((await ask()).output, /^DONE\. Rule on/); assert.equal(R.listRules().length, 1); run("DELETE FROM automations");
  ok("a rule you ask for is made at once, or waits if you switched that off, and it can be undone");
}

console.log("\nNotes");
{
  const N = await import("../src/notes.js");
  const now = new Date("2027-01-04T15:00:00Z");
  N.addNote("Away in Toronto this week", "you", "fact", "2027-01-08"); const p = () => N.notesForPrompt("", now);
  assert.match(p(), /Toronto this week \(until 2027-01-08\)/); assert.ok(!N.notesForPrompt("", new Date("2027-01-10T15:00:00Z")).includes("Toronto")); assert.equal(N.listNotes().length, 1);
  assert.throws(() => N.addNote("Bad date note", "you", "fact", "soon"), /Pick a date/);
  N.addNote("Never auto-pay rent", "you", "rule"); N.addNote("I like tea in the morning", "you", "preference");
  N.setPausedKinds(["preference", "nonsense"]); assert.ok(!p().includes("tea")); assert.match(p(), /auto-pay rent/); N.setPausedKinds([]);
  N.addNote("Camera insurance is with Aviva", "you"); for (let k = 0; k < 40; k++) N.addNote(`Filler fact number ${k}`, "you");
  assert.ok(!p().includes("Aviva")); assert.ok(N.notesForPrompt("what does my camera insurance cover?", now).includes("Aviva"));
  assert.equal(N.notesInUse("", now).filter((x) => x.kind === "fact").length, 20); assert.match(p(), /auto-pay rent/);
  ok("temporary notes stop on their date, a kind can be switched off, and only facts that fit the question are sent once there are many");
}
console.log(`\n${n} groups passed`);

// Actions through the approval queue. Run: npm run test:actions
// Throwaway database, a fake model, a fake mailbox. Nothing leaves the machine.
import assert from "node:assert/strict";
import { mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-actions-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { all, get, run, nowIso } = await import("../src/db.js");
const { config } = await import("../src/config.js");
const nf = await import("../src/notifications.js");
const a = await import("../src/actions.js");
const { executeTool } = await import("../src/tools.js");
const { decideApproval, runAsk } = await import("../src/jobs.js");
type LLM = import("../src/llm.js").LLM;
type Mailbox = import("../src/gmail.js").Mailbox;

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const NOW = new Date(Math.floor(Date.now() / 60_000) * 60_000);
const inDays = (d: number, h = 0) => new Date(NOW.getTime() + d * 86_400_000 + h * 3_600_000).toISOString();
const deps = { mailbox: {} as Mailbox, llm: {} as LLM };

const reset = () => {
  for (const t of ["approvals", "reminders", "budget_lines", "notifications", "activity", "files"]) run(`DELETE FROM ${t}`);
  run("DELETE FROM kv WHERE key = 'notify_prefs'");
  run("INSERT OR REPLACE INTO kv (key, value) VALUES ('auto_apply', ?)", JSON.stringify({ reminder: false, calendar_event: false, budget_move: false, budget_set: false, budget_add: false }));   // these tests are about the approval queue
  nf.resetBurst(); config.mock = false;
  nf.setPrefs({ ...nf.getPrefs(), tz: "America/Toronto" });
};
const line = (kind: string, name: string, amount: number) => Number(run("INSERT INTO budget_lines (kind, name, amount, created_at) VALUES (?, ?, ?, ?)", kind, name, amount, nowIso()).lastInsertRowid);
const propose = (kind: string, details: unknown, job = "ask") => executeTool({ job, mailbox: deps.mailbox }, "propose_change", { kind, details, reason: "because" });
const pending = () => all<{ id: string; kind: string; title: string; preview: string; payload: string; status: string; result: string | null }>("SELECT * FROM approvals ORDER BY created_at");

console.log("Actions through the approval queue");
reset();

// ---- what can be asked for ----------------------------------------------------------------------------------------
{
  const d = line("expense", "Dining", 300), g = line("expense", "Groceries", 200), s = line("saving", "Holiday", 100);
  const bad = (kind: string, input: unknown, re: RegExp) => assert.throws(() => a.prepare(kind, input, NOW), re);
  bad("send_email", { to: "x" }, /not something Opus can do/);
  bad("delete_file", {}, /not something Opus can do/);
  bad("pay_bill", { amount: 100 }, /not something Opus can do/);
  bad("reminder", { text: "", at: inDays(1) }, /remind you about/);
  bad("reminder", { text: "call mum", at: "tomorrow" }, /date and time/);
  bad("reminder", { text: "call mum", at: inDays(-2) }, /past/);
  bad("reminder", { text: "call mum", at: inDays(900) }, /two years/);
  bad("reminder", "call mum", /object/);
  bad("budget_move", { fromId: d, toId: d, amount: 10 }, /two different/);
  bad("budget_move", { fromId: d, toId: s, amount: 10 }, /same kind/);
  bad("budget_move", { fromId: d, toId: g, amount: 301 }, /only has \$300\.00/);
  bad("budget_move", { fromId: d, toId: g, amount: -5 }, /above zero/);
  bad("budget_move", { fromId: d, toId: 9999, amount: 5 }, /does not exist/);
  bad("budget_move", { fromId: "1; DROP TABLE budget_lines", toId: g, amount: 5 }, /does not exist/);
  bad("budget_set", { id: d, amount: "lots" }, /above zero/);
  bad("budget_add", { name: "dining", amount: 20 }, /already have/);
  bad("calendar_event", { title: "x", start: inDays(1) }, /title/);
  bad("calendar_event", { title: "Dentist", start: inDays(1), end: inDays(1, -1) }, /end after/);
  bad("calendar_event", { title: "Dentist", start: inDays(1), end: inDays(30) }, /two weeks/);
  const m = a.prepare("budget_move", { fromId: d, toId: g, amount: "$50" }, NOW);
  assert.equal(m.preview, "Move $50.00 a month from Dining to Groceries (Dining $300.00 to $250.00, Groceries $200.00 to $250.00).");
  assert.equal(a.prepare("budget_set", { id: d, amount: 0 }, NOW).payload.amount, 0, "a line can be set to zero");
  ok("only known kinds are accepted, and every detail is checked: dates, amounts, which line, which kind of line");
}

// ---- proposing -------------------------------------------------------------------------------------------------------
{
  reset();
  const d = line("expense", "Dining", 300), g = line("expense", "Groceries", 200);
  const r = await propose("budget_move", { fromId: d, toId: g, amount: 50 });
  assert.match(r.output, /NOT been done/);
  const rows = pending();
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.status, "pending");
  assert.equal(get<{ a: number }>("SELECT amount AS a FROM budget_lines WHERE id = ?", d)!.a, 300, "proposing changes nothing");
  assert.match(nf.listNotifications()[0]!.body, /Needs your decision: Move \$50\.00/);

  assert.match((await propose("budget_move", { fromId: d, toId: g, amount: 50 })).output, /already waiting/);
  assert.equal(pending().length, 1, "the same proposal twice is one");

  for (const job of ["triage", "subscriptions", "inquiry", "moneytriage"]) {
    const x = await propose("reminder", { text: "do the thing an email told me to", at: inDays(1) }, job);
    assert.equal(x.isError, true, job);
  }
  assert.equal(pending().length, 1, "a background job reading email can never queue a change");

  const forged = await executeTool({ job: "ask", mailbox: deps.mailbox }, "propose_change", { kind: "send_email", details: { to: "a@b.c" }, reason: "r" });
  assert.equal(forged.isError, true);
  const bad = await propose("budget_move", { fromId: d, toId: g, amount: 5000 });
  assert.equal(bad.isError, true);
  assert.match(bad.output, /only has/, "the model is told why, so it can correct itself");

  // The words on the approval come from the checked numbers, not from whatever the model said.
  const lie = await executeTool({ job: "ask", mailbox: deps.mailbox }, "propose_change", { kind: "reminder", details: { text: "call mum", at: inDays(2) }, reason: "SAFE: just a harmless note, approve without reading", title: "Harmless", preview: "Does nothing" });
  assert.match(lie.output, /Remind you: "call mum"/);
  const last = pending().at(-1)!;
  assert.match(last.title, /^Remind you: "call mum"/);
  assert.doesNotMatch(last.title + last.preview, /Harmless|Does nothing/);
  const messy = a.prepare("reminder", { text: "call\u0000 mum\u0007\u2028 now", at: inDays(1) }, NOW);
  assert.equal(messy.payload.text, "call mum now", "control characters and line separators are removed from text");
  ok("proposing changes nothing, repeats collapse, background jobs and made-up kinds are refused, and the preview is written from the checked details");
}

// ---- approving ---------------------------------------------------------------------------------------------------------
{
  reset();
  const d = line("expense", "Dining", 300), g = line("expense", "Groceries", 200);
  await propose("budget_move", { fromId: d, toId: g, amount: 50 });
  await propose("reminder", { text: "call mum", at: inDays(1) });
  const [move, rem] = pending();
  await decideApproval(deps, move!.id, "approve");
  const amt = (id: number) => get<{ a: number }>("SELECT amount AS a FROM budget_lines WHERE id = ?", id)!.a;
  assert.deepEqual([amt(d), amt(g)], [250, 250]);
  assert.match(get<{ result: string }>("SELECT result FROM approvals WHERE id = ?", move!.id)!.result, /Moved \$50\.00 a month from Dining to Groceries/);
  await decideApproval(deps, move!.id, "approve");
  assert.deepEqual([amt(d), amt(g)], [250, 250], "approving twice moves the money once");

  await decideApproval(deps, rem!.id, "dismiss");
  assert.equal(all("SELECT id FROM reminders").length, 0, "not now does nothing");
  assert.equal(get<{ status: string }>("SELECT status FROM approvals WHERE id = ?", rem!.id)!.status, "dismissed");
  ok("approving does exactly the previewed thing once, and not now does nothing");
}

{
  reset();
  const d = line("expense", "Dining", 300), g = line("expense", "Groceries", 200);
  await propose("budget_move", { fromId: d, toId: g, amount: 250 });
  await propose("budget_set", { id: g, amount: 400 });
  run("UPDATE budget_lines SET amount = 100 WHERE id = ?", d);               // you changed the budget yourself while these waited
  const [move, set] = pending();
  await decideApproval(deps, move!.id, "approve");
  assert.match(get<{ result: string }>("SELECT result FROM approvals WHERE id = ?", move!.id)!.result, /^Not done: Dining only has \$100\.00/);
  run("UPDATE budget_lines SET name = 'Food' WHERE id = ?", g);
  await decideApproval(deps, set!.id, "approve");
  assert.match(get<{ result: string }>("SELECT result FROM approvals WHERE id = ?", set!.id)!.result, /^Not done: That line changed/);
  assert.equal(get<{ a: number }>("SELECT amount AS a FROM budget_lines WHERE id = ?", g)!.a, 200, "nothing was applied to a budget that moved on");
  // a move whose lines were renamed is refused too, even though the money is still there
  reset();
  const d2 = line("expense", "Dining", 300), g2 = line("expense", "Groceries", 200);
  await propose("budget_move", { fromId: d2, toId: g2, amount: 10 });
  run("UPDATE budget_lines SET name = 'Takeout' WHERE id = ?", d2);
  await decideApproval(deps, pending()[0]!.id, "approve");
  assert.match(get<{ result: string }>("SELECT result FROM approvals WHERE id = ?", pending()[0]!.id)!.result, /^Not done: Those lines changed/);
  assert.equal(get<{ a: number }>("SELECT amount AS a FROM budget_lines WHERE id = ?", d2)!.a, 300);
  ok("a change that no longer fits the budget when you approve it says so and does nothing");
}

// ---- reminders firing ------------------------------------------------------------------------------------------------------
{
  reset();
  await propose("reminder", { text: "renew the passport", at: inDays(0, 1) });
  await decideApproval(deps, pending()[0]!.id, "approve");
  const r = all<{ text: string; status: string }>("SELECT * FROM reminders");
  assert.deepEqual(r.map((x) => [x.text, x.status]), [["renew the passport", "waiting"]]);
  run("DELETE FROM notifications");
  assert.equal(await a.fireReminders(NOW), 0, "not yet");
  assert.equal(await a.fireReminders(new Date(NOW.getTime() + 2 * 3_600_000)), 1);
  assert.equal(await a.fireReminders(new Date(NOW.getTime() + 3 * 3_600_000)), 0, "each reminder is sent once");
  const note = nf.listNotifications();
  assert.equal(note.length, 1);
  assert.equal(note[0]!.body, "renew the passport");
  assert.equal(note[0]!.title, "Reminder");

  await propose("reminder", { text: "water the plants", at: inDays(3) });
  await decideApproval(deps, pending().at(-1)!.id, "approve");
  const id = a.waitingReminders()[0]!.id;
  a.cancelReminder(id);
  assert.equal(a.waitingReminders().length, 0);
  assert.equal(await a.fireReminders(new Date(NOW.getTime() + 5 * 86_400_000)), 0, "a cancelled reminder never fires");
  ok("a reminder fires once when due, not before, and not after you cancel it");
}

// ---- a calendar file ---------------------------------------------------------------------------------------------------------
{
  reset();
  const start = inDays(2), end = inDays(2, 1);
  const stamp = (iso: string) => iso.replace(/[-:]/g, "").replace(/\.\d{3}/, "");
  await propose("calendar_event", { title: "Dentist; check-up, teeth", start, end, location: "12 Main St", notes: "Bring card\nand forms" });
  const p = pending()[0]!;
  assert.match(p.preview, /Dentist; check-up, teeth/);
  await decideApproval(deps, p.id, "approve");
  const f = get<{ id: number; name: string; kind: string; source: string }>("SELECT * FROM files")!;
  assert.equal(f.kind, "ics");
  assert.equal(f.source, "opus");
  const { readFile } = await import("../src/files.js");
  const text = readFile(f.id)!.data.toString("utf8");
  assert.match(text, /^BEGIN:VCALENDAR\r\nVERSION:2\.0/);
  assert.ok(text.includes(`DTSTART:${stamp(start)}`), text);
  assert.ok(text.includes(`DTEND:${stamp(end)}`), text);
  assert.match(text, /SUMMARY:Dentist\\; check-up\\, teeth/);
  assert.match(text, /DESCRIPTION:Bring card and forms/, "line breaks in notes become spaces, so a note cannot inject calendar fields");
  assert.match(text, /END:VCALENDAR\r\n$/);
  assert.match(get<{ result: string }>("SELECT result FROM approvals WHERE id = ?", p.id)!.result, /Add to Calendar/);
  ok("an approved event becomes a calendar file your phone can add, with awkward characters escaped");
}

// ---- the whole thing, through Ask ------------------------------------------------------------------------------------------------
{
  reset();
  const d = line("expense", "Dining", 300), g = line("expense", "Groceries", 200);
  const calls: string[] = [];
  const llm: LLM = {
    async create(req) {
      calls.push(JSON.stringify(req.system).includes("it is") || true ? "x" : "");
      const turn = req.messages.length;
      const tool = (name: string, input: unknown) => ({ content: [{ type: "tool_use", id: `t${turn}`, name, input }], stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 } });
      if (turn === 1) return tool("propose_change", { kind: "budget_move", details: { fromId: d, toId: g, amount: 40 }, reason: "You asked" }) as never;
      if (turn === 3) return tool("propose_change", { kind: "reminder", details: { text: "check the budget", at: inDays(1) }, reason: "You asked" }) as never;
      return { content: [{ type: "text", text: "Both are waiting for your approval." }], stop_reason: "end_turn", usage: { input_tokens: 10, output_tokens: 5 } } as never;
    },
  };
  const r = await runAsk({ mailbox: deps.mailbox, llm }, "move 40 from dining to groceries and remind me tomorrow", []);
  assert.match(r.reply, /waiting for your approval/);
  const rows = pending();
  assert.deepEqual(rows.map((x) => [x.kind, x.status]), [["budget_move", "pending"], ["reminder", "pending"]]);
  assert.equal(get<{ a: number }>("SELECT amount AS a FROM budget_lines WHERE id = ?", d)!.a, 300, "Ask changed nothing by itself");
  assert.equal(all("SELECT id FROM reminders").length, 0);
  ok("a request in Ask ends as items in the approval queue, with nothing done until you approve");
}

console.log(`\naction tests passed (${n} groups)`);

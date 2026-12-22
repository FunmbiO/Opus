// Who is a person and who is a mailing list, learned from the mailbox. Run: npm run test:senders
// Throwaway database, fake model, fake mailbox. Nothing leaves the machine.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-senders-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { all, get, run } = await import("../src/db.js");
const { config } = await import("../src/config.js");
const S = await import("../src/senders.js");
const { runTriage } = await import("../src/jobs.js");
type LLM = import("../src/llm.js").LLM;
type Mailbox = import("../src/gmail.js").Mailbox;
type ThreadSummary = import("../src/gmail.js").ThreadSummary;

config.mock = false;
let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };

const thread = (id: string, sender: string, subject: string, extra: Partial<ThreadSummary> = {}): ThreadSummary =>
  ({ id, subject, sender, date: new Date().toISOString(), snippet: "hello", unread: true, viewUrl: "https://x/" + id, ...extra });

/** A mailbox with an inbox and a record of who you have written to. */
function box(inbox: ThreadSummary[], wroteTo: string[] = []) {
  const searches: string[] = [];
  const mb = {
    ownAddress: async () => "me@example.com",
    listUnreadInbox: async () => inbox,
    search: async (q: string) => {
      searches.push(q);
      const m = /in:sent to:(\S+)/.exec(q);
      if (m) return wroteTo.includes(m[1]!) ? [thread("sent1", "me@example.com", "Re: hi")] : [];
      return inbox;
    },
    getThread: async () => { throw new Error("not needed"); },
    createDraft: async () => ({ draftId: "d1", viewUrl: "https://x/d" }),
  } as unknown as Mailbox;
  return { mb, searches };
}
let modelCalls = 0; let lastHistory: Record<string, unknown> | undefined;
const llm = (answer: { category: string; needs_reply: boolean }): LLM => ({
  async create(req) {
    if (req.system.includes("[job:triage]")) {
      modelCalls += 1;
      lastHistory = (JSON.parse(String(req.messages[0]!.content)) as { sender_history?: Record<string, unknown> }).sender_history;
      return { content: [{ type: "tool_use", id: "t", name: "record_triage", input: { ...answer, reason: "r" } }], stop_reason: "tool_use", usage: { input_tokens: 5, output_tokens: 3 } } as never;
    }
    return { content: [{ type: "text", text: "ok", citations: null }], stop_reason: "end_turn", usage: { input_tokens: 1, output_tokens: 1 } } as never;
  },
});
const reset = () => { for (const t of ["threads", "senders", "drafts", "activity", "notifications"]) run(`DELETE FROM ${t}`); modelCalls = 0; lastHistory = undefined; };
const thr = (id: string) => get<{ category: string; needs_reply: number; decided_by: string; reason: string }>("SELECT * FROM threads WHERE id = ?", id)!;

console.log("Sender learning");

{
  assert.equal(S.addrOf("Priya Nair <Priya.Nair@Example.com>"), "priya.nair@example.com");
  assert.equal(S.addrOf("plain@example.com"), "plain@example.com");
  assert.equal(S.addrOf("no address here"), "");
  ok("addresses are pulled out of a From line and lowercased");
}

{
  // A mass mailing from someone you never wrote to is filed without asking the model, and remembered.
  reset();
  const t = thread("a1", "Deals <hello@shop.example>", "Big sale", { bulk: true });
  const { mb } = box([t]);
  await runTriage({ mailbox: mb, llm: llm({ category: "personal", needs_reply: true }) });
  assert.equal(modelCalls, 0, "no model call for an obvious mailing list");
  assert.equal(thr("a1").needs_reply, 0); assert.equal(thr("a1").decided_by, "sender");
  const row = S.getSender("hello@shop.example")!; assert.equal(row.kind, "subscription"); assert.equal(row.source, "opus");
  ok("a mailing list you never wrote to is recognised from its unsubscribe header without a model, and remembered");
}

{
  // The same shape of mail from someone you HAVE written to is not skipped: the model decides, and is told why.
  reset();
  const t = thread("b1", "Sam at Studio <hello@studio.example>", "Re: your quote", { bulk: true });
  const { mb } = box([t], ["hello@studio.example"]);
  await runTriage({ mailbox: mb, llm: llm({ category: "jaded", needs_reply: false }) });
  assert.equal(modelCalls, 1, "someone you have written to goes to the model");
  assert.equal(lastHistory!.you_have_written_to_them, true); assert.equal(lastHistory!.unsubscribe_or_bulk_header, true);
  assert.notEqual(S.getSender("hello@studio.example")?.kind, "subscription");
  ok("someone you have written to is never auto-skipped, and the model is shown that history");
}

{
  // A plain person: model decides, and the history it sees says they are not automated.
  reset();
  const t = thread("c1", "Priya <priya@example.com>", "Are you free in June?");
  const { mb } = box([t]);
  await runTriage({ mailbox: mb, llm: llm({ category: "personal", needs_reply: true }) }, );
  assert.equal(modelCalls, 1); assert.equal(lastHistory!.looks_automated, false); assert.equal(lastHistory!.you_have_written_to_them, false);
  assert.equal(thr("c1").needs_reply, 1);
  ok("a person is left to the model, with history that says they are not a robot");
}

{
  // The sent-mail lookup is asked once per sender, not once per email.
  reset();
  const { mb, searches } = box([thread("d1", "Al <al@example.com>", "one"), thread("d2", "Al <al@example.com>", "two")]);
  await runTriage({ mailbox: mb, llm: llm({ category: "personal", needs_reply: true }) });
  assert.equal(searches.filter((q) => q.startsWith("in:sent")).length, 1);
  ok("Gmail is asked whether you ever wrote to a sender only once");
}

{
  // Three emails and none needed a reply: that is a list. A person who needed a reply once is not.
  reset();
  for (let i = 0; i < 3; i++) S.record("news@club.example", false);
  assert.equal(S.getSender("news@club.example")!.kind, "unknown", "needs to be known as never written to first");
  run("UPDATE senders SET replied = 0 WHERE addr = 'news@club.example'");
  S.record("news@club.example", false);
  assert.equal(S.getSender("news@club.example")!.kind, "subscription");
  for (let i = 0; i < 3; i++) S.record("kim@example.com", i === 1);
  run("UPDATE senders SET replied = 0 WHERE addr = 'kim@example.com'"); S.record("kim@example.com", false);
  assert.equal(S.getSender("kim@example.com")!.kind, "unknown");
  ok("a sender whose emails never needed a reply becomes a subscription; one who needed a reply once does not");
}

{
  // What you do with drafts teaches it: two dismissals, or one "never", and Opus cannot overrule you.
  reset();
  S.dismissedDraftFor("promo@x.example", false); assert.equal(S.getSender("promo@x.example")!.kind, "unknown");
  S.dismissedDraftFor("promo@x.example", false); assert.equal(S.getSender("promo@x.example")!.kind, "subscription");
  S.dismissedDraftFor("bank@x.example", true); assert.equal(S.getSender("bank@x.example")!.source, "you");
  S.learn("bank@x.example", "person", "opus", "looks real"); assert.equal(S.getSender("bank@x.example")!.kind, "subscription", "Opus does not overrule you");
  S.markReplied("promo@x.example"); assert.equal(S.getSender("promo@x.example")!.kind, "person", "writing back to them makes them a person");
  S.forget("bank@x.example"); assert.equal(S.getSender("bank@x.example"), undefined);
  assert.equal(S.listLearned().every((r) => r.kind === "subscription"), true);
  ok("dismissing twice teaches Opus, 'never' is final, writing back flips it, and any lesson can be forgotten");
}

{
  // Once learned, later mail from them costs nothing and is filed like the last one.
  reset();
  run("INSERT INTO threads (id, subject, sender, received_at, category, needs_reply, reason, decided_by, triaged_at) VALUES ('old', 's', 'Bank <alerts@bank.example>', '2026-01-01', 'bills', 0, 'r', 'model', '2026-01-01')");
  S.dismissedDraftFor("alerts@bank.example", true);
  const { mb } = box([thread("e1", "Bank <alerts@bank.example>", "Your statement")]);
  await runTriage({ mailbox: mb, llm: llm({ category: "personal", needs_reply: true }) });
  assert.equal(modelCalls, 0); assert.equal(thr("e1").category, "bills"); assert.equal(thr("e1").needs_reply, 0);
  assert.equal(all("SELECT id FROM drafts").length, 0, "no draft is written for them");
  ok("a sender you ruled out is filed like their last email, with no model call and no draft");
}

{
  // The schedule and the button at the same moment: one read of the inbox, one bill, one draft.
  reset();
  const { mb } = box([thread("j1", "Someone New <new@people.example>", "Question")]);
  const deps = { mailbox: mb, llm: llm({ category: "personal", needs_reply: false }) };
  const [a, b] = await Promise.all([runTriage(deps), runTriage(deps)]);
  assert.equal(modelCalls, 1); assert.deepEqual(a, b);
  await runTriage(deps); assert.equal(modelCalls, 1, "it can run again afterwards, and does not sort the same email twice");
  ok("two requests to sort mail at once share one run");
}

console.log(`\nsender tests passed (${n} groups)`);

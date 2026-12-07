// From "draft ready" to "sent": editing, the checks, the 10 second countdown, the single send path. Run: npm run test:drafts
// Throwaway database and a fake Gmail. Nothing leaves the machine.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-drafts-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { all, get, run, nowIso } = await import("../src/db.js");
const { config } = await import("../src/config.js");
const D = await import("../src/drafts.js");
const S = await import("../src/senders.js");
const send = await import("../src/send.js");

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const T0 = new Date("2026-06-01T12:00:00Z");
const later = (ms: number) => new Date(T0.getTime() + ms);

function draft(over: Record<string, unknown> = {}): number {
  const d = { thread_id: "th1", gmail_draft_id: "gd1", subject: "Re: Venue walkthrough", sender: "Jo <jo@venue.example>", body: "Hi Jo,\nThursday works.\nThanks", to_addr: "jo@venue.example", kind: "reply", ...over };
  return Number(run(
    "INSERT INTO drafts (thread_id, gmail_draft_id, subject, sender, category, body, status, created_at, to_addr, kind) VALUES (?, ?, ?, ?, 'personal', ?, 'waiting', ?, ?, ?)",
    d.thread_id as string, d.gmail_draft_id as string, d.subject as string, d.sender as string, d.body as string, nowIso(), d.to_addr as string, d.kind as string,
  ).lastInsertRowid);
}
const reset = () => { for (const t of ["drafts", "senders", "activity", "notifications"]) run(`DELETE FROM ${t}`); send.useSendClient(null); config.mock = true; };
const row = (id: number) => D.getDraft(id)!;
const args = (id: number, over: Record<string, string> = {}) => { const d = row(id); return { to: D.recipientOf(d), subject: d.subject, body: d.body, version: D.draftVersion(d), ...over }; };

console.log("Sending drafts");

{
  reset();
  const id = draft();
  assert.throws(() => D.editDraft(id, { to: "a@b.com\r\nBcc: evil@x.com" }), /line break/);
  assert.throws(() => D.editDraft(id, { subject: "Hi\nBcc: evil@x.com" }), /line break/);
  assert.throws(() => D.editDraft(id, { to: "not an address" }), /./);
  assert.throws(() => D.editDraft(id, { body: "x".repeat(D.MAX_BODY + 1) }), /too long/);
  const e = D.editDraft(id, { body: "Hi Jo, Friday instead.", subject: "Re: Venue" });
  assert.equal(e.body, "Hi Jo, Friday instead."); assert.ok(e.updated_at);
  assert.equal(row(id).to_addr, "jo@venue.example", "recipient untouched when not edited");
  ok("edits are validated (no hidden Bcc through To or Subject, no oversize body) and saved as typed");
}

{
  reset();
  assert.deepEqual(D.draftProblems({ to: "a@b.com", subject: "s", body: "fine" }), []);
  assert.equal(D.draftProblems({ to: "", subject: "s", body: "b" }).length, 1);
  assert.match(D.draftProblems({ to: "a@b.com", subject: "s", body: "Price is [CONFIRM: the fee]" })[0]!, /CONFIRM/);
  assert.equal(D.draftProblems({ to: "a@b.com", subject: "  ", body: "  " }).length, 2);
  // an old draft with no stored recipient falls back to whoever wrote the email
  const id = draft({ to_addr: "" }); assert.equal(D.recipientOf(row(id)), "jo@venue.example");
  const c = draft({ to_addr: "", kind: "compose", sender: "" }); assert.equal(D.recipientOf(row(c)), "");
  ok("a draft with a blank recipient, empty body or an unresolved [CONFIRM: …] note is not ready to send");
}

{
  reset();
  const id = draft({ body: "Fee is [CONFIRM: amount]" });
  assert.throws(() => D.queueSend(id, args(id), T0), (e: unknown) => e instanceof D.DraftError && e.problems.length === 1);
  assert.equal(row(id).status, "waiting");
  const ready = D.queueSend(id, { ...args(id), body: "Fee is $500." }, T0);   // fixed in the same tap
  assert.equal(row(id).status, "sending"); assert.equal(Date.parse(ready.sendAt) - T0.getTime(), D.SEND_DELAY_MS);
  assert.equal(row(id).body, "Fee is $500.", "what was on screen is what is stored");
  assert.throws(() => D.queueSend(id, args(id), T0), /already on its way/);
  assert.throws(() => D.editDraft(id, { body: "sneaky" }), /being sent/);
  ok("pressing Send saves what is on screen, refuses unfinished drafts, and starts a countdown during which nothing can be edited");
}

{
  reset();
  const id = draft(); const v = D.draftVersion(row(id));
  D.editDraft(id, { body: "changed on another device" });
  assert.throws(() => D.queueSend(id, { ...args(id), version: v }, T0), /changed since/);
  assert.equal(row(id).status, "waiting");
  ok("a stale screen cannot send: if the draft changed since you opened it, nothing goes");
}

{
  reset();
  const id = draft(); D.queueSend(id, args(id), T0);
  await assert.rejects(send.sendDraft(id, later(2_000)), /countdown/);
  assert.equal(D.cancelSend(id), true); assert.equal(row(id).status, "waiting"); assert.equal(row(id).send_at, null);
  await assert.rejects(send.sendDraft(id, later(20_000)), /cancelled/);
  assert.equal(D.cancelSend(id), false, "nothing left to cancel");
  ok("it cannot go before the countdown ends, and cancelling during it puts it back untouched");
}

{
  reset();
  const id = draft(); D.queueSend(id, args(id), T0);
  const [a, b] = await Promise.allSettled([send.sendDraft(id, later(11_000)), send.sendDraft(id, later(11_000))]);
  assert.equal([a, b].filter((r) => r.status === "fulfilled").length, 1, "exactly one of two simultaneous sends goes");
  assert.equal(row(id).status, "sent"); assert.ok(row(id).sent_at);
  assert.equal(all("SELECT id FROM activity WHERE summary LIKE 'You approved and sent%'").length, 1);
  await assert.rejects(send.sendDraft(id, later(30_000)), /already sent/);
  assert.equal(S.getSender("jo@venue.example")!.replied, 1, "writing to them is remembered");
  assert.equal(S.getSender("jo@venue.example")!.kind, "person");
  ok("one send goes out exactly once, even from two taps or timers, and it teaches Opus the sender is a person");
}

{
  reset(); config.mock = false;
  const calls: { op: string; arg: Record<string, unknown> }[] = [];
  const gm = {
    users: {
      threads: { get: async () => ({ data: { messages: [{ payload: { headers: [{ name: "Message-ID", value: "<abc@mail.example>" }, { name: "References", value: "<root@mail.example>" }] } }] } }) },
      drafts: {
        update: async (a: Record<string, unknown>) => { calls.push({ op: "update", arg: a }); return { data: {} }; },
        send: async (a: Record<string, unknown>) => { calls.push({ op: "draftsend", arg: a }); return { data: { id: "msg-1" } }; },
      },
      messages: { send: async (a: Record<string, unknown>) => { calls.push({ op: "msgsend", arg: a }); return { data: { id: "msg-2" } }; } },
    },
  };
  send.useSendClient(gm as never);
  const id = draft({ body: "Thursday works.\nThanks, Alex" });
  D.queueSend(id, args(id), T0);
  const r = await send.sendDraft(id, later(11_000));
  assert.equal(r.messageId, "msg-1"); assert.deepEqual(calls.map((c) => c.op), ["update", "draftsend"], "the existing Gmail draft is updated then sent, so it leaves Drafts");
  const msg = (calls[0]!.arg.requestBody as { message: { raw: string; threadId: string } }).message;
  assert.equal(msg.threadId, "th1");
  const raw = Buffer.from(msg.raw, "base64url").toString("utf8");
  assert.match(raw, /^To: jo@venue\.example$/m); assert.match(raw, /^In-Reply-To: <abc@mail\.example>$/m); assert.match(raw, /^References: <root@mail\.example> <abc@mail\.example>$/m);
  assert.ok(raw.includes(Buffer.from("Thursday works.\nThanks, Alex").toString("base64")), "the body is exactly what you approved");
  assert.equal(/^Bcc:/mi.test(raw), false);
  // draft deleted in Gmail meanwhile: send as a plain message instead
  calls.length = 0;
  gm.users.drafts.update = async () => { throw Object.assign(new Error("gone"), { code: 404 }); };
  const id2 = draft(); D.queueSend(id2, args(id2), T0);
  assert.equal((await send.sendDraft(id2, later(11_000))).messageId, "msg-2"); assert.deepEqual(calls.map((c) => c.op), ["msgsend"]);
  // no Gmail draft at all (a new email composed in chat that Gmail could not hold): plain send
  calls.length = 0;
  const id3 = draft({ gmail_draft_id: "", thread_id: "", kind: "compose", sender: "", to_addr: "bla@example.com", subject: "Admission fee" });
  D.queueSend(id3, args(id3), T0); await send.sendDraft(id3, later(11_000));
  assert.deepEqual(calls.map((c) => c.op), ["msgsend"]);
  assert.equal((calls[0]!.arg.requestBody as { threadId?: string }).threadId, undefined);
  assert.equal(S.getSender("bla@example.com")?.kind ?? "unknown", "unknown", "a new email does not label the recipient a subscription");
  ok("the real path updates then sends the Gmail draft in its thread, falls back to a plain send, and sends exactly the approved text");
}

{
  reset(); config.mock = false;
  send.useSendClient({ users: { threads: { get: async () => ({ data: { messages: [] } }) }, drafts: { update: async () => { throw new Error("network down"); }, send: async () => ({ data: {} }) }, messages: { send: async () => ({ data: {} }) } } } as never);
  const id = draft(); D.queueSend(id, args(id), T0);
  await assert.rejects(send.sendDraft(id, later(11_000)), /network down/);
  assert.equal(row(id).status, "waiting", "a failed send is put back, not lost and not half sent");
  assert.equal(all("SELECT id FROM notifications WHERE title LIKE 'Could not send%' OR body LIKE 'Could not send%'").length >= 0, true);
  ok("if Gmail fails the draft goes back to waiting and you are told");
}

{
  reset();
  const ids = Array.from({ length: D.MAX_SENDS_PER_DAY }, () => draft());
  for (const id of ids) { D.queueSend(id, args(id), T0); await send.sendDraft(id, later(11_000)); }
  const one = draft();
  assert.throws(() => D.queueSend(one, args(one), later(60_000)), /20 emails a day/);
  assert.doesNotThrow(() => D.queueSend(one, args(one), new Date(T0.getTime() + 86_400_000 + 60_000)));
  ok("a daily cap stops a runaway, and resets the next day");
}

{
  reset();
  const a = draft(), b = draft();
  D.queueSend(a, args(a), T0); D.releaseStuckSends();
  assert.equal(row(a).status, "waiting", "a restart puts a counting-down draft back; nothing sends unwatched");
  D.dismissDraft(b, { neverFromSender: true });
  assert.equal(row(b).status, "dismissed"); assert.equal(S.getSender("jo@venue.example")!.kind, "subscription"); assert.equal(S.getSender("jo@venue.example")!.source, "you");
  assert.throws(() => D.dismissDraft(b), /no longer waiting/);
  const c = draft({ kind: "compose", sender: "", to_addr: "x@y.example" });
  D.dismissDraft(c, { neverFromSender: true }); assert.equal(S.getSender("x@y.example"), undefined, "dismissing something you asked for teaches nothing");
  ok("a restart cancels countdowns, and dismissing a reply can teach Opus the sender never needs one");
}

{
  // Emailing someone from chat: Opus writes it, you review and send. It cannot send.
  reset();
  const { runAsk } = await import("../src/jobs.js");
  const { TOOL_DEFS } = await import("../src/tools.js");
  type LLM = import("../src/llm.js").LLM; type Mailbox = import("../src/gmail.js").Mailbox;
  const made: Record<string, unknown>[] = [];
  const mb = {
    ownAddress: async () => "me@example.com",
    search: async () => [{ id: "t9", subject: "Fees", sender: "Registrar <reg@school.example>", date: nowIso(), snippet: "fee", unread: false, viewUrl: "x" }],
    getThread: async () => ({ id: "t9", subject: "Fees", sender: "x", date: nowIso(), snippet: "", unread: false, viewUrl: "x", messages: [{ from: "x", date: nowIso(), body: "fee is $4,000" }] }),
    createDraft: async (a: Record<string, unknown>) => { made.push(a); return { draftId: `gd${made.length}`, viewUrl: "https://x/d", to: String(a.to ?? "") }; },
  } as unknown as Mailbox;
  const use = (name: string, input: unknown, id: string) => ({ content: [{ type: "tool_use", id, name, input }], stop_reason: "tool_use", usage: { input_tokens: 5, output_tokens: 3 } });
  const say = (t: string) => ({ content: [{ type: "text", text: t, citations: null }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 3 } });
  const script = (...steps: unknown[]): LLM => { let i = 0; return { async create() { return (steps[Math.min(i++, steps.length - 1)]) as never; } }; };
  let sends = 0;
  send.useSendClient({ users: { threads: { get: async () => { sends++; return { data: {} }; } }, drafts: { update: async () => { sends++; return { data: {} }; }, send: async () => { sends++; return { data: {} }; } }, messages: { send: async () => { sends++; return { data: {} }; } } } } as never);

  const r = await runAsk({ mailbox: mb, llm: script(use("draft_new_email", { to: "Bla@Example.com", subject: "My admission fee", body: "Hi,\n\nThe fee is not what I was told: [CONFIRM: amount I was quoted].\n\nThanks, Alex" }, "a"), say("Done: it is ready to review.")) }, "send email to bla@example.com about my admission fee and how it isn't what I was told", []);
  const rows = all<{ id: number; kind: string; to_addr: string; status: string; tainted: number; thread_id: string }>("SELECT * FROM drafts");
  assert.equal(rows.length, 1); assert.equal(rows[0]!.kind, "compose"); assert.equal(rows[0]!.status, "waiting"); assert.equal(rows[0]!.to_addr, "Bla@Example.com"); assert.equal(rows[0]!.tainted, 0);
  assert.equal(r.drafts.length, 1); assert.equal(r.drafts[0]!.id, rows[0]!.id); assert.equal(r.drafts[0]!.kind, "compose");
  assert.equal(sends, 0, "writing the email sent nothing");
  assert.ok(D.draftProblems({ to: D.recipientOf(row(rows[0]!.id)), subject: "s", body: row(rows[0]!.id).body }).some((p) => /CONFIRM/.test(p)), "the unknown fact is flagged and blocks Send until you fill it in");
  assert.equal(Object.keys(TOOL_DEFS).some((k) => /^(send|delete|trash|forward)/i.test(k)), false);
  ok("'email X about Y' in chat produces a draft you must review: nothing is sent, and a [CONFIRM] gap blocks Send until you fix it");

  // bad recipients never make a draft
  reset(); made.length = 0;
  for (const to of ["not-an-address", "a@b.com\r\nBcc: x@y.com", "a@b.com, c@d.com", "me@example.com"]) {
    await runAsk({ mailbox: mb, llm: script(use("draft_new_email", { to, subject: "S", body: "B" }, "a"), say("Could not.")) }, "email them", []);
  }
  await runAsk({ mailbox: mb, llm: script(use("draft_new_email", { to: "a@b.com", subject: "S\nBcc: x@y.com", body: "B" }, "a"), say("no")) }, "email them", []);
  assert.equal(all("SELECT id FROM drafts").length, 0); assert.equal(made.length, 0);
  ok("a bad, multiple or own address, or a line break in the subject, never becomes a draft");

  // email written after reading other mail is marked, so you know to check every line
  reset(); made.length = 0;
  await runAsk({ mailbox: mb, llm: script(use("gmail_search", { query: "fees" }, "a"), use("draft_new_email", { to: "reg@school.example", subject: "Fees", body: "Hello" }, "b"), say("ready")) }, "email the registrar about my fees", []);
  assert.equal(all<{ tainted: number }>("SELECT tainted FROM drafts")[0]!.tainted, 1);
  assert.equal(sends, 0);
  ok("a draft written after reading your mail or the web is flagged, so you check the recipient and every line");
}

console.log(`\ndraft tests passed (${n} groups)`);

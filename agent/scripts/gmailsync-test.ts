// A draft kept the same in Opus and Gmail: edits both ways, sent from Gmail, and never sent twice. Run: npm run test:gmailsync
// Throwaway database and a made-up Gmail that behaves like the real one: every change to a draft gives it a new message id.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-gmailsync-"));
Object.assign(process.env, { DB_PATH: join(dir, "t.db"), OPUS_KEY_DIR: join(dir, "keys"), HOME: dir });
const { all, db, get, run } = await import("../src/db.js");
const { config } = await import("../src/config.js");
const D = await import("../src/drafts.js");
const S = await import("../src/gmailsync.js");
const send = await import("../src/send.js");
config.mock = false;

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const START = Date.now() - 3_600_000;

interface Msg { id: string; threadId: string; labelIds: string[]; internalDate: string; payload: Record<string, unknown> }
const head = (h: Record<string, string>) => Object.entries(h).map(([name, value]) => ({ name, value }));
const data = (s: string) => ({ data: Buffer.from(s).toString("base64url") });
class Fake {
  msgs = new Map<string, Msg>(); drafts = new Map<string, string>(); calls: string[] = []; n = 0; down = false;
  add(label: string, threadId: string, h: Record<string, string>, body: string, over: { html?: string; file?: string; at?: number } = {}): Msg {
    const id = (0xabc000 + ++this.n).toString(16).padStart(16, "1");
    const parts = [{ mimeType: "text/plain", body: data(body) }, ...(over.html ? [{ mimeType: "text/html", body: data(over.html) }] : []), ...(over.file ? [{ mimeType: "application/pdf", filename: over.file, body: { attachmentId: "a" } }] : [])];
    const m = { id, threadId, labelIds: [label], internalDate: String(over.at ?? Date.now()), payload: { mimeType: "multipart/mixed", headers: head({ "Message-ID": `<${id}@mail.example>`, ...h }), parts } };
    this.msgs.set(id, m);
    return m;
  }
  /** What you do in the Gmail app. */
  type(draftId: string, h: Record<string, string>, html: string, over: { file?: string; at?: number } = {}) {
    const old = this.msgs.get(this.drafts.get(draftId)!)!; this.msgs.delete(old.id);
    this.drafts.set(draftId, this.add("DRAFT", old.threadId, h, "wrapped", { html, ...over }).id);
  }
  tapSend(draftId: string) { const m = this.msgs.get(this.drafts.get(draftId)!)!; this.msgs.delete(m.id); this.drafts.delete(draftId); return this.add("SENT", m.threadId, Object.fromEntries((m.payload.headers as { name: string; value: string }[]).map((x) => [x.name, x.value])), "x"); }
  private raw(m: { raw: string; threadId?: string }, label: string) {
    const [top, ...rest] = Buffer.from(m.raw, "base64url").toString().split("\r\n\r\n");
    return this.add(label, m.threadId ?? `t${++this.n}`, Object.fromEntries(top!.split("\r\n").map((l) => [l.slice(0, l.indexOf(":")), l.slice(l.indexOf(":") + 2)])), Buffer.from(rest.join(""), "base64").toString());
  }
  private hit(name: string) { this.calls.push(name); if (this.down) throw new Error("network down"); }
  private gone(): never { throw Object.assign(new Error("gone"), { code: 404 }); }
  users = {
    getProfile: async () => ({ data: { emailAddress: "Me@Example.com" } }),
    threads: { get: async (a: { id: string }) => { this.hit("thread"); const messages = [...this.msgs.values()].filter((m) => m.threadId === a.id); if (!messages.length) this.gone(); return { data: { messages } }; } },
    messages: {
      list: async (a: { q: string }) => { this.hit(`search ${a.q}`); const to = /to:(\S+)/.exec(a.q)![1]!; return { data: { messages: [...this.msgs.values()].filter((m) => m.labelIds.includes("SENT") && JSON.stringify(m.payload.headers).toLowerCase().includes(to)) } }; },
      get: async (a: { id: string }) => ({ data: this.msgs.get(a.id) }),
      send: async (a: { requestBody: { raw: string; threadId?: string } }) => { this.hit("SEND"); return { data: this.raw(a.requestBody, "SENT") }; },
    },
    drafts: {
      get: async (a: { id: string }) => { this.hit("get"); const m = this.msgs.get(this.drafts.get(a.id) ?? ""); if (!m) this.gone(); return { data: { id: a.id, message: m } }; },
      create: async (a: { requestBody: { message: { raw: string; threadId?: string } } }) => { this.hit("create"); const m = this.raw(a.requestBody.message, "DRAFT"), id = `r${++this.n}`; this.drafts.set(id, m.id); return { data: { id, message: m } }; },
      update: async (a: { id: string; requestBody: { message: { raw: string; threadId?: string } } }) => { this.hit("update"); const old = this.drafts.get(a.id); if (!old) this.gone(); this.msgs.delete(old!); const m = this.raw(a.requestBody.message, "DRAFT"); this.drafts.set(a.id, m.id); return { data: { id: a.id, message: m } }; },
      send: async (a: { requestBody: { id: string } }) => { this.hit("SEND"); return { data: this.tapSend(a.requestBody.id) }; },
    },
  };
  body(draftId: string) { const p = (this.msgs.get(this.drafts.get(draftId)!)!.payload.parts as { body: { data: string } }[])[0]!; return Buffer.from(p.body.data, "base64url").toString(); }
}

let g = new Fake();
const BODY = "Hi Jo,\n\nThursday works.\n\nThanks";
/** A draft as Opus makes it: the same words in Gmail and in Opus. */
function make(over: { thread?: string; to?: string; subject?: string; kind?: string; body?: string } = {}): number {
  const d = { thread: "18f0a1b2c3d4e5f6", to: "jo@venue.example", subject: "Re: Venue walkthrough", kind: "reply", body: BODY, ...over };
  if (d.thread) g.add("INBOX", d.thread, { From: "Jo <jo@venue.example>", Subject: "Venue walkthrough" }, "When?", { at: START - 1000 });
  const m = g.add("DRAFT", d.thread || `t${++g.n}`, { To: d.to, Subject: d.subject }, d.body, { at: START }), gid = `r${++g.n}`;
  g.drafts.set(gid, m.id);
  if (d.thread) run("INSERT OR REPLACE INTO threads (id, subject, sender, received_at, category, needs_reply, triaged_at) VALUES (?, 'Venue walkthrough', 'Jo <jo@venue.example>', ?, 'personal', 1, ?)", d.thread, new Date(START).toISOString(), new Date(START).toISOString());
  return Number(run("INSERT INTO drafts (thread_id, gmail_draft_id, subject, sender, category, body, status, created_at, to_addr, kind, view_url) VALUES (?, ?, ?, ?, 'personal', ?, 'waiting', ?, ?, ?, ?)",
    d.thread, gid, d.subject, d.kind === "reply" ? "Jo <jo@venue.example>" : "", d.body, new Date(START).toISOString(), d.to, d.kind, `https://mail.google.com/mail/u/0/#drafts?compose=${m.id}`).lastInsertRowid);
}
const row = (id: number) => D.getDraft(id)!;
const reset = () => { for (const t of ["drafts", "threads", "senders", "activity", "contracts"]) run(`DELETE FROM ${t}`); g = new Fake(); S.useSyncClient(g as never); send.useSendClient(g as never); };
const sends = () => g.calls.filter((c) => c === "SEND").length;

console.log("Drafts in Opus and Gmail");
{
  reset(); const id = make();
  assert.ok(S.inStep(row(id)), "a new draft is the same in both");
  assert.equal(await S.pushDraft(id), "same"); assert.equal(g.calls.includes("update"), false, "nothing to write, so nothing is written");
  const before = row(id).view_url;
  D.editDraft(id, { body: "Hi Jo,\nFriday is better. Émilie" }); assert.equal(S.inStep(row(id)), false);
  await S.pushDraft(id);
  assert.equal(g.body(row(id).gmail_draft_id!), "Hi Jo,\nFriday is better. Émilie"); assert.ok(S.inStep(row(id)));
  assert.notEqual(row(id).view_url, before, "Gmail gave the draft a new id, so the link follows it"); assert.ok(row(id).view_url!.endsWith(row(id).gmail_message_id!));
  const m = g.msgs.get(row(id).gmail_message_id!)!, h = JSON.stringify(m.payload.headers);
  assert.equal(m.threadId, "18f0a1b2c3d4e5f6"); assert.match(h, /"In-Reply-To","value":"<1+/);
  const inReply = (m.payload.headers as { name: string; value: string }[]).find((x) => x.name === "In-Reply-To")!.value;
  assert.ok([...g.msgs.values()].find((x) => x.labelIds.includes("INBOX") && inReply.includes(x.id)), "it answers their email, not its own older draft");
  assert.equal(await S.checkDraft(id), "same"); assert.equal(sends(), 0);
  ok("a change in Opus reaches the Gmail draft, in the same conversation, and the link still opens it");
}
{
  reset(); const id = make(), gid = row(id).gmail_draft_id!;
  g.type(gid, { To: "Jo <jo@venue.example>", Subject: "Re: Venue walkthrough" }, '<div dir="ltr">Hi Jo,<div><br></div><div>Friday &amp; Saturday work.</div><div>Thanks</div></div><br><div class="gmail_quote"><div>On Mon, Jo wrote:</div><blockquote>When?</blockquote></div>');
  assert.equal(await S.checkDraft(id), "changed");
  assert.equal(row(id).body, "Hi Jo,\n\nFriday & Saturday work.\nThanks", "your words, without the quoted email");
  assert.ok(S.inStep(row(id))); assert.equal(await S.checkDraft(id), "same"); assert.equal(g.calls.includes("update"), false, "reading never writes");
  ok("a change in Gmail comes back into Opus");
}
{
  reset(); const a = make(), b = make({ thread: "18f0a1b2c3d4e5f7" });
  D.editDraft(a, { body: "Older words from Opus" });
  g.type(row(a).gmail_draft_id!, { To: "jo@venue.example", Subject: "Re: Venue walkthrough" }, "<div>Newer words from Gmail</div>", { at: Date.now() + 5000 });
  assert.equal(await S.pushDraft(a), "changed"); assert.equal(row(a).body, "Newer words from Gmail");
  g.type(row(b).gmail_draft_id!, { To: "jo@venue.example", Subject: "Re: Venue walkthrough" }, "<div>Older words from Gmail</div>", { at: START + 1000 });
  D.editDraft(b, { body: "Newer words from Opus" });
  await S.pushDraft(b); assert.equal(row(b).body, "Newer words from Opus"); assert.equal(g.body(row(b).gmail_draft_id!), "Newer words from Opus");
  ok("changed in both places: the newer words win, in either direction");
}
{
  reset(); const id = make(); g.tapSend(row(id).gmail_draft_id!);
  assert.equal(await S.checkWaiting(), 1);
  assert.equal(row(id).status, "sent"); assert.equal(D.waitingDrafts().length, 0);
  assert.equal(get<{ needs_reply: number }>("SELECT needs_reply FROM threads")!.needs_reply, 0, "they are no longer waiting on you");
  assert.match(all<{ summary: string }>("SELECT summary FROM activity").map((x) => x.summary).join(), /You sent "Re: Venue walkthrough" from Gmail/);
  assert.equal(S.mailboxKnown(), "me@example.com"); assert.equal(sends(), 0);
  ok("sent from Gmail: it leaves your list, and they stop counting as waiting on you");
}
{
  reset(); const id = make(), d = row(id);
  D.queueSend(id, { to: "jo@venue.example", subject: d.subject, body: d.body, version: D.draftVersion(d) });
  g.tapSend(d.gmail_draft_id!); // you also tapped Send in Gmail, during the countdown
  await send.sendDraft(id, new Date(Date.now() + 11_000));
  assert.equal(sends(), 0, "a second copy went out"); assert.equal(row(id).status, "sent");
  assert.equal([...g.msgs.values()].filter((m) => m.labelIds.includes("SENT")).length, 1);
  ok("sent from Gmail while Opus was counting down: it goes out once, not twice");
}
{
  reset(); const id = make({ thread: "", kind: "compose", to: "reg@school.example", subject: "Admission fee" });
  g.add("SENT", "elsewhere", { To: "Registrar <reg@school.example>", Subject: "Admission fee (old)" }, "x");
  g.add("SENT", "elsewhere", { To: "reg@school.example", Subject: "Admission fee" }, "x", { at: START - 5000 });
  assert.equal(await S.checkDraft(id), "same", "an older email, or one with another subject, is not this one");
  g.add("SENT", "new", { To: "Registrar <reg@school.example>", Subject: "Admission fee" }, "x"); // the filled-in copy the app sent
  assert.equal(await S.checkDraft(id), "sent"); assert.equal(sends(), 0);
  ok("a new email sent as a copy from the Gmail app is recognised by who it went to and its subject");
}
{
  reset(); const a = make(), b = make({ body: "Another way to say it" });
  g.tapSend(row(b).gmail_draft_id!);
  assert.equal(await S.checkDraft(a), "same", "the one still in Gmail was not the one you sent"); assert.equal(await S.checkDraft(b), "sent"); assert.equal(await S.checkDraft(a), "same");
  const c = g.add("SENT", "18f0a1b2c3d4e5f6", { To: "jo@venue.example", Subject: "Re: Venue walkthrough" }, "contract");
  db.exec("PRAGMA foreign_keys = OFF");
  const now = new Date().toISOString(), cols = all<{ name: string; notnull: number; dflt_value: string | null; type: string; pk: number }>("PRAGMA table_info(contracts)").filter((x) => x.notnull && x.dflt_value === null && !x.pk && x.name !== "message_id");
  run(`INSERT INTO contracts (message_id, ${cols.map((x) => x.name).join(", ")}) VALUES (?, ${cols.map(() => "?").join(", ")})`, c.id, ...cols.map((x) => (x.type === "TEXT" ? now : 1)));
  assert.equal(await S.checkDraft(a), "same", "a contract Opus sent in the conversation is not your reply");
  ok("other emails in the same conversation are not mistaken for this one");
}
{
  reset(); const id = make(), gid = row(id).gmail_draft_id!;
  g.msgs.delete(g.drafts.get(gid)!); g.drafts.delete(gid);
  assert.equal(await S.checkDraft(id), "gone"); assert.equal(row(id).status, "waiting", "Opus keeps its copy"); assert.equal(row(id).view_url, null);
  D.editDraft(id, { body: "Changed later" }); await S.pushDraft(id, true); assert.equal(g.drafts.size, 0, "saving in Opus does not bring back a draft you deleted");
  await S.pushDraft(id); assert.equal(g.drafts.size, 1, "Open in Gmail makes a new one"); assert.equal(g.body(row(id).gmail_draft_id!), "Changed later");
  ok("deleted in Gmail: Opus keeps its copy, and only makes another when you ask to open it there");
}
{
  reset(); const id = make(), gid = row(id).gmail_draft_id!;
  g.type(gid, { To: "jo@venue.example", Subject: "Re: Venue walkthrough" }, "<div>See attached.</div>", { file: "quote.pdf" });
  await S.checkDraft(id); assert.equal(row(id).gmail_files, 1); assert.equal(row(id).body, "See attached.");
  D.editDraft(id, { body: "New words" }); await S.pushDraft(id, true); await assert.rejects(S.pushDraft(id), /attachment or a Cc/); assert.equal(g.calls.includes("update"), false, "the attachment is still there");
  const cc = make({ thread: "18f0a1b2c3d4e5f8" }); g.type(row(cc).gmail_draft_id!, { To: "jo@venue.example", Cc: "sam@example.com", Subject: "Re: Venue walkthrough" }, "<div>Hi both</div>");
  await S.checkDraft(cc); assert.equal(row(cc).gmail_files, 1);
  const many = make({ thread: "18f0a1b2c3d4e5f9" }); g.type(row(many).gmail_draft_id!, { To: "a@x.example, b@x.example, c@x.example, d@x.example, e@x.example, f@x.example", Subject: "Hi" }, "<div>Hi all</div>");
  await S.checkDraft(many); assert.equal(row(many).gmail_files, 1); assert.equal(row(many).body, BODY);
  ok("an attachment, a Cc or a long list of people added in Gmail is never lost: that one can only be sent from there");
}
{
  reset(); const id = make(); D.editDraft(id, { body: "Mine" }); g.down = true;
  await assert.rejects(S.pushDraft(id), /network down/); assert.equal(row(id).body, "Mine"); assert.equal(S.inStep(row(id)), false);
  assert.equal(await S.checkWaiting(), 0); g.down = false; await S.pushDraft(id); assert.equal(g.body(row(id).gmail_draft_id!), "Mine");
  ok("Gmail not answering loses nothing, and the next try catches up");
}
{
  assert.equal(S.htmlToDraft("<p>One</p><p>Two<br>Three</p>"), "One\n\nTwo\nThree");
  assert.equal(S.htmlToDraft("<div>a&nbsp;b &lt;c&gt; &#8217;d&#x2019;</div><ul><li>x</li><li>y</li></ul><style>p{}</style><script>bad()</script>"), "a b <c> ’d’\n- x\n- y");
  assert.equal(S.htmlToDraft('<div>Hi</div><div class="gmail_quote">On Mon</div>'), "Hi");
  ok("an email edited in Gmail reads back as the lines you typed");
}
console.log(`\n${n} checks passed.`);

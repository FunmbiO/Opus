import type { gmail_v1 } from "@googleapis/gmail";
import { config } from "./config.js";
import { get, kvGet, kvSet, logActivity, run } from "./db.js";
import { DraftError, draftVersion, editDraft, getDraft, recipientOf, waitingDrafts, type DraftRow } from "./drafts.js";
import { gmailClient } from "./gmail.js";
import { buildDraftRaw, threadRefs } from "./mailraw.js";
import { addrOf, learn, markReplied } from "./senders.js";

/**
 * Keeps a draft in Opus and its copy in Gmail the same, so you can finish it in either place:
 *  - what you change in Opus is written to the Gmail draft;
 *  - what you change in Gmail is read back into Opus;
 *  - when you send it from Gmail, Opus notices and takes it off your list, so it can never go out twice.
 *
 * This file can write a draft. It cannot send or delete one, and no model tool reaches it. `npm run safety` enforces both.
 */

type Gmail = ReturnType<typeof gmailClient>;
let testGmail: Gmail | null = null, real: Gmail | null = null;
/** A stand-in for Gmail, for tests only. The server never sets it. */
export const useSyncClient = (g: Gmail | null) => { testGmail = g; };
const client = (): Gmail | null => testGmail ?? (config.mock ? null : (real ??= gmailClient()));

/** Every address in a To line, so adding a second person in Gmail counts as a change. */
const people = (v: string) => (v.toLowerCase().match(/[^\s<>,;"]+@[^\s<>,;"]+/g) ?? []).sort().join(",");
const isGone = (e: unknown) => { const x = e as { code?: number | string; status?: number }; return Number(x?.code) === 404 || x?.status === 404; };
const header = (m: gmail_v1.Schema$Message | undefined, name: string) => m?.payload?.headers?.find((h) => h.name?.toLowerCase() === name.toLowerCase())?.value ?? "";
const plain = (s: string) => s.replace(/\r\n?/g, "\n").replace(/[ \t\u00a0]+$/gm, "").trim();
const linked = (d: DraftRow) => !!d.gmail_draft_id && !d.gmail_draft_id.startsWith("mock");

// ---- reading a draft you may have edited in Gmail ----

const ENTITY: Record<string, string> = { amp: "&", lt: "<", gt: ">", quot: '"', apos: "'", nbsp: " " };
/** Gmail saves an edited draft as HTML, one <div> per line. This gives back the lines you typed, without the quoted email under them. */
export function htmlToDraft(html: string): string {
  const own = html.replace(/<(style|script|head)\b[\s\S]*?<\/\1>/gi, "").split(/<div[^>]*class="[^"]*gmail_quote|<blockquote\b/i)[0]!;
  let out = "";
  const line = () => { if (out && !out.endsWith("\n")) out += "\n"; };
  for (const part of own.split(/(<[^>]*>)/)) {
    const tag = /^<(\/?)([a-z0-9]+)/i.exec(part), name = tag?.[2]?.toLowerCase();
    if (!part.startsWith("<")) out += part.replace(/[ \t\r\n]+/g, " ").replace(/^ /, out.endsWith("\n") || !out ? "" : " ");
    else if (name === "br") out += "\n";
    else if (name === "li" && !tag![1]) { line(); out += "- "; }
    else if (name === "p" && tag![1]) { line(); out += "\n"; }
    else if (name && /^(div|p|li|ul|ol|tr|h[1-6])$/.test(name)) line();
  }
  out = out.replace(/&(?:#(\d+)|#x([0-9a-f]+)|(\w+));/gi, (all, d, h, n) => {
    const c = d ? Number(d) : h ? parseInt(h, 16) : null;
    return c !== null ? (c > 0 && c < 0x110000 ? String.fromCodePoint(c) : "") : ENTITY[String(n).toLowerCase()] ?? all;
  });
  return plain(out).replace(/\n{3,}/g, "\n\n");
}

function readBody(m: gmail_v1.Schema$Message | undefined): { text: string; files: number } {
  let text = "", html = "", files = 0;
  const walk = (p: gmail_v1.Schema$MessagePart | undefined) => {
    if (!p) return;
    const data = p.body?.data ? Buffer.from(p.body.data, "base64url").toString("utf8") : "";
    if (p.filename) files += 1;
    else if (p.mimeType === "text/html") html += data;
    else if (p.mimeType === "text/plain") text += data;
    p.parts?.forEach(walk);
  };
  walk(m?.payload);
  // The plain version Gmail makes breaks long lines, so the HTML one is closer to what you typed.
  return { text: html ? htmlToDraft(html) : plain(text.split(/\n(?:On .{10,120} wrote:)\s*\n>/)[0]!), files };
}

// ---- did you send it yourself? ----

export interface SentMail { id: string; at: string }
/** Already accounted for: another draft, or a contract, that went out in the same conversation. */
const fromOpus = (id: string) => !!get("SELECT 1 FROM drafts WHERE sent_message_id = ? UNION ALL SELECT 1 FROM contracts WHERE message_id = ?", id, id);
/** An email you sent since the draft was written: in the same conversation, or to the same person with the same subject. */
export async function alreadySent(gmail: Gmail, d: DraftRow): Promise<SentMail | null> {
  const since = Date.parse(d.created_at);
  const ok = (m: gmail_v1.Schema$Message | undefined) => !!m?.id && !fromOpus(m.id) && !!m.labelIds?.includes("SENT") && !m.labelIds.includes("DRAFT") && Number(m.internalDate ?? 0) >= since;
  const as = (m: gmail_v1.Schema$Message): SentMail => ({ id: m.id!, at: new Date(Number(m.internalDate)).toISOString() });
  const thread = d.thread_id || d.gmail_thread_id;
  if (thread) {
    try {
      const t = await gmail.users.threads.get({ userId: "me", id: thread, format: "metadata", metadataHeaders: ["Subject"] });
      const hit = (t.data.messages ?? []).filter(ok).at(-1);
      if (hit) return as(hit);
    } catch (e) { if (!isGone(e)) throw e; }
  }
  const to = addrOf(recipientOf(d)), subject = d.subject.trim();
  if (!to || !subject || !gmail.users.messages?.list) return null;
  const q = `in:sent to:${to} subject:"${subject.replace(/["\\]/g, " ")}" after:${Math.floor(since / 1000)}`;
  const found = await gmail.users.messages.list({ userId: "me", q, maxResults: 5 });
  for (const x of found.data.messages ?? []) {
    const m = (await gmail.users.messages.get({ userId: "me", id: x.id!, format: "metadata", metadataHeaders: ["To", "Subject"] })).data;
    if (ok(m) && header(m, "Subject").trim() === subject && header(m, "To").toLowerCase().includes(to)) return as(m);
  }
  return null;
}

/** Takes a draft off your list because it has gone out. Teaches Opus the same things as pressing Send here would. */
export function recordSent(d: DraftRow, sent: SentMail) {
  if (Number(run("UPDATE drafts SET status = 'sent', sent_at = ?, sent_message_id = ?, send_at = NULL WHERE id = ? AND status IN ('waiting', 'sending-now')", sent.at, sent.id, d.id).changes) !== 1) return;
  if (d.thread_id) run("UPDATE threads SET needs_reply = 0 WHERE id = ?", d.thread_id);
  const addr = addrOf(recipientOf(d));
  if (addr) { markReplied(addr); if (d.kind === "reply") learn(addr, "person", "opus", "you replied to them"); }
  logActivity({ kind: "system", job: "drafts", summary: `You sent "${d.subject.slice(0, 80)}" from Gmail` });
}

// ---- keeping the two the same ----

/** One thing at a time per draft, so a save and a check never cross. */
const lines = new Map<number, Promise<unknown>>();
function inTurn<T>(id: number, fn: () => Promise<T>): Promise<T> {
  const p = (lines.get(id) ?? Promise.resolve()).catch(() => undefined).then(fn);
  lines.set(id, p);
  void p.catch(() => undefined).finally(() => { if (lines.get(id) === p) lines.delete(id); });
  return p;
}

/** True when the Gmail draft holds what Opus holds. Opus writes both at the start, so an unedited draft is in step. */
export const inStep = (d: DraftRow) => linked(d) && draftVersion(d) === (d.gmail_version ?? d.created_at);
const lastSeen = (d: DraftRow) => d.gmail_message_id ?? /[?&]compose=(\w+)/.exec(d.view_url ?? "")?.[1] ?? "";

export type Check = "same" | "changed" | "sent" | "gone" | "skipped";
async function look(gmail: Gmail, id: number): Promise<Check> {
  const d = getDraft(id);
  if (!d || d.status !== "waiting" || d.gmail_draft_id?.startsWith("mock")) return "skipped";
  let m: gmail_v1.Schema$Message | undefined;
  if (linked(d)) try { m = (await gmail.users.drafts.get({ userId: "me", id: d.gmail_draft_id!, format: "full" })).data.message; } catch (e) { if (!isGone(e)) throw e; }
  // Two drafts in one conversation, and this one is still in Gmail: the email you sent was the other one.
  const other = !!m && !!d.thread_id && !!get("SELECT 1 FROM drafts WHERE thread_id = ? AND id <> ? AND status = 'waiting'", d.thread_id, id);
  const sent = other ? null : await alreadySent(gmail, d);
  if (sent) { recordSent(d, sent); return "sent"; }
  if (!linked(d)) return "skipped";
  if (!m) { // you deleted it in Gmail. Opus keeps its own copy until you dismiss it.
    run("UPDATE drafts SET gmail_draft_id = NULL, gmail_message_id = NULL, gmail_version = NULL, view_url = NULL, gmail_files = 0 WHERE id = ?", id);
    return "gone";
  }
  const now = getDraft(id)!; // you may have saved while Gmail was answering
  if (now.status !== "waiting") return "skipped";
  const { text, files: attached } = readBody(m), seen = lastSeen(now) === m.id;
  // Opus only knows To, subject and words. Anything else you add in Gmail has to be sent from Gmail.
  let files = attached + (header(m, "Cc") || header(m, "Bcc") ? 1 : 0);
  run("UPDATE drafts SET gmail_thread_id = ?, gmail_files = ? WHERE id = ? AND (gmail_thread_id IS NOT ? OR gmail_files <> ?)", m.threadId ?? null, files, id, m.threadId ?? null, files);
  if (seen) return "same";
  const theirs = { to: header(m, "To"), subject: header(m, "Subject"), body: text };
  const same = plain(now.body) === plain(theirs.body) && now.subject.trim() === theirs.subject.trim() && people(recipientOf(now)) === people(theirs.to);
  // Changed in both places: the newer one wins.
  if (!same && !inStep(now) && Date.parse(draftVersion(now)) > Number(m.internalDate ?? 0)) return "same";
  let after = now;
  if (!same) {
    try { after = editDraft(id, theirs); } catch (e) {
      if (!(e instanceof DraftError)) throw e;
      files += 1; // too long, or more people than Opus sends to: it can only go from Gmail
      run("UPDATE drafts SET gmail_files = ? WHERE id = ?", files, id);
      return "same";
    }
  }
  run("UPDATE drafts SET gmail_message_id = ?, gmail_version = ? WHERE id = ?", m.id ?? null, draftVersion(after), id);
  return same ? "same" : "changed";
}

/** Reads the Gmail copy: picks up your changes, and notices when you sent or deleted it there. */
export const checkDraft = (id: number): Promise<Check> => inTurn(id, async () => { const g = client(); return g ? look(g, id) : "skipped"; });

async function write(gmail: Gmail, id: number, quiet: boolean) {
  const d = getDraft(id);
  if (!d || d.status !== "waiting" || inStep(d)) return;
  if (quiet && (d.gmail_files || !linked(d))) return;
  if (d.gmail_files) throw new DraftError("You added something in Gmail that Opus cannot send, such as an attachment or a Cc. Change the words there too, so it is not lost.");
  let refs: Awaited<ReturnType<typeof threadRefs>> | undefined, threadId: string | undefined;
  if (d.thread_id) { try { refs = await threadRefs(gmail, d.thread_id); threadId = d.thread_id; } catch (e) { if (!isGone(e)) throw e; } }
  const raw = Buffer.from(buildDraftRaw({ to: recipientOf(d), subject: d.subject, body: d.body }, refs)).toString("base64url");
  const message = { raw, threadId };
  const res = linked(d)
    ? await gmail.users.drafts.update({ userId: "me", id: d.gmail_draft_id!, requestBody: { id: d.gmail_draft_id!, message } })
    : await gmail.users.drafts.create({ userId: "me", requestBody: { message } });
  const m = res.data.message;
  run("UPDATE drafts SET gmail_draft_id = ?, gmail_message_id = ?, gmail_thread_id = ?, gmail_version = ?, view_url = ? WHERE id = ?",
    res.data.id ?? d.gmail_draft_id, m?.id ?? null, m?.threadId ?? d.gmail_thread_id, draftVersion(d), m?.id ? `https://mail.google.com/mail/u/0/#drafts?compose=${m.id}` : d.view_url, id);
}

/** Makes the Gmail draft match Opus. Looks first, so changes you made in Gmail are never written over by older words. */
/** `quiet` is for saving in the background: it never puts back a draft you deleted in Gmail. */
export const pushDraft = (id: number, quiet = false): Promise<Check> => inTurn(id, async () => {
  const g = client();
  if (!g) return "skipped";
  const seen = await look(g, id);
  if (seen !== "sent") await write(g, id, quiet);
  return seen;
});

/** Which mailbox this is, so a link can open the right account in the Gmail app. */
export async function mailboxAddress(fresh = false): Promise<string> {
  const have = kvGet("gmail:address");
  if (have && !fresh) return have;
  const g = client();
  const me = g ? ((await g.users.getProfile({ userId: "me" })).data.emailAddress ?? "").toLowerCase() : "";
  if (me && me !== have) kvSet("gmail:address", me);
  return me;
}

/** After each mail check: every waiting draft, so your list is right even if you never came back to Opus. */
export async function checkWaiting(): Promise<number> {
  if (!client()) return 0;
  await mailboxAddress(true).catch(() => "");
  let sent = 0;
  for (const d of waitingDrafts()) if (d.status === "waiting" && (await checkDraft(d.id).catch(() => "skipped")) === "sent") sent += 1;
  return sent;
}

/** What the dashboard needs to open this draft in Gmail. */
export const gmailSide = (d: DraftRow) => ({ thread: d.thread_id && !d.thread_id.startsWith("mock") ? d.thread_id : null, saved: inStep(d), files: d.gmail_files });
export const mailboxKnown = () => kvGet("gmail:address") ?? null;
export const draftExists = (id: number) => !!get("SELECT 1 FROM drafts WHERE id = ? AND status = 'waiting'", id);

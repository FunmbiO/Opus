import { config } from "./config.js";
import { cleanHeader, cleanRecipients, encodeHeader, safeCopied } from "./mailsafe.js";
import { buildPdf, getContract, getSettings, problems, type Contract } from "./contracts.js";
import { get, logActivity, nowIso, run } from "./db.js";
import { gmailClient } from "./gmail.js";
import { notify } from "./notify.js";
import { draftProblems, getDraft, recipientOf, type DraftRow } from "./drafts.js";
import { addrOf, learn, markReplied } from "./senders.js";

/**
 * THE ONLY PLACE OPUS CAN SEND EMAIL.
 *
 * - Not a model tool: nothing the model can call reaches this file.
 * - Only server.ts imports it, and only from the "Approve and send" route
 *   that you trigger by hand in the dashboard. `npm run safety` enforces both.
 * - It sends two things: the saved contract PDF plus its cover note, to the
 *   address on the contract, exactly as it was when you approved it; and an
 *   email draft (a reply, or a new email you asked for in chat) exactly as you
 *   last saw it, after a 10 second countdown you can cancel.
 */

/** A stand-in for Gmail, for tests only. The server never sets it. */
let testGmail: ReturnType<typeof gmailClient> | null = null;
export const useSendClient = (g: ReturnType<typeof gmailClient> | null) => { testGmail = g; };

export class SendRefused extends Error {
  constructor(message: string, public problems: string[] = []) {
    super(message);
  }
}

const b64 = (s: string) => Buffer.from(s, "utf8").toString("base64");
const wrap = (s: string) => s.replace(/(.{76})/g, "$1\r\n");
const safeName = (s: string) => s.replace(/[^A-Za-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 40) || "Client";

function fillCover(c: Contract) {
  const s = getSettings();
  return { subject: c.coverSubject, body: c.coverBody, signer: s.business.name };
}

export interface Approval {
  contractId: number;
  /** Must equal the address on the contract, so a stale screen cannot send to the wrong person. */
  to: string;
  /** The contract version you were looking at. If it changed since, nothing is sent. */
  version: string;
}

export async function sendContract(a: Approval): Promise<{ messageId: string }> {
  const c = getContract(a.contractId);
  if (!c) throw new SendRefused("No such contract.");
  if (c.status === "sent") throw new SendRefused(`This contract was already sent on ${c.sentAt?.slice(0, 10)}.`);
  if (c.updatedAt !== a.version) throw new SendRefused("The contract changed after you opened it. Review it again, then approve.");
  if (c.clientEmail.trim().toLowerCase() !== a.to.trim().toLowerCase()) throw new SendRefused("The recipient does not match the contract.");
  const issues = problems(c);
  if (issues.length) throw new SendRefused("The contract is not ready to send.", issues);

  const pdf = await buildPdf(c);
  const { subject: coverSubject, body } = fillCover(c);
  const inq = get<{ thread_id: string | null }>("SELECT thread_id FROM inquiries WHERE id = ?", c.inquiryId);

  let messageId = `mock-${Date.now()}`;
  if (config.mock) {
    console.log(`[mock] Would send "${coverSubject}" to ${c.clientEmail} with a ${pdf.length} byte PDF. Nothing was sent.`);
  } else {
    const gmail = gmailClient();
    let subject = coverSubject;
    const extra: string[] = [];
    let threadId: string | undefined;

    // Reply inside the original conversation when there is one.
    if (inq?.thread_id) {
      try {
        const t = await gmail.users.threads.get({ userId: "me", id: inq.thread_id, format: "metadata", metadataHeaders: ["Subject", "Message-ID", "References"] });
        const msgs = t.data.messages ?? [];
        const hdr = (m: (typeof msgs)[number] | undefined, n: string) => m?.payload?.headers?.find((h) => h.name?.toLowerCase() === n.toLowerCase())?.value ?? "";
        const base = hdr(msgs[0], "Subject");
        const last = msgs[msgs.length - 1];
        const id = hdr(last, "Message-ID");
        if (base) subject = /^re:/i.test(base) ? base : `Re: ${base}`;
        if (id) extra.push(`In-Reply-To: ${id}`, `References: ${[hdr(last, "References"), id].filter(Boolean).join(" ")}`);
        threadId = inq.thread_id;
      } catch {
        // Fall back to a new conversation.
      }
    }

    // The address comes from a form and from you; a line break in it would let someone add a hidden Bcc.
    let to: string;
    try { to = cleanRecipients(c.clientEmail); } catch (e) { throw new SendRefused(e instanceof Error ? e.message : "The client's email address is not valid."); }
    const boundary = `opus_${Date.now().toString(36)}`;
    const filename = `${safeName(getSettings().business.name)}-Agreement-${safeName(c.clientName)}.pdf`;
    // Send as your business address. Gmail only honours this if it is set up under
    // Settings > Accounts > "Send mail as"; otherwise it quietly uses your own address.
    const biz = getSettings().business;
    const from = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(biz.email) ? [`From: ${encodeHeader(biz.name)} <${biz.email}>`, `Reply-To: ${biz.email}`] : [];
    const raw = [
      ...from,
      `To: ${to}`,
      `Subject: ${encodeHeader(subject)}`,
      ...extra,
      "MIME-Version: 1.0",
      `Content-Type: multipart/mixed; boundary="${boundary}"`,
      "",
      `--${boundary}`,
      'Content-Type: text/plain; charset="UTF-8"',
      "Content-Transfer-Encoding: base64",
      "",
      wrap(b64(body)),
      `--${boundary}`,
      `Content-Type: application/pdf; name="${filename}"`,
      "Content-Transfer-Encoding: base64",
      `Content-Disposition: attachment; filename="${filename}"`,
      "",
      wrap(pdf.toString("base64")),
      `--${boundary}--`,
      "",
    ].join("\r\n");

    const res = await gmail.users.messages.send({ userId: "me", requestBody: { raw: Buffer.from(raw).toString("base64url"), threadId } });
    messageId = res.data.id ?? messageId;
  }

  const now = nowIso();
  run("UPDATE contracts SET status = 'sent', sent_at = ?, sent_to = ?, message_id = ? WHERE id = ?", now, c.clientEmail.trim(), messageId, c.id);
  logActivity({ kind: "system", job: "contracts", summary: `You approved and sent the contract to ${c.clientName} (${c.clientEmail.trim()})${config.mock ? " [mock, not really sent]" : ""}` });
  await notify(`Contract sent to ${c.clientName}.`, { kind: "client", tab: "clients" });
  return { messageId };
}


// ---- email drafts -------------------------------------------------------------------------------------------------------

/** The message exactly as it goes out. Pure, so it can be checked without sending anything. */
export function buildDraftRaw(d: { to: string; subject: string; body: string }, thread?: { inReplyTo?: string; references?: string }): string {
  const to = cleanRecipients(d.to);
  const biz = getSettings().business;
  const from = /^[^\s@<>]+@[^\s@<>]+\.[^\s@<>]+$/.test(biz.email) ? [`From: ${encodeHeader(biz.name)} <${biz.email}>`, `Reply-To: ${biz.email}`] : [];
  const refs = thread?.inReplyTo ? [`In-Reply-To: ${thread.inReplyTo}`, `References: ${[thread.references, thread.inReplyTo].filter(Boolean).join(" ")}`] : [];
  return [
    ...from,
    `To: ${to}`,
    `Subject: ${encodeHeader(cleanHeader(d.subject, "Subject", 300))}`,
    ...refs,
    "MIME-Version: 1.0",
    'Content-Type: text/plain; charset="UTF-8"',
    "Content-Transfer-Encoding: base64",
    "",
    wrap(b64(d.body)),
    "",
  ].join("\r\n");
}

/**
 * Sends one draft, after its countdown. Checks everything again, because time has passed since you pressed Send.
 * Claims the draft first, so two timers or two taps can never send it twice.
 */
export async function sendDraft(id: number, now = new Date()): Promise<{ messageId: string }> {
  const d0 = getDraft(id);
  if (!d0) throw new SendRefused("That draft no longer exists.");
  if (d0.status !== "sending") throw new SendRefused(d0.status === "sent" ? "That one was already sent." : "That send was cancelled.");
  if (!d0.send_at || Date.parse(d0.send_at) > now.getTime() + 500) throw new SendRefused("The countdown has not finished yet.");
  const to = recipientOf(d0);
  const issues = draftProblems({ to, subject: d0.subject, body: d0.body });
  if (issues.length) throw new SendRefused("It is not ready to send.", issues);
  // The claim: only one caller gets past this line.
  if (Number(run("UPDATE drafts SET status = 'sending-now' WHERE id = ? AND status = 'sending'", id).changes) !== 1) throw new SendRefused("That send was cancelled.");
  const d = getDraft(id) as DraftRow;

  try {
    let messageId = `mock-${Date.now()}`;
    if (config.mock) {
      console.log(`[mock] Would send "${d.subject}" to ${to}. Nothing was sent.`);
    } else {
      const gmail = testGmail ?? gmailClient();
      let thread: { inReplyTo?: string; references?: string } | undefined;
      let threadId: string | undefined;
      if (d.thread_id) {
        try {
          const t = await gmail.users.threads.get({ userId: "me", id: d.thread_id, format: "metadata", metadataHeaders: ["Message-ID", "References"] });
          const msgs = t.data.messages ?? [];
          const last = msgs[msgs.length - 1];
          const hdr = (n: string) => last?.payload?.headers?.find((h) => h.name?.toLowerCase() === n.toLowerCase())?.value ?? "";
          const id2 = safeCopied(hdr("Message-ID"));
          if (id2) thread = { inReplyTo: id2, references: safeCopied(hdr("References")) ?? "" };
          threadId = d.thread_id;
        } catch { /* a new conversation is better than no reply */ }
      }
      const raw = Buffer.from(buildDraftRaw({ to, subject: d.subject, body: d.body }, thread)).toString("base64url");
      // Reuse the Gmail draft when there is one, so it leaves your Drafts folder instead of lingering after it is sent.
      if (d.gmail_draft_id && !d.gmail_draft_id.startsWith("mock")) {
        try {
          await gmail.users.drafts.update({ userId: "me", id: d.gmail_draft_id, requestBody: { id: d.gmail_draft_id, message: { raw, threadId } } });
          const res = await gmail.users.drafts.send({ userId: "me", requestBody: { id: d.gmail_draft_id } });
          messageId = res.data.id ?? messageId;
        } catch (e) {
          const code = (e as { code?: number })?.code;
          if (code !== 404) throw e;
          const res = await gmail.users.messages.send({ userId: "me", requestBody: { raw, threadId } }); // the draft was deleted in Gmail
          messageId = res.data.id ?? messageId;
        }
      } else {
        const res = await gmail.users.messages.send({ userId: "me", requestBody: { raw, threadId } });
        messageId = res.data.id ?? messageId;
      }
    }
    run("UPDATE drafts SET status = 'sent', sent_at = ?, sent_message_id = ?, send_at = NULL WHERE id = ?", now.toISOString(), messageId, id);
    run("UPDATE threads SET needs_reply = 0 WHERE id = ?", d.thread_id); // answered, so nobody is waiting on you there
    const addr = addrOf(to);
    markReplied(addr);
    if (d.kind === "reply") learn(addr, "person", "opus", "you replied to them");
    logActivity({ kind: "system", job: "drafts", summary: `You approved and sent "${d.subject.slice(0, 80)}" to ${to}${config.mock ? " [mock, not really sent]" : ""}` });
    await notify(`Sent to ${to}: ${d.subject}`, { kind: "approval", tab: "today" });
    return { messageId };
  } catch (e) {
    // It did not go. Put it back where you can see it, so nothing is lost and nothing is half-sent.
    run("UPDATE drafts SET status = 'waiting', send_at = NULL WHERE id = ?", id);
    await notify(`Could not send "${d.subject}". It is back in your drafts.`, { kind: "approval", tab: "today", urgent: true }).catch(() => undefined);
    throw e;
  }
}

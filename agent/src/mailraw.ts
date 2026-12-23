import { getSettings } from "./contracts.js";
import type { gmailClient } from "./gmail.js";
import { cleanHeader, cleanRecipients, encodeHeader, safeCopied } from "./mailsafe.js";

/** Writing an email out as text, for the Gmail draft and for the send. Nothing here talks to Gmail except to read a thread's headers. */

export const wrap64 = (s: string) => s.replace(/(.{76})/g, "$1\r\n");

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
    wrap64(Buffer.from(d.body, "utf8").toString("base64")),
    "",
  ].join("\r\n");
}

/** What a reply needs to land inside its conversation. Drafts are skipped: a reply must point at a real email, not at itself. */
export async function threadRefs(gmail: ReturnType<typeof gmailClient>, threadId: string): Promise<{ inReplyTo?: string; references?: string }> {
  const t = await gmail.users.threads.get({ userId: "me", id: threadId, format: "metadata", metadataHeaders: ["Message-ID", "References"] });
  const last = (t.data.messages ?? []).filter((m) => !m.labelIds?.includes("DRAFT")).at(-1);
  const hdr = (n: string) => last?.payload?.headers?.find((h) => h.name?.toLowerCase() === n.toLowerCase())?.value ?? "";
  const id = safeCopied(hdr("Message-ID"));
  return id ? { inReplyTo: id, references: safeCopied(hdr("References")) ?? "" } : {};
}

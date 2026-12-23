import { all, get, logActivity, nowIso, run } from "./db.js";
import { cleanHeader, cleanRecipients, HeaderError } from "./mailsafe.js";
import { addrOf, dismissedDraftFor } from "./senders.js";

/**
 * Email drafts Opus wrote for you (replies, and new emails you asked for in chat), and the steps from "draft" to "sent".
 * Nothing in this file can send. It only prepares: edit, check, and start a 10 second countdown that you can cancel.
 * The sending itself is in send.ts, which only the server can reach, and only after the countdown.
 */

export type DraftStatus = "waiting" | "sending" | "sending-now" | "sent" | "dismissed";
export interface DraftRow {
  id: number; thread_id: string; gmail_draft_id: string | null; subject: string; sender: string; category: string; body: string; view_url: string | null;
  status: DraftStatus; created_at: string; to_addr: string; kind: "reply" | "compose"; tainted: number; updated_at: string | null;
  sent_at: string | null; sent_message_id: string | null; send_at: string | null;
  gmail_message_id: string | null; gmail_thread_id: string | null; gmail_version: string | null; gmail_files: number;
}

export const SEND_DELAY_MS = 10_000;
export const MAX_SENDS_PER_DAY = 20;
export const MAX_BODY = 8000;

export class DraftError extends Error {
  constructor(message: string, public problems: string[] = []) { super(message); }
}

export const getDraft = (id: number) => get<DraftRow>("SELECT * FROM drafts WHERE id = ?", id);
export const draftVersion = (d: Pick<DraftRow, "created_at" | "updated_at">) => d.updated_at ?? d.created_at;

/** Who the reply goes to. Older drafts did not store it, so fall back to the person who wrote the email. */
export function recipientOf(d: DraftRow): string {
  if (d.to_addr) return d.to_addr;
  return d.kind === "reply" ? addrOf(d.sender) : "";
}

/** Everything that would make sending a mistake. Empty means it can go. */
export function draftProblems(d: Pick<DraftRow, "subject" | "body"> & { to: string }): string[] {
  const out: string[] = [];
  if (!d.to.trim()) out.push("Add who it is going to.");
  else { try { cleanRecipients(d.to); } catch (e) { out.push(e instanceof HeaderError ? e.message : "The address does not look right."); } }
  if (!d.subject.trim()) out.push("Add a subject.");
  if (!d.body.trim()) out.push("The message is empty.");
  if (/\[CONFIRM:/i.test(d.body) || /\[CONFIRM:/i.test(d.subject)) out.push("There is still a [CONFIRM: …] note in it. Replace it with the real detail, or take it out.");
  return out;
}

export interface Edits { to?: string; subject?: string; body?: string }

/** Saves your edits. What you see is exactly what is stored, and what is sent. */
export function editDraft(id: number, e: Edits): DraftRow {
  const d = getDraft(id);
  if (!d) throw new DraftError("That draft no longer exists.");
  if (d.status !== "waiting") throw new DraftError(d.status === "sent" ? "That one was already sent." : d.status === "dismissed" ? "That one was dismissed." : "That one is being sent. Cancel the send first to change it.");
  let to = e.to ?? recipientOf(d), subject = e.subject ?? d.subject;
  const body = e.body ?? d.body;
  try {
    to = to.trim() ? cleanRecipients(to) : "";
    subject = cleanHeader(subject, "Subject", 300);
  } catch (err) { throw new DraftError(err instanceof Error ? err.message : "That is not valid."); }
  if (body.length > MAX_BODY) throw new DraftError(`The message is too long (over ${MAX_BODY} characters).`);
  // The version must change on every save, even two within the same millisecond.
  let stamp = nowIso();
  if (stamp <= draftVersion(d)) stamp = new Date(Date.parse(draftVersion(d)) + 1).toISOString();
  run("UPDATE drafts SET to_addr = ?, subject = ?, body = ?, updated_at = ? WHERE id = ?", to, subject, body, stamp, id);
  return getDraft(id)!;
}

export const sentToday = (now = new Date()) =>
  get<{ n: number }>("SELECT COUNT(*) AS n FROM drafts WHERE status IN ('sent', 'sending', 'sending-now') AND substr(COALESCE(sent_at, send_at), 1, 10) = ?", now.toISOString().slice(0, 10))!.n;

/**
 * You pressed Send. Saves what is on your screen, checks it, and starts the countdown.
 * `version` is the draft as you saw it: if it changed in the meantime (you edited it on another device), nothing happens.
 */
export function queueSend(id: number, a: { to: string; subject: string; body: string; version: string }, now = new Date()): { sendAt: string } {
  const d = getDraft(id);
  if (!d) throw new DraftError("That draft no longer exists.");
  if (d.status === "sent") throw new DraftError("That one was already sent.");
  if (d.status !== "waiting") throw new DraftError("That one is already on its way. You can cancel it for a few seconds.");
  if (draftVersion(d) !== a.version) throw new DraftError("This draft changed since you opened it. Open it again, check it, then send.");
  const saved = editDraft(id, { to: a.to, subject: a.subject, body: a.body });
  const problems = draftProblems({ to: recipientOf(saved), subject: saved.subject, body: saved.body });
  if (problems.length) throw new DraftError("It is not ready to send yet.", problems);
  if (sentToday(now) >= MAX_SENDS_PER_DAY) throw new DraftError(`Opus stops at ${MAX_SENDS_PER_DAY} emails a day as a safety limit. Try again tomorrow.`);
  const sendAt = new Date(now.getTime() + SEND_DELAY_MS).toISOString();
  run("UPDATE drafts SET status = 'sending', send_at = ? WHERE id = ? AND status = 'waiting'", sendAt, id);
  return { sendAt };
}

/** Takes it back during the countdown. Once it has gone there is nothing to cancel. */
export function cancelSend(id: number): boolean {
  const r = run("UPDATE drafts SET status = 'waiting', send_at = NULL WHERE id = ? AND status = 'sending'", id);
  return Number(r.changes) === 1;
}

/** After a restart nothing is mid-countdown any more: put those back, so no email goes out that nobody is watching. */
export function releaseStuckSends() {
  run("UPDATE drafts SET status = 'waiting', send_at = NULL WHERE status IN ('sending', 'sending-now')");
}

/** "This did not need a reply", with the choice to tell Opus that nothing from them ever does. */
export function dismissDraft(id: number, opts: { neverFromSender?: boolean } = {}): DraftRow {
  const d = getDraft(id);
  if (!d) throw new DraftError("That draft no longer exists.");
  if (d.status !== "waiting") throw new DraftError("That one is no longer waiting.");
  run("UPDATE drafts SET status = 'dismissed' WHERE id = ?", id);
  run("UPDATE threads SET needs_reply = 0 WHERE id = ?", d.thread_id); // you decided this one needs no answer
  if (d.kind === "reply") dismissedDraftFor(addrOf(d.sender), !!opts.neverFromSender);
  logActivity({ kind: "system", job: "drafts", summary: `You dismissed the draft "${d.subject.slice(0, 80)}"${opts.neverFromSender ? " and told Opus they never need a reply" : ""}` });
  return getDraft(id)!;
}

export const waitingDrafts = () => all<DraftRow>("SELECT * FROM drafts WHERE status IN ('waiting', 'sending', 'sending-now') ORDER BY created_at DESC LIMIT 30");

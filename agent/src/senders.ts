import { all, get, logActivity, nowIso, run } from "./db.js";
import type { Mailbox, ThreadSummary } from "./gmail.js";
import { firstAddress } from "./mailsafe.js";

/**
 * What Opus knows about who writes to you, so it can tell a person waiting for an answer from a mailing list
 * without you having to say so. It learns from three things: the message itself (an unsubscribe link, a no-reply
 * address), your own history (have you ever written to them?), and what you do with its drafts.
 * You can always see and undo what it learned.
 */

export type SenderKind = "subscription" | "person" | "unknown";
export interface SenderRow { addr: string; kind: SenderKind; source: "you" | "opus"; reason: string; seen: number; quiet: number; replied: number | null; checked_at: string | null; skipped: number; updated_at: string }

const AUTOMATED = /^(no[-_.]?reply|do[-_.]?not[-_.]?reply|donotreply|noreply|notifications?|notify|alerts?|mailer|mailer-daemon|newsletter|news|updates?|marketing|promo(tions)?|info|hello|team|support|billing|receipts?|orders?|bounce|automated|system)(\+.*)?$/i;
/** A few of these ("hello", "info", "team") are also used by small businesses writing as people, so on their own they only count when you have never written to them. */
const WEAK = /^(info|hello|team|support|news|updates?)$/i;

export function addrOf(sender: string): string {
  try { return firstAddress(sender).toLowerCase(); } catch { /* fall through */ }
  const m = /[\w.+-]+@[\w-]+(\.[\w-]+)+/.exec(sender);
  return (m?.[0] ?? "").toLowerCase();
}

export const getSender = (addr: string) => get<SenderRow>("SELECT * FROM senders WHERE addr = ?", addr);

function upsert(addr: string) {
  if (!getSender(addr)) run("INSERT INTO senders (addr, updated_at) VALUES (?, ?)", addr, nowIso());
}

export function learn(addr: string, kind: SenderKind, source: "you" | "opus", reason: string) {
  if (!addr) return;
  upsert(addr);
  const was = getSender(addr)!;
  // Opus never overrules something you said yourself.
  if (was.source === "you" && source === "opus" && was.kind !== "unknown") return;
  run("UPDATE senders SET kind = ?, source = ?, reason = ?, updated_at = ? WHERE addr = ?", kind, source, reason.slice(0, 200), nowIso(), addr);
  if (was.kind !== kind) logActivity({ kind: "system", job: "senders", summary: kind === "subscription" ? `Will not draft replies to ${addr}: ${reason}` : `Treats ${addr} as a real correspondent: ${reason}` });
}

/** Forget what was learned about a sender, so Opus works it out again from scratch. */
export function forget(addr: string) {
  run("DELETE FROM senders WHERE addr = ?", addr);
  logActivity({ kind: "system", job: "senders", summary: `Forgot what it knew about ${addr}` });
}

/** You wrote to them (from Opus or anywhere else Opus noticed): they are a person, whatever they were taken for. */
export function markReplied(addr: string) {
  if (!addr) return;
  upsert(addr);
  run("UPDATE senders SET replied = 1, checked_at = ?, updated_at = ? WHERE addr = ?", nowIso(), nowIso(), addr);
  const s = getSender(addr)!;
  if (s.kind === "subscription" && s.source === "opus") learn(addr, "person", "opus", "you wrote to them");
}

export interface Profile {
  addr: string;
  /** Opus should not look for a reply here. Set only when it is sure enough to act on without a model. */
  skip: boolean;
  reason: string;
  /** What the model gets to see when it does have to decide. */
  facts: { looks_automated: boolean; unsubscribe_or_bulk_header: boolean; you_have_written_to_them: boolean | null; earlier_threads_from_them: number; earlier_needing_a_reply: number; learned: SenderKind };
}

const RECHECK_MS = 30 * 86_400_000;

/** Has the owner ever written to this address? Asked of Gmail once, then remembered for a month. */
async function haveWrittenTo(mb: Mailbox, addr: string): Promise<boolean | null> {
  const s = getSender(addr);
  if (s?.replied === 1) return true;
  if (s?.replied === 0 && s.checked_at && Date.now() - Date.parse(s.checked_at) < RECHECK_MS) return false;
  try {
    const hit = await mb.search(`in:sent to:${addr}`, 1);
    upsert(addr);
    run("UPDATE senders SET replied = ?, checked_at = ? WHERE addr = ?", hit.length > 0 ? 1 : 0, nowIso(), addr);
    return hit.length > 0;
  } catch { return null; } // a Gmail hiccup must not stop sorting: just decide without it
}

export async function profile(mb: Mailbox, t: ThreadSummary): Promise<Profile> {
  const addr = addrOf(t.sender);
  const local = addr.split("@")[0] ?? "";
  const row = addr ? getSender(addr) : undefined;
  const written = addr ? await haveWrittenTo(mb, addr) : null;
  const automatedName = AUTOMATED.test(local) && !(WEAK.test(local) && written !== false ? true : false);
  const facts: Profile["facts"] = {
    looks_automated: automatedName || !!t.bulk,
    unsubscribe_or_bulk_header: !!t.bulk,
    you_have_written_to_them: written,
    earlier_threads_from_them: row?.seen ?? 0,
    earlier_needing_a_reply: row ? row.seen - row.quiet : 0,
    learned: row?.kind ?? "unknown",
  };
  const base = { addr, facts };
  if (!addr) return { ...base, skip: false, reason: "" };
  if (row?.kind === "subscription") return { ...base, skip: true, reason: row.source === "you" ? "You told Opus this sender never needs a reply" : `Opus learned this: ${row.reason}` };
  if (row?.kind === "person") return { ...base, skip: false, reason: "" };
  // Sure enough to act on without a model: a mass mailing or a robot address from someone you have never written to.
  if ((t.bulk || automatedName) && written === false) {
    const why = t.bulk ? "a mass mailing with an unsubscribe link, and you have never written to them" : "an automatic no-reply style address, and you have never written to them";
    learn(addr, "subscription", "opus", why);
    return { ...base, skip: true, reason: `Opus worked out this is ${why}` };
  }
  return { ...base, skip: false, reason: "" };
}

/** Called once a thread has been sorted, so the picture of each sender sharpens over time. */
export function record(addr: string, needsReply: boolean) {
  if (!addr) return;
  upsert(addr);
  run("UPDATE senders SET seen = seen + 1, quiet = quiet + ?, updated_at = ? WHERE addr = ?", needsReply ? 0 : 1, nowIso(), addr);
  const s = getSender(addr)!;
  // Three or more emails, none of which wanted an answer, and you have never written back: that is a list, not a person.
  if (s.kind === "unknown" && s.seen >= 3 && s.quiet === s.seen && s.replied === 0) learn(addr, "subscription", "opus", `${s.seen} emails from them and none needed a reply`);
}

/** You dismissed a reply draft for them. Two in a row from someone you never write to means Opus was wrong to draft at all. */
export function dismissedDraftFor(addr: string, never: boolean) {
  if (!addr) return;
  upsert(addr);
  if (never) { learn(addr, "subscription", "you", "you said it never needs a reply"); return; }
  run("UPDATE senders SET skipped = skipped + 1 WHERE addr = ?", addr);
  const s = getSender(addr)!;
  if (s.kind !== "person" && s.skipped >= 2 && s.replied !== 1) learn(addr, "subscription", "opus", "you dismissed two reply drafts for them without sending");
}

export const listLearned = () => all<SenderRow>("SELECT * FROM senders WHERE kind = 'subscription' ORDER BY updated_at DESC LIMIT 100");

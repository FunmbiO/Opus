import { all, cleanForLog, kvGet, kvSet, nowIso, run } from "./db.js";
import type { Mailbox } from "./gmail.js";

/**
 * "You haven't replied to X in 3 days." Looks at threads Opus marked as waiting on you, checks the live thread to see
 * whether you have answered since (answering by phone or on the Gmail site counts), and returns the ones that are still
 * waiting. Each thread is mentioned once, in the brief or a nudge, so it never nags.
 */

export interface Waiting { id: string; subject: string; sender: string; days: number }

const DAY = 86_400_000;
export const FOLLOWUP_AFTER_DAYS = 3;

const nameOf = (s: string) => cleanForLog(s.replace(/<.*?>/g, "").replace(/["']/g, "").trim() || s, 40);

/** Threads still waiting on you after `after` days. Clears the ones you have already answered. */
export async function stillWaiting(mailbox: Mailbox, now = new Date(), after = FOLLOWUP_AFTER_DAYS): Promise<Waiting[]> {
  const rows = all<{ id: string; subject: string; sender: string; received_at: string }>(
    "SELECT id, subject, sender, received_at FROM threads WHERE needs_reply = 1 AND received_at <= ? AND received_at >= ? ORDER BY received_at LIMIT 20",
    new Date(now.getTime() - after * DAY).toISOString(), new Date(now.getTime() - 30 * DAY).toISOString());
  if (rows.length === 0) return [];
  const me = (await mailbox.ownAddress()).toLowerCase();
  const out: Waiting[] = [];
  for (const r of rows.slice(0, 10)) {
    try {
      const t = await mailbox.getThread(r.id);
      const last = t.messages[t.messages.length - 1];
      if (last && me && last.from.toLowerCase().includes(me)) { run("UPDATE threads SET needs_reply = 0 WHERE id = ?", r.id); continue; }   // you answered
    } catch { /* if the thread cannot be read, still mention it rather than lose it */ }
    out.push({ id: r.id, subject: cleanForLog(r.subject, 70), sender: nameOf(r.sender), days: Math.floor((now.getTime() - Date.parse(r.received_at)) / DAY) });
  }
  return out;
}

/** The ones not yet mentioned. Marks them mentioned. */
export function takeNew(list: Waiting[]): Waiting[] {
  const fresh = list.filter((w) => kvGet(`followed:${w.id}`) === undefined);
  for (const w of fresh) kvSet(`followed:${w.id}`, nowIso());
  return fresh;
}

export const describe = (w: Waiting) => `${w.sender}: "${w.subject}" (${w.days} days)`;

import { kvGet, kvSet, logActivity } from "./db.js";
import { getPrefs, hasOpenNotification, raise, resolveNotifications } from "./notifications.js";
import { fmt, niceDate, STATUS_LABEL, worse, type OutlookResult, type Status } from "./outlook.js";
import { getOutlook } from "./outlookdata.js";

/**
 * Tells you when your outlook changes in a way that matters, and only then.
 *
 * Runs after every bank sync and every 15 minutes. All decisions are code, not a model:
 * - Getting worse into Tightening, Tight or At risk notifies once, with the reason. Priority follows the status:
 *   Tightening is informational (saved to the bell, no buzz), Tight is important, At risk is urgent.
 * - A big recent purchase that made things worse is actionable and is said in its own words, once per purchase.
 * - The same problem is not repeated. Opus speaks again about it only if it gets materially worse (the low point
 *   moves 3 or more days earlier, or drops by $100 or 10%) and at least 24 hours have passed, or it escalates to At risk.
 * - When things improve back to Stable or Comfortable, the open alert is marked resolved and one quiet note says so.
 */

interface Seen {
  status: Status;
  low: number;
  lowDate: string;
  /** Set while a problem notification is open. */
  notified: { status: Status; low: number; lowDate: string; at: string } | null;
  impactKey: string | null;
}
const KEY = "outlook-watch";
const NOTE = "outlook";
const COOLDOWN_MS = 24 * 3_600_000;
const PROBLEM: Status[] = ["tightening", "tight", "at_risk"];

function read(): Seen | null {
  try { return JSON.parse(kvGet(KEY) ?? "null") as Seen | null; } catch { return null; }
}

export interface WatchResult { sent: "problem" | "impact" | "resolved" | null; level?: "urgent" | "notify" | "quiet"; title?: string; body?: string }

let running: Promise<WatchResult> | null = null;
/** One check at a time: a sync and the 15-minute timer landing together must not both notify. */
export function watchOutlook(now = new Date(), compute: () => OutlookResult = () => getOutlook(now)): Promise<WatchResult> {
  if (running) return running;
  running = check(now, compute).finally(() => { running = null; });
  return running;
}

async function check(now: Date, compute: () => OutlookResult): Promise<WatchResult> {
  const r = compute();
  if (!r.available) return { sent: null };
  const prev = read();
  const seen: Seen = { status: r.status, low: r.low.balance, lowDate: r.low.date, notified: prev?.notified ?? null, impactKey: prev?.impactKey ?? null };
  const types = getPrefs().money.types;
  let out: WatchResult = { sent: null };

  const send = async (sent: WatchResult["sent"], level: "urgent" | "notify" | "quiet", title: string, body: string, why: string) => {
    await raise({ kind: "money", title, body, tab: "budget", level, urgent: level === "urgent", why, key: sent === "resolved" ? `${NOTE}-ok` : NOTE });
    logActivity({ kind: "system", job: "outlook", summary: `${title}: ${why}` });
    out = { sent, level, title, body };
  };

  const isProblem = PROBLEM.includes(r.status);
  const impactKey = r.impact ? r.impact.slice(0, 60) : null;

  if (isProblem) {
    const n = seen.notified;
    const level = r.status === "at_risk" ? "urgent" : r.status === "tight" ? "notify" : "quiet";
    const escalated = !n || worse(r.status, n.status);
    const cooled = !n || now.getTime() - Date.parse(n.at) >= COOLDOWN_MS;
    const materially = !!n && (r.low.date < n.lowDate && dayGap(r.low.date, n.lowDate) >= 3 || n.low - r.low.balance >= Math.max(10_000, Math.abs(n.low) * 0.1));
    const newImpact = impactKey !== null && impactKey !== seen.impactKey;
    const title = `Outlook: ${STATUS_LABEL[r.status]}`;
    if (newImpact && (types.budget || level === "urgent")) {
      // The purchase is the news. One notification, in its own words, with what to do.
      await send("impact", level === "quiet" ? "notify" : level, title, `${r.impact} ${r.recommendation}`, prev ? `Your outlook moved from ${STATUS_LABEL[prev.status]} to ${STATUS_LABEL[r.status]} after a recent purchase.` : "A recent purchase changed your outlook.");
    } else if ((escalated || (materially && cooled)) && (types.budget || level === "urgent")) {
      const why = !n ? (prev && prev.status !== r.status ? `Your outlook moved from ${STATUS_LABEL[prev.status]} to ${STATUS_LABEL[r.status]}.` : `Your outlook is ${STATUS_LABEL[r.status]}.`)
        : escalated ? `Your outlook got worse: ${STATUS_LABEL[n.status]} to ${STATUS_LABEL[r.status]}.`
          : `Lowest point now ${fmt(r.low.balance)} on ${niceDate(r.low.date)} (was ${fmt(n.low)} on ${niceDate(n.lowDate)}).`;
      await send("problem", level, title, `${r.headline} ${r.recommendation}`, why);
    }
    if (out.sent) seen.notified = { status: r.status, low: r.low.balance, lowDate: r.low.date, at: now.toISOString() };
    if (impactKey) seen.impactKey = impactKey;
  } else {
    // Better again: close what is open and say so once, quietly.
    if (seen.notified || hasOpenNotification(NOTE)) {
      const was = seen.notified?.status ?? prev?.status ?? "tight";
      const resolved = resolveNotifications(NOTE);
      seen.notified = null;
      if (resolved > 0) await send("resolved", "quiet", `Outlook: ${STATUS_LABEL[r.status]} again`, `${r.headline}`, `Things look steadier than when Opus flagged ${STATUS_LABEL[was]}.`);
    }
    seen.impactKey = null;
  }
  kvSet(KEY, JSON.stringify(seen));
  return out;
}

const dayGap = (a: string, b: string) => Math.round((Date.parse(`${b}T00:00:00Z`) - Date.parse(`${a}T00:00:00Z`)) / 86_400_000);

/** What changed since the last brief, for the brief's "Important changes" section. Null when nothing material moved. */
export function outlookChange(r: OutlookResult, last: { status: Status; low: number; lowDate: string } | null): string | null {
  if (!r.available || !last) return null;
  if (r.status !== last.status) return `Your outlook moved from ${STATUS_LABEL[last.status]} to ${STATUS_LABEL[r.status]}.`;
  const drop = last.low - r.low.balance;
  if (Math.abs(drop) >= Math.max(10_000, Math.abs(last.low) * 0.1)) return `Your lowest projected balance ${drop > 0 ? "fell" : "rose"} to ${fmt(r.low.balance)} on ${niceDate(r.low.date)} (was ${fmt(last.low)}).`;
  return null;
}

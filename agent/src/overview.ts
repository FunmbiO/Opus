import { hasFeed } from "./calendar.js";
import { attentionText, gatherAttention, syncAttention, type Insight } from "./attention.js";
import { getPrefs } from "./notifications.js";
import { buildFinance } from "./finance.js";
import { fmt, niceDate, type OutlookResult } from "./outlook.js";
import { getOutlook } from "./outlookdata.js";
import { buildTimeline, type Moment } from "./timeline.js";

/**
 * The one reading of your life right now. Money, calendar, mail, clients and reminders are gathered once, and everything
 * that talks to you (the dashboard, the briefs, Ask, notifications) is given this same result.
 */
export interface Overview { outlook: OutlookResult; finance: ReturnType<typeof buildFinance>; timeline: Moment[]; attention: Insight[] }

/** The outlook never takes everything else down: if it fails, the rest still loads. */
function safeOutlook(now: Date): OutlookResult {
  try { return getOutlook(now); }
  catch (e) { console.warn("[outlook]", e instanceof Error ? e.message : e); return { available: false, reason: "Opus could not work out your outlook just now." }; }
}

export function buildOverview(now = new Date()): Overview {
  const outlook = safeOutlook(now), finance = buildFinance(now);
  return { outlook, finance, timeline: buildTimeline(now, outlook), attention: gatherAttention(now, outlook, finance) };
}

/** The background pass: notice what is new, what went away, and tell you about the little that is worth a buzz. */
export const watchAttention = (now = new Date()) => syncAttention(buildOverview(now).attention, now);

/** For Ask: the next days and what needs you, as plain text. */
export function overviewText(now = new Date(), days = 7): string {
  const o = buildOverview(now), last = new Date(now.getTime() + Math.min(Math.max(days, 1), 30) * 86_400_000);
  const until = new Intl.DateTimeFormat("en-CA", { timeZone: getPrefs().tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(last);
  const soon = o.timeline.filter((m) => m.date < until);
  const line = (m: Moment) => `- ${niceDate(m.date)}${m.time ? ` ${m.time}` : ""} ${m.kind}: ${m.title}${m.amount !== null ? ` ${m.amount < 0 ? `+${fmt(-m.amount)}` : fmt(m.amount)}` : ""}${m.detail ? ` (${m.detail})` : ""}${m.basis === "estimated" ? " [estimated]" : ""}`;
  return [
    "Worked out by Opus code from the user's own accounts, calendar, mail and clients. Quote it; never add items that are not here. Say when something is estimated.",
    attentionText(o.attention),
    o.outlook.available ? `Money outlook: ${o.outlook.label}. ${o.outlook.headline}` : "",
    soon.length ? `Coming up in the next ${days} days:\n${soon.slice(0, 50).map(line).join("\n")}` : `Nothing dated in the next ${days} days.`,
    hasFeed() ? "" : "No calendar is connected, so appointments are not included.",
  ].filter(Boolean).join("\n\n");
}

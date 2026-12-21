import { all } from "./db.js";
import { dayBounds, eventsBetween } from "./calendar.js";
import { localYmd } from "./clock.js";
import { getPrefs } from "./notifications.js";
import { plusDays, type OutlookResult } from "./outlook.js";

/**
 * What is coming, in one list: appointments, payments, pay, reminders, client dates and goal deadlines. It holds nothing of
 * its own. Each line is read from where that thing already lives, so the page, the briefs and Ask can never disagree.
 */

export type MomentKind = "event" | "payment" | "income" | "savings" | "reminder" | "client" | "deadline";
export interface Moment {
  id: string; date: string;
  /** "14:30" on your clock, or null for things that only have a day. */
  time: string | null; end: string | null;
  kind: MomentKind; title: string; detail: string;
  /** Whole cents. Money out is positive, money in is negative. */
  amount: number | null;
  /** "estimated" when Opus worked out the date, amount or account rather than being told. */
  basis: "confirmed" | "estimated";
  tab: "today" | "clients" | "budget" | "subs";
}

export const TIMELINE_DAYS = 30;

export function buildTimeline(now: Date, outlook: OutlookResult, days = TIMELINE_DAYS): Moment[] {
  const tz = getPrefs().tz, today = localYmd(now, tz), last = plusDays(today, days - 1);
  const clock = new Intl.DateTimeFormat("en-GB", { timeZone: tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" });
  const out: Moment[] = [];

  const [from] = dayBounds(now, tz), [, to] = dayBounds(now, tz, days - 1);
  const events = eventsBetween(from, to);
  for (const e of events) {
    const start = new Date(e.start), end = new Date(e.end);
    // A calendar's all-day event ends at the next midnight, so its last day is the one before.
    const first = localYmd(start, tz) < today ? today : localYmd(start, tz);
    out.push({
      id: `event:${e.start}:${e.title}`, date: first, time: e.allDay || localYmd(start, tz) < today ? null : clock.format(start), end: e.allDay ? null : clock.format(end),
      kind: "event", title: e.title, detail: e.location, amount: null, basis: "confirmed", tab: "today",
    });
  }

  if (outlook.available) {
    for (const f of outlook.obligations) if (f.date <= last) {
      const guess = f.basis === "predicted" || f.basis === "assumed" || f.basis === "unknown";
      out.push({
        id: `pay:${f.date}:${f.name}`, date: f.date, time: null, end: null, kind: f.kind === "savings" ? "savings" : "payment", title: f.name,
        detail: f.accountLabel ? `${f.kind === "card-payment" ? "From " : ""}${f.accountLabel}` : "", amount: f.amount, basis: guess ? "estimated" : "confirmed", tab: f.kind === "subscription" || f.kind === "bill" ? "subs" : "budget",
      });
    }
    for (const p of outlook.paydays) if (p.date <= last) out.push({ id: `income:${p.date}`, date: p.date, time: null, end: null, kind: "income", title: "Pay", detail: p.accountLabel ?? "", amount: -p.amount, basis: "estimated", tab: "budget" });
  } else {
    for (const s of all<{ id: string; name: string; amount: number; next_charge: string }>("SELECT id, name, amount, next_charge FROM subscriptions WHERE status != 'lapsed' AND amount IS NOT NULL AND next_charge BETWEEN ? AND ?", today, last))
      out.push({ id: `pay:${s.next_charge}:${s.name}`, date: s.next_charge, time: null, end: null, kind: "payment", title: s.name, detail: "", amount: Math.round(s.amount * 100), basis: "confirmed", tab: "subs" });
  }

  for (const r of all<{ id: number; text: string; due_at: string }>("SELECT id, text, due_at FROM reminders WHERE status = 'waiting' AND due_at < ? ORDER BY due_at LIMIT 60", to.toISOString())) {
    const at = new Date(r.due_at), day = localYmd(at, tz);
    out.push({ id: `reminder:${r.id}`, date: day < today ? today : day, time: clock.format(at), end: null, kind: "reminder", title: r.text, detail: "", amount: null, basis: "confirmed", tab: "today" });
  }

  // A shoot that is already on your calendar under the client's name is not listed twice.
  for (const c of all<{ id: number; name: string; event_date: string; venue: string; outcome: string | null }>("SELECT id, name, event_date, venue, outcome FROM inquiries WHERE event_date BETWEEN ? AND ? AND COALESCE(outcome, '') != 'declined'", today, last)) {
    const word = c.name.split(/\s+/)[0]?.toLowerCase() ?? "";
    if (word.length > 2 && events.some((e) => localYmd(new Date(e.start), tz) === c.event_date && e.title.toLowerCase().includes(word))) continue;
    out.push({ id: `client:${c.id}`, date: c.event_date, time: null, end: null, kind: "client", title: `${c.name || "Client"}${c.outcome === "booked" ? "" : " (not booked yet)"}`, detail: c.venue, amount: null, basis: "confirmed", tab: "clients" });
  }
  for (const c of all<{ id: number; name: string; deliver_by: string }>("SELECT id, name, deliver_by FROM inquiries WHERE outcome = 'booked' AND deliver_by BETWEEN ? AND ? AND COALESCE(phase, '') != 'done'", today, last))
    out.push({ id: `deliver:${c.id}`, date: c.deliver_by, time: null, end: null, kind: "deadline", title: `Deliver to ${c.name || "client"}`, detail: "", amount: null, basis: "confirmed", tab: "clients" });
  for (const g of all<{ id: number; name: string; due: string }>("SELECT id, name, due FROM goals WHERE due BETWEEN ? AND ?", today, last))
    out.push({ id: `goal:${g.id}`, date: g.due, time: null, end: null, kind: "deadline", title: `${g.name} goal`, detail: "The date you set for this goal", amount: null, basis: "confirmed", tab: "budget" });

  // Things with only a day come first, then by the clock.
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? "") || (b.amount ?? 0) - (a.amount ?? 0)).slice(0, 200);
}

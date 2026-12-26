import { chargesByShop, listAccounts } from "./accounts.js";
import { eventsBetween, type CalEvent } from "./calendar.js";
import { localYmd } from "./clock.js";
import { all, cleanForLog, get, kvGet, kvSet, logActivity, nowIso, run } from "./db.js";
import { recipientOf, type DraftRow } from "./drafts.js";
import { shares, type buildFinance } from "./finance.js";
import { getPrefs, hasOpenNotification, raise, resolveNotifications, type Tab } from "./notifications.js";
import { dayDiff, fmt, fmt0, niceDate, plusDays, type OutlookResult } from "./outlook.js";
import { fromAlert } from "./moneywatch.js";
import { invoiceState, invoiceTotals, listInvoices } from "./invoices.js";

/**
 * What deserves your attention, in one place. The Today page, the briefs, Ask and the notifications all read this list,
 * so they agree on what matters and none of them repeats another.
 *
 * Plain code finds everything here, from facts Opus already holds: no model is asked, so nothing is invented and nothing
 * costs money. Each item carries why it is there, what it was worked out from, and whether it is a fact or an estimate.
 * An item's id contains the facts behind it. Dismiss it and it stays gone, unless those facts change.
 */

export type Lane = "act" | "know" | "waiting";
export type Area = "money" | "calendar" | "mail" | "clients" | "work" | "system";
export interface Insight {
  id: string;
  /** act: only you can move it on. know: worth knowing. waiting: someone else has the ball. */
  lane: Lane; area: Area; title: string; detail: string;
  why: string; sources: string[];
  basis: "confirmed" | "estimated";
  /** The day it matters, if there is one. */
  when: string | null;
  score: number;
  tab: Tab;
  ref: { type: "draft" | "approval" | "client"; id: string } | { type: "link"; id: string } | null;
  /** Drafts and approvals have their own buttons, so they are decided there and not dismissed here. */
  dismissable: boolean;
}

type Draft = Omit<Insight, "score" | "ref" | "dismissable" | "basis" | "when"> & Partial<Pick<Insight, "ref" | "dismissable" | "basis" | "when">> & { weight: 1 | 2 | 3 };
interface Ctx { now: Date; today: string; tz: string; outlook: OutlookResult; finance: ReturnType<typeof buildFinance> }

const usd = (n: number) => `$${n.toFixed(2)}`;
const DAY = 86_400_000;
const person = (s: string) => cleanForLog(s.replace(/<.*?>/g, "").replace(/["']/g, "").trim() || s, 40);
const names = (xs: string[], max = 3) => { const u = [...new Set(xs)]; return u.length <= max ? u.join(u.length === 2 ? " and " : ", ") : `${u.slice(0, max - 1).join(", ")} and ${u.length - max + 1} more`; };
const inDays = (n: number) => (n <= 0 ? "today" : n === 1 ? "tomorrow" : `in ${n} days`);

/** Importance, then how soon, then whether you can do something about it. Estimates give way to facts. */
export function scoreOf(i: { weight: number; lane: Lane; basis?: "confirmed" | "estimated"; when?: string | null }, today: string): number {
  const d = i.when ? dayDiff(today, i.when) : null;
  const soon = d === null ? 5 : d <= 0 ? 30 : d === 1 ? 25 : d <= 3 ? 18 : d <= 7 ? 10 : 3;
  return i.weight * 25 + soon + (i.lane === "act" ? 15 : i.lane === "waiting" ? 5 : 0) - (i.basis === "estimated" ? 8 : 0);
}

// ---- mail and decisions ------------------------------------------------------------------------------------------------

function decisions(): Draft[] {
  const out: Draft[] = [];
  const drafts = all<DraftRow>("SELECT * FROM drafts WHERE status = 'waiting' ORDER BY created_at DESC LIMIT 20");
  for (const d of drafts.slice(0, 3)) {
    const to = d.kind === "compose" ? recipientOf(d) || "someone" : person(d.sender);
    out.push({ id: `draft:${d.id}`, lane: "act", area: d.category === "jaded" ? "clients" : "mail", weight: 2, title: `${d.kind === "compose" ? "Email" : "Reply"} to ${to} is ready`, detail: cleanForLog(d.subject, 90),
      why: "Opus wrote it and nothing goes out until you press Send.", sources: ["Your inbox"], tab: "today", ref: { type: "draft", id: String(d.id) }, dismissable: false });
  }
  if (drafts.length > 3) out.push({ id: "drafts:more", lane: "act", area: "mail", weight: 1, title: `${drafts.length - 3} more replies are ready`, detail: "", why: "Opus wrote them and is waiting for you.", sources: ["Your inbox"], tab: "today", dismissable: false });
  const approvals = all<{ id: string; title: string; preview: string | null; reason: string }>("SELECT id, title, preview, reason FROM approvals WHERE status = 'pending' ORDER BY created_at DESC LIMIT 20");
  for (const a of approvals.slice(0, 3)) out.push({ id: `approval:${a.id}`, lane: "act", area: "system", weight: 2, title: cleanForLog(a.preview ?? a.title, 140), detail: cleanForLog(a.reason, 160), why: "It changes something, so it waits for your yes or no.", sources: ["Opus's suggestions"], tab: "approvals", ref: { type: "approval", id: a.id }, dismissable: false });
  if (approvals.length > 3) out.push({ id: "approvals:more", lane: "act", area: "system", weight: 1, title: `${approvals.length - 3} more decisions are waiting`, detail: "", why: "They change something, so they wait for you.", sources: ["Opus's suggestions"], tab: "approvals", dismissable: false });
  return out;
}

function mail({ now }: Ctx): Draft[] {
  const ago = (d: number) => new Date(now.getTime() - d * DAY).toISOString();
  const rows = all<{ id: string; subject: string; sender: string; received_at: string; category: string }>(
    `SELECT id, subject, sender, received_at, category FROM threads t WHERE needs_reply = 1 AND received_at >= ?
       AND NOT EXISTS (SELECT 1 FROM drafts d WHERE d.thread_id = t.id AND d.status IN ('waiting', 'sending', 'sending-now')) ORDER BY received_at LIMIT 12`, ago(14));
  const out: Draft[] = [];
  if (rows.length) {
    const oldest = Math.floor((now.getTime() - Date.parse(rows[0]!.received_at)) / DAY);
    out.push({ id: `mail:reply:${rows.map((r) => r.id).sort().join(",")}`, lane: "act", area: "mail", weight: oldest >= 3 ? 2 : 1,
      title: rows.length === 1 ? `${person(rows[0]!.sender)} is waiting for a reply` : `${rows.length} people are waiting for a reply`,
      detail: rows.length === 1 ? cleanForLog(rows[0]!.subject, 90) : names(rows.map((r) => person(r.sender))),
      why: `${rows.length === 1 ? "The message" : "The oldest message"} came ${oldest === 0 ? "today" : oldest === 1 ? "yesterday" : `${oldest} days ago`} and Opus has not seen an answer.`, sources: ["Your inbox"], tab: "today",
      ref: rows.length === 1 ? { type: "link", id: `https://mail.google.com/mail/u/0/#all/${encodeURIComponent(rows[0]!.id)}` } : null });
  }
  // You asked something and nothing has come back.
  const asked = all<DraftRow & { sent_at: string }>(
    `SELECT * FROM drafts d WHERE status = 'sent' AND sent_at BETWEEN ? AND ? AND body LIKE '%?%'
       AND NOT EXISTS (SELECT 1 FROM threads t WHERE t.id = d.thread_id AND t.received_at > d.sent_at)
       AND NOT EXISTS (SELECT 1 FROM drafts n WHERE n.thread_id = d.thread_id AND n.sent_at > d.sent_at) ORDER BY sent_at LIMIT 10`, ago(21), ago(4));
  for (const d of asked.slice(0, 4)) {
    const days = Math.floor((now.getTime() - Date.parse(d.sent_at)) / DAY), to = d.kind === "reply" && d.sender ? person(d.sender) : recipientOf(d);
    out.push({ id: `mail:awaiting:${d.id}`, lane: "waiting", area: d.category === "jaded" ? "clients" : "mail", weight: 1, title: `No answer from ${to} yet`, detail: cleanForLog(d.subject, 90), basis: "estimated",
      why: `Your email ${days} days ago asked a question and Opus has not seen a reply.`, sources: ["Emails you sent"], tab: "today" });
  }
  return out;
}

const DAYS = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"];
const PROMISE = /\b(?:I|we)(?:['’]ll| will)\s+(?:also\s+|then\s+)?(?:send|get back|follow up|call|email|confirm|share|deliver|have|let you know|check|drop|bring)\b[^.!?\n]{0,120}/i;
/** A promise in something you sent, and the day it names. Returns null for "I'll call once you have signed": that waits on them. */
export function promiseIn(body: string, sentOn: string): { text: string; due: string | null } | null {
  const m = PROMISE.exec(body);
  if (!m || /\b(?:once|after|if|when|unless|as soon as)\b/i.test(m[0])) return null;
  const s = m[0].toLowerCase(), dow = new Date(`${sentOn}T12:00:00Z`).getUTCDay();
  let due: string | null = null;
  if (/\b(?:today|tonight|this (?:afternoon|evening))\b/.test(s)) due = sentOn;
  else if (/\btomorrow\b/.test(s)) due = plusDays(sentOn, 1);
  else {
    const k = DAYS.findIndex((d) => new RegExp(`\\b${d}\\b`).test(s));
    if (k >= 0) due = plusDays(sentOn, (k - dow + 7) % 7 || 7);
    else if (/\b(?:by|before) the end of the week\b/.test(s)) due = plusDays(sentOn, (5 - dow + 7) % 7);
    else if (/\bnext week\b/.test(s)) due = plusDays(sentOn, (5 - dow + 7) % 7 + 7);
  }
  return { text: cleanForLog(m[0].trim(), 130), due };
}

function commitments({ now, today, tz }: Ctx): Draft[] {
  const out: Draft[] = [];
  for (const d of all<DraftRow & { sent_at: string }>("SELECT * FROM drafts WHERE status = 'sent' AND sent_at >= ? ORDER BY sent_at DESC LIMIT 40", new Date(now.getTime() - 14 * DAY).toISOString())) {
    const sentOn = localYmd(new Date(d.sent_at), tz), p = promiseIn(d.body, sentOn);
    if (!p) continue;
    // Writing to them again counts as having followed up.
    if (get("SELECT 1 FROM drafts WHERE status = 'sent' AND sent_at > ? AND (thread_id = ? OR lower(to_addr) = lower(?))", d.sent_at, d.thread_id, d.to_addr || "-")) continue;
    const left = p.due ? dayDiff(today, p.due) : null;
    if (p.due ? left! > 1 || left! < -5 : dayDiff(sentOn, today) < 3 || dayDiff(sentOn, today) > 10) continue;
    const to = d.kind === "reply" && d.sender ? person(d.sender) : recipientOf(d);
    out.push({ id: `promise:${d.id}`, lane: "act", area: d.category === "jaded" ? "clients" : "mail", weight: 2, when: p.due, basis: "estimated", title: `You told ${to} you would follow up`, detail: `“${p.text}”`,
      why: `Read from the email you sent on ${niceDate(sentOn)}${p.due ? `, which names ${niceDate(p.due)}` : ""}. Dismiss it if it is done.`, sources: ["Emails you sent"], tab: "today" });
  }
  return out.slice(0, 3);
}

// ---- calendar and clients ----------------------------------------------------------------------------------------------

/** Pairs of timed events that overlap. Copies of the same event (two calendars, one meeting) are not a clash. */
export function clashes(events: CalEvent[]): [CalEvent, CalEvent][] {
  const timed = events.filter((e) => !e.allDay && Date.parse(e.end) > Date.parse(e.start)).sort((a, b) => a.start.localeCompare(b.start));
  const out: [CalEvent, CalEvent][] = [];
  for (let i = 0; i < timed.length; i++) for (let j = i + 1; j < timed.length && timed[j]!.start < timed[i]!.end; j++)
    if (timed[i]!.title.trim().toLowerCase() !== timed[j]!.title.trim().toLowerCase()) out.push([timed[i]!, timed[j]!]);
  return out;
}

interface Inq { id: number; name: string; event_date: string | null; outcome: string | null; phase: string | null; deliver_by: string | null; created_at: string; k: string | null; sent_at: string | null }

function calendarAndClients({ now, today, tz }: Ctx): Draft[] {
  const out: Draft[] = [];
  const clock = new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "numeric", minute: "2-digit" });
  const soon = eventsBetween(now, new Date(now.getTime() + 14 * DAY));
  for (const [a, b] of clashes(soon).slice(0, 3)) {
    const date = localYmd(new Date(b.start), tz);
    out.push({ id: `clash:${a.start}:${b.start}:${a.title}:${b.title}`.slice(0, 240), lane: "act", area: "calendar", weight: 2, when: date, title: `${cleanForLog(a.title, 50)} and ${cleanForLog(b.title, 50)} overlap`,
      detail: `${niceDate(date)}: ${clock.format(new Date(a.start))} to ${clock.format(new Date(a.end))}, and ${clock.format(new Date(b.start))} to ${clock.format(new Date(b.end)).replace(/\.$/, "")}.`, why: "Both are on your calendar at the same time.", sources: ["Your calendar"], tab: "today" });
  }

  const clients = all<Inq>(`SELECT i.id, i.name, i.event_date, i.outcome, i.phase, i.deliver_by, i.created_at, c.status AS k, c.sent_at FROM inquiries i LEFT JOIN contracts c ON c.inquiry_id = i.id WHERE COALESCE(i.outcome, '') != 'declined' ORDER BY i.id DESC LIMIT 300`);
  const who = (c: Inq) => cleanForLog(c.name || "A client", 40);
  const byDate = new Map<string, Inq[]>();
  for (const c of clients) if (c.event_date && c.event_date >= today && c.phase !== "done") byDate.set(c.event_date, [...(byDate.get(c.event_date) ?? []), c]);
  for (const [date, group] of byDate) {
    const held = group.filter((c) => c.outcome === "booked" || c.k === "sent");
    if (group.length >= 2 && held.length) out.push({ id: `client-clash:${date}:${group.map((c) => c.id).sort().join(",")}`, lane: "act", area: "clients", weight: 3, when: dayDiff(today, date) > 14 ? null : date,
      title: `${group.length} clients want ${niceDate(date)}`, detail: group.map((c) => `${who(c)}${c.outcome === "booked" ? " (booked)" : c.k === "sent" ? " (contract sent)" : ""}`).join(", "), why: "They gave the same event date, and one of them already has a booking or a contract.", sources: ["Your clients"], tab: "clients", ref: { type: "client", id: String(group.find((c) => !held.includes(c))?.id ?? group[0]!.id) } });
    // An open inquiry for a day your own calendar already has something on.
    const open = group.filter((c) => c.outcome !== "booked");
    if (open.length && !held.length) {
      const busy = eventsBetween(new Date(`${date}T00:00:00Z`), new Date(Date.parse(`${date}T00:00:00Z`) + 2 * DAY)).filter((e) => !e.allDay && localYmd(new Date(e.start), tz) === date);
      const other = busy.filter((e) => !open.some((c) => { const w = c.name.split(/\s+/)[0]?.toLowerCase() ?? ""; return w.length > 2 && e.title.toLowerCase().includes(w); }));
      if (other.length) out.push({ id: `client-busy:${date}:${open.map((c) => c.id).join(",")}:${other[0]!.title}`.slice(0, 240), lane: "know", area: "clients", weight: 2, when: null, title: `You already have plans on ${who(open[0]!)}'s date`,
        detail: `${niceDate(date)}: ${other.slice(0, 2).map((e) => `${cleanForLog(e.title, 50)} at ${clock.format(new Date(e.start))}`).join(", ")}.`, why: "Their event date was checked against your calendar.", sources: ["Your clients", "Your calendar"], tab: "clients", ref: { type: "client", id: String(open[0]!.id) } });
    }
  }
  for (const v of listInvoices()) if (invoiceState(v, today) === "overdue") {
    const late = dayDiff(v.dueDate, today);
    out.push({ id: `invoice:overdue:${v.id}:${v.dueDate}`, lane: "act", area: "clients", weight: late >= 14 ? 3 : 2, when: v.dueDate, title: `${cleanForLog(v.clientName, 40)} has not paid invoice ${v.number}`,
      detail: `${usd(invoiceTotals(v).due)} was due ${niceDate(v.dueDate)}, ${late} day${late === 1 ? "" : "s"} ago.`, why: "The invoice was sent, its due date has passed, and no payment is recorded. If they did pay, say so in Ask.", sources: ["Your invoices"], tab: "clients", ref: v.inquiryId ? { type: "client", id: String(v.inquiryId) } : null });
  }
  for (const c of clients) {
    const left = c.event_date ? dayDiff(today, c.event_date) : null;
    if (c.k === "draft" && c.outcome === null && left !== null && left >= 0 && left <= 45) out.push({ id: `contract:unsent:${c.id}`, lane: "act", area: "clients", weight: left <= 14 ? 3 : 2, when: c.event_date, title: `${who(c)}'s contract has not been sent`, detail: `Their event is ${inDays(left)}.`, why: "The contract is still a draft and the date is close.", sources: ["Your clients"], tab: "clients", ref: { type: "client", id: String(c.id) } });
    if (c.k === "sent" && c.outcome === null && c.sent_at && (left === null || left >= 0)) {
      const days = Math.floor((now.getTime() - Date.parse(c.sent_at)) / DAY);
      if (days >= 5 && days <= 60) out.push({ id: `contract:unsigned:${c.id}`, lane: "waiting", area: "clients", weight: 2, title: `${who(c)} has not come back on the contract`, detail: `Sent ${days} days ago${left !== null ? `; their event is ${inDays(left)}` : ""}.`, why: "The contract went out and the job is not marked booked or declined.", sources: ["Your clients"], tab: "clients", ref: { type: "client", id: String(c.id) } });
    }
    if (c.outcome === "booked" && c.deliver_by && c.phase !== "delivered" && c.phase !== "done") {
      const d = dayDiff(today, c.deliver_by);
      if (d <= 7) out.push({ id: `deliver:${c.id}:${c.deliver_by}`, lane: "act", area: "clients", weight: d < 0 ? 3 : 2, when: c.deliver_by, title: d < 0 ? `${who(c)}'s delivery is ${-d} day${d === -1 ? "" : "s"} late` : `${who(c)}'s delivery is due ${inDays(d)}`, detail: c.phase ? `Currently in ${c.phase}.` : "", why: `You set ${niceDate(c.deliver_by)} as the delivery date.`, sources: ["Your clients"], tab: "clients", ref: { type: "client", id: String(c.id) } });
    }
  }
  return out;
}

// ---- money -----------------------------------------------------------------------------------------------------------------

function money({ today, outlook: o, finance: f }: Ctx): Draft[] {
  const out: Draft[] = [];
  if (o.available) {
    if (o.status !== "comfortable" && o.status !== "stable") out.push({ id: `outlook:${o.status}:${o.low.date}`, lane: o.status === "tightening" ? "know" : "act", area: "money", weight: o.status === "at_risk" ? 3 : 2, when: o.low.date,
      title: `Money outlook: ${o.label.toLowerCase()}`, detail: o.impact ? `${o.impact} ${o.recommendation}` : `${o.headline} ${o.recommendation}`, why: o.reasons[0] ?? "Worked out from your balances and what is due.", sources: ["Bank balances", "Upcoming payments", "Your pay"], basis: o.confidence === "low" ? "estimated" : "confirmed", tab: "budget" });
    // One account runs dry although there is enough overall: a transfer you can make fixes it.
    const short = o.accounts.find((a) => a.kind === "chequing" && a.projectedLow !== null && a.projectedLow < 0);
    if (short && o.cashNow > 0 && o.status !== "at_risk") {
      const from = o.accounts.filter((a) => a.id !== short.id && a.kind === "chequing" && (a.projectedLow ?? 0) >= -short.projectedLow!)[0];
      if (from) out.push({ id: `account-short:${short.id}:${short.projectedLowDate}`, lane: "act", area: "money", weight: 3, when: short.projectedLowDate, title: `${short.label} will not cover its own payments`,
        detail: `It would reach ${fmt(short.projectedLow!)} on ${niceDate(short.projectedLowDate!)}. ${from.label} has enough to cover it.`, why: "Scheduled payments were added up for each account separately. Opus cannot move money for you.", sources: ["Bank balances", "Upcoming payments"], tab: "budget" });
    }
    // Room to get ahead: only when things are comfortable, and only for a goal that is behind.
    const goal = f.goals.find((g) => g.status === "short" || (g.status === "partial" && g.remaining > 0));
    if (goal && o.status === "comfortable" && goal.plan > 0 && o.safeToday >= 300 * goal.plan) out.push({ id: `room:${goal.id}:${today.slice(0, 7)}`, lane: "know", area: "money", weight: 1, basis: "estimated", title: `You have room to catch up on ${cleanForLog(goal.name, 50)}`,
      detail: `${usd(goal.plan)} would keep it on plan this month, and about ${fmt0(o.safeToday)} is free.`, why: "Your outlook is comfortable and this goal is behind.", sources: ["Your goals", "Money outlook"], tab: "budget" });
  }
  return out;
}

interface Sub { id: string; name: string; amount: number | null; cycle: string; next_charge: string | null; last_seen: string | null; status: string; account_id: string | null }

/** Yearly renewals, a charge after something ended, two charges in one cycle, a new card, and the same purchase twice. */
function charges({ today }: Ctx): Draft[] {
  const out: Draft[] = [];
  const subs = all<Sub>("SELECT id, name, amount, cycle, next_charge, last_seen, status, account_id FROM subscriptions");
  const shops = [...chargesByShop()], accounts = new Map(listAccounts().map((a) => [a.id, a.label]));
  const seen = new Set<string>();
  for (const s of subs) {
    if (s.status !== "lapsed" && s.cycle === "yearly" && s.amount !== null && s.next_charge) {
      const d = dayDiff(today, s.next_charge);
      if (d >= 0 && d <= 30) out.push({ id: `renewal:${s.id}:${s.next_charge}`, lane: d <= 14 ? "act" : "know", area: "money", weight: s.amount >= 50 ? 2 : 1, when: s.next_charge, title: `${s.name} renews for a year ${inDays(d)}`, detail: `${usd(s.amount)} on ${niceDate(s.next_charge)}. Cancel before then if you no longer want it.`, why: "Yearly charges are easy to forget, so Opus mentions them a month ahead.", sources: ["Your subscriptions"], tab: "subs" });
    }
    const mine = shops.filter(([shop]) => shares(s.name, shop)).flatMap(([, r]) => r).sort((a, b) => a.rank - b.rank);
    if (!mine.length) continue;
    mine.forEach((c) => seen.add(c.merchant));
    const latest = mine[0]!;
    if (s.status === "lapsed" && dayDiff(latest.date, today) <= 14 && s.last_seen && dayDiff(s.last_seen, latest.date) >= 10 && s.amount !== null && Math.abs(latest.amount - s.amount) <= Math.max(0.01, s.amount * 0.15))
      out.push({ id: `resumed:${s.id}:${latest.date}`, lane: "act", area: "money", weight: 3, when: today, title: `${s.name} charged you again`, detail: `${usd(latest.amount)} on ${niceDate(latest.date)}, though it is listed as ended.`, why: "A new charge matches a subscription you no longer have.", sources: ["Bank transactions", "Your subscriptions"], tab: "subs" });
    if (s.status === "lapsed" || s.amount === null) continue;
    // Two subscriptions from the same shop at the same price would look like a double charge, so that case is left alone.
    if (subs.some((x) => x.id !== s.id && x.amount === s.amount && shares(x.name, latest.merchant))) continue;
    const exact = mine.filter((c) => Math.abs(c.amount - s.amount!) < 0.011);
    if (exact.length >= 2 && (s.cycle === "monthly" || s.cycle === "yearly") && dayDiff(exact[0]!.date, today) <= 10 && dayDiff(exact[1]!.date, exact[0]!.date) <= 20)
      out.push({ id: `twice:${s.id}:${exact[0]!.date}`, lane: "act", area: "money", weight: 3, when: today, basis: "estimated", title: `${s.name} may have charged you twice`, detail: `${usd(s.amount)} on ${niceDate(exact[1]!.date)} and again on ${niceDate(exact[0]!.date)}.`, why: `It is listed as a ${s.cycle} charge, so the second one came early.`, sources: ["Bank transactions", "Your subscriptions"], tab: "budget" });
    if (!s.account_id && exact.length >= 3 && dayDiff(exact[0]!.date, today) <= 14 && exact[0]!.account_id !== exact[1]!.account_id && exact[1]!.account_id === exact[2]!.account_id && accounts.has(exact[0]!.account_id))
      out.push({ id: `moved:${s.id}:${exact[0]!.account_id}`, lane: "know", area: "money", weight: 1, title: `${s.name} now comes out of ${accounts.get(exact[0]!.account_id)}`, detail: accounts.has(exact[1]!.account_id) ? `It used to be ${accounts.get(exact[1]!.account_id)}.` : "", why: "The last charge came from a different account than the ones before it.", sources: ["Bank transactions"], tab: "subs" });
  }
  for (const [shop, rows] of shops) {
    if (seen.has(shop)) continue;
    const a = rows[0]!, b = rows[1];
    if (!b || a.amount < 15 || a.amount !== b.amount || a.account_id !== b.account_id || dayDiff(a.date, today) > 7 || dayDiff(b.date, a.date) > 1) continue;
    if (rows.filter((r) => r.amount === a.amount).length > 2) continue; // something you buy at this price regularly
    out.push({ id: `same:${shop}:${a.date}:${a.amount}`, lane: "act", area: "money", weight: 2, when: today, basis: "estimated", title: `Possible double charge at ${cleanForLog(shop, 50)}`, detail: `${usd(a.amount)} twice, ${a.date === b.date ? `on ${niceDate(a.date)}` : `${niceDate(b.date)} and ${niceDate(a.date)}`}.`, why: "Same shop, same amount, same account, within a day. You have not paid this price there before.", sources: ["Bank transactions"], tab: "budget" });
  }
  return out;
}

// ---- the older alerts, and work ------------------------------------------------------------------------------------------

/** Alerts other parts of Opus raise. Charges due and tight money are already covered by the timeline and the outlook. */
function alerts({ outlook }: Ctx): Draft[] {
  const out: Draft[] = [];
  for (const a of all<{ id: string; severity: string; title: string; detail: string }>("SELECT id, severity, title, detail FROM alerts WHERE dismissed = 0 AND kind = 'alert'")) {
    if (a.id.startsWith("budget-due-") && outlook.available) continue;
    const m = fromAlert(a);
    const act = a.severity === "high" || /^(bank-login-|price-|google-auth|security-)/.test(a.id);
    out.push({ id: a.id, lane: act ? "act" : "know", area: m ? "money" : /^(google|security|bank-login)/.test(a.id) ? "system" : "money", weight: a.severity === "high" ? 3 : a.severity === "medium" ? 2 : 1, title: a.title, detail: a.detail,
      why: m?.decided?.why ?? (m?.signals[0] ? `${m.signals[0][0]!.toUpperCase()}${m.signals[0].slice(1)}.` : "Opus noticed it while checking."), sources: [a.id.startsWith("price-") ? "Bank transactions" : a.id.startsWith("budget-") ? "Your budget" : a.id.startsWith("google") ? "Google connection" : a.id.startsWith("bank") ? "Bank connection" : "Opus"], tab: m?.tab ?? (a.id.startsWith("google") || a.id.startsWith("security") ? "activity" : "subs") });
  }
  const shifts = get<{ n: number }>("SELECT COUNT(*) AS n FROM shifts WHERE status = 'pending'")!.n;
  if (shifts) out.push({ id: `shifts:${shifts}`, lane: "act", area: "work", weight: 1, title: `${shifts} shift${shifts === 1 ? "" : "s"} to confirm`, detail: "Your pay estimate only counts confirmed hours.", why: "Your phone recorded the times and you have not checked them.", sources: ["Your phone"], tab: "budget" });
  return out;
}

// ---- putting it together -------------------------------------------------------------------------------------------------

/** Everything that deserves attention right now, most important first. Reads only. */
export function gatherAttention(now: Date, outlook: OutlookResult, finance: ReturnType<typeof buildFinance>): Insight[] {
  const tz = getPrefs().tz, ctx: Ctx = { now, tz, today: localYmd(now, tz), outlook, finance };
  const hidden = new Set(all<{ id: string }>("SELECT id FROM alerts WHERE kind = 'insight' AND dismissed = 1").map((r) => r.id));
  const out: Insight[] = [];
  for (const [name, part] of Object.entries({ decisions, mail, commitments, calendarAndClients, money, charges, alerts })) {
    // One part failing must not hide the others.
    try {
      for (const { weight, ...d } of part(ctx)) if (!hidden.has(d.id))
        out.push({ ref: null, dismissable: true, basis: "confirmed", when: null, ...d, score: scoreOf({ weight, lane: d.lane, basis: d.basis, when: d.when }, ctx.today) });
    } catch (e) { console.warn(`[attention] ${name} skipped:`, e instanceof Error ? e.message : e); }
  }
  return out.sort((a, b) => b.score - a.score || a.id.localeCompare(b.id));
}

const KEEP_RESOLVED_DAYS = 14;
export interface Past { id: string; title: string; lane: Lane; at: string }
const past = (sql: string): Past[] => all<{ id: string; title: string; data: string | null; at: string }>(sql).map((r) => {
  let lane: Lane = "know";
  try { lane = (JSON.parse(r.data ?? "{}") as { lane?: Lane }).lane ?? "know"; } catch { /* older row */ }
  return { id: r.id, title: r.title, lane, at: r.at };
});
export const resolvedInsights = () => past("SELECT id, title, data, resolved_at AS at FROM alerts WHERE kind = 'insight' AND resolved_at IS NOT NULL AND dismissed = 0 ORDER BY resolved_at DESC LIMIT 12");
export const dismissedInsights = () => past("SELECT id, title, data, COALESCE(resolved_at, first_seen) AS at FROM alerts WHERE kind = 'insight' AND dismissed = 1 ORDER BY at DESC LIMIT 12");

const isAlert = (id: string) => !!get("SELECT 1 FROM alerts WHERE id = ? AND kind = 'alert'", id);
const upsert = (i: Pick<Insight, "id" | "lane" | "title" | "detail">, dismissed: 0 | 1) => run(
  `INSERT INTO alerts (id, severity, title, detail, dismissed, kind, data, first_seen) VALUES (?, ?, ?, ?, ?, 'insight', ?, ?)
   ON CONFLICT(id) DO UPDATE SET title = excluded.title, detail = excluded.detail, data = excluded.data, dismissed = MAX(alerts.dismissed, excluded.dismissed), resolved_at = CASE WHEN excluded.dismissed = 1 THEN excluded.first_seen ELSE NULL END`,
  i.id, i.lane === "act" ? "medium" : "low", i.title, i.detail, dismissed, JSON.stringify({ lane: i.lane }), nowIso());

/** You said it does not matter, or it is done. It stays away until the facts behind it change. */
export function dismissInsight(i: Insight) {
  if (!i.dismissable) return;
  // "Not waiting any more" is a fact about those emails, so it is stored on them and holds everywhere.
  if (i.id.startsWith("mail:reply:")) for (const id of i.id.slice(11).split(",")) run("UPDATE threads SET needs_reply = 0 WHERE id = ?", id);
  else if (isAlert(i.id)) run("UPDATE alerts SET dismissed = 1 WHERE id = ?", i.id); else upsert(i, 1);
  resolveNotifications(`insight:${i.id}`);
  logActivity({ kind: "system", job: "attention", summary: `You dismissed: ${i.title}` });
}
export function restoreInsight(id: string) { run("UPDATE alerts SET dismissed = 0, resolved_at = NULL WHERE id = ?", id); }

/** At most this many insight buzzes a day. Urgent ones are not held back; the rest wait in the list. */
export const DAILY_BUZZES = 3;
/** Kinds nobody else tells you about. Drafts, approvals, the outlook, prices and sign-ins already have their own alerts. */
const TELL = /^(clash|client-clash|account-short|resumed|twice|same|promise|deliver|contract:unsent|invoice:overdue):?/;

/**
 * Runs in the background after each check. Remembers what was seen, marks what went away as resolved, and sends the few
 * things that are worth a buzz. The first run only learns: nobody wants ten alerts because Opus was updated.
 */
export async function syncAttention(items: Insight[], now = new Date()): Promise<{ added: number; resolved: number; told: number }> {
  const first = kvGet("attention-started") === undefined;
  if (first) kvSet("attention-started", nowIso());
  const keep = items.filter((i) => i.dismissable && !isAlert(i.id));
  const known = new Map(all<{ id: string; resolved_at: string | null; dismissed: number }>("SELECT id, resolved_at, dismissed FROM alerts WHERE kind = 'insight'").map((r) => [r.id, r]));
  const fresh = keep.filter((i) => !known.has(i.id));
  for (const i of keep) { const k = known.get(i.id); if (!k || k.resolved_at) upsert(i, 0); }
  const now_ = new Set(keep.map((i) => i.id));
  let resolved = 0;
  for (const [id, r] of known) if (!r.dismissed && !r.resolved_at && !now_.has(id)) { run("UPDATE alerts SET resolved_at = ? WHERE id = ?", nowIso(), id); resolveNotifications(`insight:${id}`); resolved += 1; }
  run("DELETE FROM alerts WHERE kind = 'insight' AND resolved_at < ? AND dismissed = 0", new Date(now.getTime() - KEEP_RESOLVED_DAYS * DAY).toISOString());
  run("DELETE FROM alerts WHERE kind = 'insight' AND dismissed = 1 AND first_seen < ?", new Date(now.getTime() - 180 * DAY).toISOString());

  const day = localYmd(now, getPrefs().tz);
  let used = 0;
  try { const b = JSON.parse(kvGet("attention-buzz") ?? "{}") as { day?: string; n?: number }; used = b.day === day ? b.n ?? 0 : 0; } catch { /* start again */ }
  let told = 0;
  for (const i of first ? [] : fresh.filter((x) => TELL.test(x.id))) {
    const key = `insight:${i.id}`;
    if (hasOpenNotification(key)) continue;
    const loud = used < DAILY_BUZZES;
    await raise({ kind: i.area === "clients" ? "client" : i.area === "money" ? "money" : "system", level: loud ? "notify" : "quiet", title: i.title, body: i.detail, why: i.why, tab: i.tab, key });
    if (loud) used += 1;
    told += 1;
  }
  if (told) kvSet("attention-buzz", JSON.stringify({ day, n: used }));
  return { added: fresh.length, resolved, told };
}

/** Plain text for Ask: what matters now, and what is coming. */
export function attentionText(items: Insight[]): string {
  if (!items.length) return "Nothing needs the user right now.";
  const lane = (l: Lane, title: string) => { const x = items.filter((i) => i.lane === l); return x.length ? `${title}\n${x.slice(0, 12).map((i) => `- ${i.title}${i.detail ? `: ${i.detail}` : ""} [${i.basis}; ${i.why}]`).join("\n")}` : ""; };
  return [lane("act", "Needs the user:"), lane("know", "Worth knowing:"), lane("waiting", "Waiting on someone else:")].filter(Boolean).join("\n");
}

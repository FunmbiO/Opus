import { gmailSide, mailboxKnown } from "./gmailsync.js";
import { createHash } from "node:crypto";
import { gzipSync } from "node:zlib";
import { config } from "./config.js";
import { listAccounts, subscriptionAccount } from "./accounts.js";
import { getOutlookSettings, getTrajectory } from "./outlookdata.js";
import { buildOverview } from "./overview.js";
import { dismissedInsights, resolvedInsights } from "./attention.js";
import { googleStatus } from "./reminders.js";
import { getAuto } from "./autoapply.js";
import { themeChoice } from "./changes.js";
import { draftProblems, draftVersion, recipientOf, waitingDrafts } from "./drafts.js";
import { listLearned } from "./senders.js";
import { routerStats } from "./router.js";
import { getBriefPrefs, recentBriefs } from "./brief.js";
import { calendarStatus } from "./calendar.js";
import { captureSet, lastCapture } from "./capture.js";
import { profile } from "./seedfile.js";
import { budgetLevel, monthSpend } from "./cost.js";
import { invoiceCover, invoiceProblems, invoiceState, invoiceTotals, listInvoices } from "./invoices.js";
import { contractTotals, getSettings, problems, rowToContract } from "./contracts.js";
import { CATEGORIES, all, dbVersion, get, type Category } from "./db.js";
import { buildWork } from "./workstate.js";
import { waitingReminders } from "./actions.js";
import { buildPay } from "./pay.js";
import { buildMoney } from "./spending.js";
import { listFiles } from "./files.js";
import { isOver, listNotes, pausedKinds } from "./notes.js";
import { listRules } from "./automations.js";
import { backupStatus } from "./backups.js";
import { securityInfo } from "./auth.js";
import { keyMode } from "./crypto.js";
import { getPrefs, listNotifications, unreadCount } from "./notifications.js";
import { localDate } from "./work.js";
import { deviceCount } from "./push.js";
import { shopRules } from "./moneyalerts.js";

/** Builds the JSON the dashboard reads. Shape matches dashboard/src/types.ts. */

interface SubRow {
  id: string; name: string; plan: string; billing: string; amount: number | null; cycle: string;
  monthly_equivalent: number | null; next_charge: string | null; last_seen: string | null;
  status: string; verdict: string; reason: string; source: string; account_id: string | null;
}

interface InqRow {
  id: number; thread_id: string | null; source: string; name: string; email: string; phone: string; service: string;
  event_date: string | null; venue: string; guests: number | null; message: string; summary: string; outcome: string | null; created_at: string;
  phase: string | null; deliver_by: string | null;
}

interface DraftRow { id: number; thread_id: string; subject: string; body: string; view_url: string | null }

function buildClients() {
  const settings = getSettings();
  // Every client's newest draft in one read, oldest first so the newest wins.
  const drafts = new Map(all<DraftRow>("SELECT id, thread_id, subject, body, view_url FROM drafts WHERE thread_id IN (SELECT thread_id FROM inquiries WHERE thread_id IS NOT NULL) ORDER BY id").map((d) => [d.thread_id, d]));
  const contracts = new Map(all<Parameters<typeof rowToContract>[0] & { inquiry_id: number }>("SELECT * FROM contracts ORDER BY id DESC").map((c) => [c.inquiry_id, c]));
  return all<InqRow>("SELECT * FROM inquiries ORDER BY created_at DESC LIMIT 100").map((i) => {
    const cRow = contracts.get(i.id);
    const contract = cRow ? rowToContract(cRow) : null;
    const draft = i.thread_id
      ? drafts.get(i.thread_id)
      : get<DraftRow>("SELECT id, thread_id, subject, body, view_url FROM drafts WHERE lower(sender) = lower(?) ORDER BY id DESC", i.email);
    const stage = i.outcome ?? (contract?.status === "sent" ? "sent" : contract ? "contract" : draft ? "replied" : "new");
    return {
      id: i.id, source: i.source, name: i.name, email: i.email, phone: i.phone, service: i.service, eventDate: i.event_date, venue: i.venue,
      guests: i.guests, message: i.message, summary: i.summary, stage, phase: i.outcome === "booked" ? i.phase ?? "planning" : null, deliverBy: i.deliver_by, createdAt: i.created_at,
      threadUrl: i.thread_id ? `https://mail.google.com/mail/u/0/#all/${i.thread_id}` : null,
      draft: draft ? { id: draft.id, subject: draft.subject, body: draft.body, viewUrl: draft.view_url } : null,
      contract: contract ? { ...contract, totals: contractTotals(contract), problems: contract.status === "sent" ? [] : problems(contract, settings) } : null,
    };
  });
}

const buildInvoices = (now: Date) => {
  const settings = getSettings(), today = localDate(now, getPrefs().tz);
  return listInvoices().map((v) => ({
    id: v.id, number: v.number, kind: v.kind, clientId: v.inquiryId, clientName: v.clientName, clientEmail: v.clientEmail, issueDate: v.issueDate, dueDate: v.dueDate, paidAt: v.paidAt, sentAt: v.sentAt, sentTo: v.sentTo, updatedAt: v.updatedAt,
    items: v.items.map((l) => l.label), totals: invoiceTotals(v), state: invoiceState(v, today), sent: v.status === "sent", cover: invoiceCover(v, settings), problems: v.status === "sent" ? [] : invoiceProblems(v, settings),
  }));
};

/** An extra that may be missing: a failure here must not take the page down. */
function optional<T>(what: string, make: () => T): T | null { try { return make(); } catch (e) { console.warn(`[${what}]`, e instanceof Error ? e.message : e); return null; } }

export function buildState() {
  const now = new Date();
  const dayAgo = new Date(now.getTime() - 86_400_000).toISOString();

  const today = Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>;
  for (const r of all<{ category: Category; n: number }>(
    "SELECT category, COUNT(*) AS n FROM threads WHERE received_at >= ? GROUP BY category",
    dayAgo,
  )) {
    if (r.category in today) today[r.category] = r.n;
  }

  const week = Array.from({ length: 7 }, (_, i) => ({ date: new Date(now.getTime() - (6 - i) * 86_400_000).toISOString().slice(0, 10), ...(Object.fromEntries(CATEGORIES.map((c) => [c, 0])) as Record<Category, number>) }));
  for (const r of all<{ d: string; category: Category; n: number }>(
    "SELECT substr(received_at, 1, 10) AS d, category, COUNT(*) AS n FROM threads WHERE received_at >= ? GROUP BY d, category", week[0]!.date,
  )) {
    const day = week.find((w) => w.date === r.d);
    if (day && r.category in day) day[r.category] = r.n;
  }

  const spend = monthSpend();
  const { outlook, finance, timeline, attention } = buildOverview(now);
  const money = buildMoney(now, finance);
  const accounts = listAccounts();

  return {
    now: now.toISOString(),
    mode: "live" as const,
    user: profile().name,
    mailbox: mailboxKnown(),
    spend: { monthUsd: spend, targetUsd: config.budget.targetUsd, alertUsd: config.budget.alertUsd, level: budgetLevel(spend) },
    today,
    week,
    drafts: waitingDrafts().map((d) => ({
      id: d.id, subject: d.subject, sender: d.sender, category: d.category as Category, preview: d.body.slice(0, 1500), viewUrl: d.view_url, createdAt: d.created_at,
      body: d.body, to: recipientOf(d), kind: d.kind, tainted: !!d.tainted, status: d.status === "waiting" ? "waiting" as const : "sending" as const,
      sendAt: d.send_at, version: draftVersion(d), problems: draftProblems({ to: recipientOf(d), subject: d.subject, body: d.body }), gmail: gmailSide(d),
    })),
    senders: listLearned().map((r) => ({ addr: r.addr, source: r.source, reason: r.reason })),
    subscriptions: all<SubRow>("SELECT * FROM subscriptions ORDER BY (next_charge IS NULL), next_charge").map((s) => {
      const pays = subscriptionAccount(s, accounts);
      return {
        id: s.id, name: s.name, plan: s.plan, billing: s.billing, amount: s.amount, cycle: s.cycle,
        monthlyEquivalent: s.monthly_equivalent, nextCharge: s.next_charge, lastSeen: s.last_seen,
        status: s.status, verdict: s.verdict, reason: s.reason, userDecided: s.source === "user",
        account: pays.label ? { id: pays.accountId, label: pays.label, kind: pays.kind, basis: pays.basis } : null,
      };
    }),
    outlook, timeline,
    attention: { items: attention, resolved: resolvedInsights(), dismissed: dismissedInsights() },
    trajectory: optional("trajectory", () => getTrajectory(now)),
    outlookSettings: getOutlookSettings(),
    approvals: all<{ id: string; kind: string; title: string; reason: string; subscription_id: string | null; created_at: string; status: string; result: string | null; preview: string | null; undo: string | null; auto: number }>(
      "SELECT * FROM approvals WHERE status = 'pending' OR decided_at >= ? ORDER BY created_at DESC LIMIT 30",
      new Date(now.getTime() - 7 * 86_400_000).toISOString(),
    ).map((a) => ({ id: a.id, kind: a.kind, title: a.title, reason: a.reason, subscriptionId: a.subscription_id, createdAt: a.created_at, status: a.status, result: a.result, preview: a.preview ?? null, auto: !!a.auto, undoable: a.status === "approved" && !!a.undo })),
    autoApply: getAuto(),
    theme: themeChoice(),
    integrations: { google: googleStatus() },
    clients: buildClients(),
    invoices: buildInvoices(now),
    finance,
    money,
    work: buildWork(now),
    models: routerStats(now),
    briefs: recentBriefs(4).map((b) => ({ id: b.id, kind: b.kind, ts: b.ts, title: b.title, text: b.text })),
    briefPrefs: getBriefPrefs(),
    calendar: calendarStatus(),
    capture: { set: captureSet(), lastAt: lastCapture() },
    reminders: waitingReminders().map((r) => ({ id: r.id, text: r.text, dueAt: r.due_at })),
    pay: buildPay(now, {
      perDay: money.pace?.perDay ?? 0, remaining: money.pace?.remaining ?? 0, used: money.pace?.used ?? 0, free: money.pace?.free ?? 0,
      hasBudget: !!money.pace, upcoming: finance.upcoming.map((u) => ({ name: u.name, amount: u.amount, date: u.date })), hasBank: money.accounts.length > 0,
    }),
    notes: listNotes().map((n) => ({ id: n.id, text: n.text, source: n.source, kind: n.kind, createdAt: n.created_at, until: n.expires_at, over: isOver(n, now) })),
    notesPaused: pausedKinds(),
    rules: listRules(now),
    backup: backupStatus(),
    security: { ...securityInfo(), encryption: keyMode() },
    files: listFiles(40).map((f) => ({ id: f.id, name: f.name, kind: f.kind, size: f.size, source: f.source, createdAt: f.created_at })),
    jaded: getSettings(),
    notifications: {
      unread: unreadCount(),
      items: listNotifications(50).map((n) => ({ id: n.id, ts: n.ts, kind: n.kind, title: n.title, body: n.body, tab: n.tab, urgent: n.urgent === 1, read: n.read_at !== null, resolved: n.resolved_at !== null, why: n.why, level: n.level, shop: n.ref ? { key: n.ref, label: n.ref_label ?? n.ref } : null })),
      rules: shopRules().map((r) => ({ key: r.merchant_key, label: r.label, level: r.level })),
      prefs: getPrefs(),
      devices: deviceCount(),
      telegram: !!(config.telegram.botToken && config.telegram.chatId),
    },
    alerts: all<{ id: string; severity: string; title: string; detail: string }>("SELECT id, severity, title, detail FROM alerts WHERE dismissed = 0 AND kind = 'alert'"),
    activity: all<{ id: number; ts: string; kind: string; job: string; summary: string }>(
      "SELECT id, ts, kind, job, summary FROM activity WHERE kind != 'model' ORDER BY id DESC LIMIT 60",
    ),
  };
}

interface Snapshot { key: string; tag: string; body: Buffer; gz: Buffer }
let snapshot: Snapshot | null = null;
/**
 * The state as the page polls for it. It is built again only when the database changed or the minute did, and `tag` only
 * changes when something in it did, so an open page that asks "anything new?" is usually answered with "no" and no body.
 */
export function stateSnapshot(now = new Date()): Snapshot {
  const key = `${dbVersion()}@${now.toISOString().slice(0, 16)}`;
  if (snapshot?.key === key) return snapshot;
  const state = buildState();
  const tag = `"${createHash("sha1").update(JSON.stringify({ ...state, now: "" })).digest("base64url")}"`;
  const body = Buffer.from(JSON.stringify(state));
  snapshot = snapshot?.tag === tag ? { ...snapshot, key } : { key, tag, body, gz: gzipSync(body, { level: 5 }) };
  return snapshot;
}

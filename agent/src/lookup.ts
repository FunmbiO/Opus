import { listAccounts } from "./accounts.js";
import { isActionKind, waitingReminders } from "./actions.js";
import { usd } from "./actionkit.js";
import { getAuto } from "./autoapply.js";
import { describeRule, type RuleRow } from "./automations.js";
import { getBriefPrefs } from "./brief.js";
import { themeChoice } from "./changes.js";
import { getSettings } from "./contracts.js";
import { all } from "./db.js";
import { recipientOf, waitingDrafts } from "./drafts.js";
import { financeSummary } from "./finance.js";
import { listFiles } from "./files.js";
import { invoiceState, invoiceTotals, listInvoices } from "./invoices.js";
import { listNotes, pausedKinds } from "./notes.js";
import { getPrefs } from "./notifications.js";
import { getOutlookSettings } from "./outlookdata.js";
import { getPayConfig } from "./pay.js";
import { JOBS, tierFor } from "./router.js";
import { getWork, localDate } from "./work.js";
import { workSummary } from "./workstate.js";

/** What is in Opus right now, for when a change needs a number, or you ask how something is set. Read only. */

export const SECTIONS = ["hours", "budget", "reminders", "settings", "clients", "invoices", "drafts", "files", "changes"] as const;
export type Section = (typeof SECTIONS)[number];
/** These hold names and subjects other people wrote, so reading them counts as reading something from outside. */
export const OUTSIDE_SECTIONS: ReadonlySet<string> = new Set(["clients", "invoices", "drafts", "files", "changes"]);

const lines = (title: string, rows: string[]) => `${title}:\n${rows.map((r) => `- ${r}`).join("\n") || "- none"}`;

const READ: Record<Section, () => string> = {
  hours: () => { const w = getWork(), p = getPayConfig(); return [workSummary(), `Settings: overtime after ${w.otAfter ?? "never"} hours a week at ${w.otMult} times, rounding ${w.roundMin} minutes, payday ${w.lagDays ?? "unknown"} days after the period ends.`, p ? `Pay schedule: every ${p.everyDays} days, counted from ${p.anchor}, ${p.amount === null ? "amount follows deposits" : usd(p.amount)}.` : "No pay schedule."].join("\n"); },
  budget: () => [
    financeSummary(),
    lines("Bills and subscriptions", all<{ id: string; name: string; amount: number | null; cycle: string; next_charge: string | null; status: string; verdict: string }>("SELECT * FROM subscriptions ORDER BY status, name").map((b) => `[#${b.id}] ${b.name}: ${b.amount === null ? "no price" : usd(b.amount)} ${b.cycle}, next ${b.next_charge ?? "unknown"}, ${b.status}, marked ${b.verdict}`)),
    lines("Accounts", listAccounts().map((a) => `${a.label} (${a.kind}), ${a.tracked ? "counted" : "not counted"}`)),
    `Outlook: ${getOutlookSettings().minBalance === null ? "no minimum balance" : `keep at least ${usd(getOutlookSettings().minBalance!)}`}.`,
  ].join("\n"),
  reminders: () => [
    lines("Reminders", waitingReminders().map((r) => `[#${r.id}] ${r.text}, ${r.due_at}`)),
    lines("Rules", all<RuleRow>("SELECT * FROM automations ORDER BY id").map((r) => `[#${r.id}] ${r.name} (${r.enabled ? "on" : "off"}): ${describeRule({ trigger: JSON.parse(r.trigger), action: JSON.parse(r.action) })}`)),
    lines("Notes Opus remembers", listNotes().map((n) => `[#${n.id}] ${n.kind}: ${n.text}${n.expires_at ? ` (until ${n.expires_at})` : ""}`)),
    pausedKinds().length ? `Not using: ${pausedKinds().join(", ")} notes.` : "All notes are in use.",
  ].join("\n"),
  settings: () => {
    const p = getPrefs(), b = getBriefPrefs(), s = getSettings();
    return [
      `Alerts: ${Object.entries(p.kinds).map(([k, v]) => `${k} ${v ? "on" : "off"}`).join(", ")}. Quiet hours ${p.quiet.on ? `${p.quiet.from} to ${p.quiet.to}` : "off"}. Money alerts: ${p.money.mode}, big over ${usd(p.money.bigOver)}. Lock screen details ${p.hideDetails ? "hidden" : "shown"}. Time zone ${p.tz}.`,
      `Briefs: ${Object.entries(b).map(([k, v]) => `${k} ${v.on ? `at ${v.time}` : "off"}`).join(", ")}.`,
      `Models: ${Object.keys(JOBS).map((j) => `${j} ${tierFor(j)}`).join(", ")}.`,
      `Look: ${themeChoice()?.theme ?? "set on each device"}.`,
      `Waits for a tap: ${Object.entries(getAuto()).filter(([, v]) => !v).map(([k]) => k).join(", ") || "nothing"}.`,
      lines("Packages", s.packages.map((x) => `${x.name}: ${usd(x.price)}${x.description ? ` (${x.description})` : ""}`)),
      `Contracts and invoices: ${s.taxLabel} ${s.taxRate}%${s.taxNumber ? `, number ${s.taxNumber}` : ""}, deposit ${s.depositPct}%, ${s.dueDays} days to pay. Clients pay by: ${s.howToPay || "not set yet"}. Business: ${Object.entries(s.business).map(([k, v]) => `${k} ${v}`).join(", ")}.`,
    ].join("\n");
  },
  clients: () => lines("Clients", all<{ id: number; name: string; email: string; outcome: string | null; phase: string | null; event_date: string | null; venue: string; service: string; deliver_by: string | null; contract: string | null }>("SELECT i.*, (SELECT status FROM contracts WHERE inquiry_id = i.id) AS contract FROM inquiries i ORDER BY id DESC LIMIT 40")
    .map((c) => `[#${c.id}] ${c.name || c.email}: ${c.outcome ?? "open"}${c.phase ? `, ${c.phase}` : ""}, event ${c.event_date ?? "unknown"}${c.venue ? ` at ${c.venue}` : ""}, package ${c.service || "none"}, contract ${c.contract ?? "none"}${c.deliver_by ? `, promised for ${c.deliver_by}` : ""}`)),
  invoices: () => { const today = localDate(new Date(), getPrefs().tz); return lines("Invoices, newest first", listInvoices().slice(0, 40).map((v) => { const t = invoiceTotals(v); return `${v.number} ${v.clientName}: ${v.items.map((l) => `${l.label} ${l.qty} x ${usd(l.rate)}`).join(", ")}. Total ${usd(t.total)}, received ${usd(t.received)}, due ${usd(t.due)} on ${v.dueDate}. ${invoiceState(v, today)}`; })); },
  drafts: () => lines("Drafts waiting", waitingDrafts().filter((d) => d.status === "waiting").map((d) => `[#${d.id}] to ${recipientOf(d) || "nobody yet"}, "${d.subject}":\n${d.body.slice(0, 1500)}`)),
  files: () => lines("Files", listFiles(60).map((f) => `[#${f.id}] ${f.name}`)),
  changes: () => lines("Changes you can take back, newest first", all<{ id: string; preview: string }>("SELECT id, preview FROM approvals WHERE status = 'approved' AND undo IS NOT NULL AND payload IS NOT NULL ORDER BY decided_at DESC, rowid DESC LIMIT 15").map((a) => `[${a.id}] ${a.preview}`)),
};
export const lookUp = (s: Section) => READ[s]();

/** The newest change that can be taken back. */
export const lastChange = () => all<{ id: string; kind: string; preview: string }>("SELECT id, kind, preview FROM approvals WHERE status = 'approved' AND undo IS NOT NULL AND payload IS NOT NULL ORDER BY decided_at DESC, rowid DESC LIMIT 30").find((a) => isActionKind(a.kind)) ?? null;

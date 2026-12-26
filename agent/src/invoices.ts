import { getContract, getSettings, longDate, money, totals, type Settings } from "./contracts.js";
import { all, get, nowIso, run } from "./db.js";

/**
 * Invoices: the record, the sums and what must be right before one goes out. The page itself is drawn in invoicepdf.ts.
 * Every figure on an invoice is worked out here from the lines. Opus the model picks lines and dates; it never does the sums.
 */

export interface Line { label: string; detail: string; qty: number; rate: number }
export type InvoiceKind = "retainer" | "balance" | "full" | "custom";
export const INVOICE_KINDS: InvoiceKind[] = ["retainer", "balance", "full", "custom"];

export interface Invoice {
  id: number; number: string; kind: InvoiceKind; inquiryId: number | null;
  clientName: string; clientEmail: string; clientAddress: string;
  event: string; eventDate: string | null; venue: string;
  items: Line[]; discount: number; taxRate: number;
  /** Set when the total was agreed first (a retainer), so the tax inside it is what is left over and the total is exact. */
  taxFixed: number | null;
  /** Already received before this invoice, like the retainer on a balance invoice. */
  credit: number; paid: number; paidAt: string | null;
  issueDate: string; dueDate: string; notes: string; coverSubject: string; coverBody: string;
  status: "draft" | "sent"; sentAt: string | null; sentTo: string | null; updatedAt: string;
}
/** What a new invoice is made from. */
export type NewInvoice = Omit<Invoice, "id" | "number" | "paid" | "paidAt" | "coverSubject" | "coverBody" | "status" | "sentAt" | "sentTo" | "updatedAt"> & { number?: string };

interface Row {
  id: number; number: string; kind: string; inquiry_id: number | null; client_name: string; client_email: string; client_address: string;
  event: string; event_date: string | null; venue: string; items: string; discount: number; tax_rate: number; tax_fixed: number | null; credit: number;
  paid: number; paid_at: string | null; issue_date: string; due_date: string; notes: string; cover_subject: string; cover_body: string;
  status: string; sent_at: string | null; sent_to: string | null; updated_at: string;
}

const r2 = (n: number) => Math.round((n + Number.EPSILON) * 100) / 100;
export const lineTotal = (l: Line) => r2(l.qty * l.rate);
export const addDays = (day: string, n: number) => new Date(Date.parse(`${day}T12:00:00Z`) + n * 86_400_000).toISOString().slice(0, 10);

function toInvoice(r: Row): Invoice {
  let items: Line[] = [];
  try { items = (JSON.parse(r.items) as Line[]).map((l) => ({ label: String(l.label ?? ""), detail: String(l.detail ?? ""), qty: Number(l.qty) || 0, rate: Number(l.rate) || 0 })); } catch { /* empty */ }
  return {
    id: r.id, number: r.number, kind: r.kind as InvoiceKind, inquiryId: r.inquiry_id, clientName: r.client_name, clientEmail: r.client_email, clientAddress: r.client_address,
    event: r.event, eventDate: r.event_date, venue: r.venue, items, discount: r.discount, taxRate: r.tax_rate, taxFixed: r.tax_fixed, credit: r.credit, paid: r.paid, paidAt: r.paid_at,
    issueDate: r.issue_date, dueDate: r.due_date, notes: r.notes, coverSubject: r.cover_subject, coverBody: r.cover_body,
    status: r.status === "sent" ? "sent" : "draft", sentAt: r.sent_at, sentTo: r.sent_to, updatedAt: r.updated_at,
  };
}
export const listInvoices = (): Invoice[] => all<Row>("SELECT * FROM invoices ORDER BY id DESC LIMIT 200").map(toInvoice);
export const getInvoice = (id: number): Invoice | undefined => { const r = get<Row>("SELECT * FROM invoices WHERE id = ?", id); return r && toInvoice(r); };

export interface InvoiceTotals { subtotal: number; discount: number; tax: number; total: number; received: number; due: number }
export function invoiceTotals(v: Pick<Invoice, "items" | "discount" | "taxRate" | "taxFixed" | "credit" | "paid">): InvoiceTotals {
  const t = totals(v.items.map((l) => ({ label: l.label, amount: lineTotal(l) })), v.discount, v.taxRate, 0);
  const tax = v.taxFixed ?? t.tax, total = r2(t.subtotal - t.discount + tax), received = r2(v.credit + v.paid);
  return { subtotal: t.subtotal, discount: t.discount, tax, total, received, due: Math.max(0, r2(total - received)) };
}
export type InvoiceState = "draft" | "sent" | "overdue" | "paid";
export function invoiceState(v: Invoice, today: string): InvoiceState {
  const t = invoiceTotals(v);
  if (t.total > 0 && t.due === 0) return "paid";
  if (v.status !== "sent") return "draft";
  return v.dueDate < today ? "overdue" : "sent";
}

// ---- numbers ---------------------------------------------------------------------------------------------------------

/** JM for Jaded Media. */
const initials = (name: string) => name.split(/[^A-Za-z0-9]+/).filter(Boolean).map((w) => w[0]!.toUpperCase()).join("").slice(0, 4) || "INV";
/** The next one in the year's run. Carries on from the highest, so giving one invoice your own number sets where it continues. */
export function nextNumber(issueDate: string, business = getSettings().business.name): string {
  const start = `${initials(business)}-${issueDate.slice(0, 4)}-`;
  const top = all<{ number: string }>("SELECT number FROM invoices").filter((r) => r.number.startsWith(start)).map((r) => Number(r.number.slice(start.length))).filter(Number.isInteger).reduce((a, b) => Math.max(a, b), 0);
  return `${start}${String(top + 1).padStart(3, "0")}`;
}

// ---- making one ----------------------------------------------------------------------------------------------------------

const pretty = (label: string) => { const [first, ...rest] = label.split(/(?<=\.)\s+/); return { label: first!.replace(/\.$/, ""), detail: rest.join(" ") }; };

/** The lines, tax and dates for a client who has a contract. Every price is the one on the contract. */
export function fromContract(contractId: number, kind: "retainer" | "balance" | "full", today: string, s = getSettings()): NewInvoice {
  const c = getContract(contractId)!;
  const t = totals(c.items, c.discount, c.taxRate, c.depositPct);
  const base = {
    kind, inquiryId: c.inquiryId, clientName: c.clientName, clientEmail: c.clientEmail, clientAddress: "", event: c.eventType, eventDate: c.eventDate, venue: c.venue,
    taxRate: c.taxRate, issueDate: today, notes: "",
  };
  if (kind === "retainer") {
    const before = r2(t.deposit / (1 + c.taxRate / 100));
    return {
      ...base, items: [{ label: `Retainer to hold ${longDate(c.eventDate) || "your date"}`, detail: `${c.depositPct}% of the ${money(t.total)} total. It comes off your final balance.`, qty: 1, rate: before }],
      discount: 0, taxFixed: c.taxRate > 0 ? r2(t.deposit - before) : null, credit: 0, dueDate: addDays(today, Math.min(7, s.dueDays)),
    };
  }
  const items = c.items.map((i) => ({ ...pretty(i.label), qty: 1, rate: i.amount }));
  // What the retainer invoice really brought in; without one, the retainer the contract asked for on signing.
  const mine = listInvoices().find((v) => v.inquiryId === c.inquiryId && v.kind === "retainer");
  const credit = kind === "full" ? 0 : mine ? invoiceTotals(mine).received : t.deposit;
  const twoWeeksBefore = c.eventDate ? addDays(c.eventDate, -14) : "";
  return { ...base, items, discount: c.discount, taxFixed: null, credit, dueDate: twoWeeksBefore > today ? twoWeeksBefore : addDays(today, s.dueDays) };
}

export function addInvoice(n: NewInvoice): Invoice {
  const now = nowIso(), number = n.number ?? nextNumber(n.issueDate);
  if (get("SELECT id FROM invoices WHERE number = ?", number)) throw new Error(`There is already an invoice ${number}.`);
  const r = run(
    `INSERT INTO invoices (number, kind, inquiry_id, client_name, client_email, client_address, event, event_date, venue, items, discount, tax_rate, tax_fixed, credit, issue_date, due_date, notes, created_at, updated_at)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
    number, n.kind, n.inquiryId, n.clientName, n.clientEmail, n.clientAddress, n.event, n.eventDate, n.venue, JSON.stringify(n.items), n.discount, n.taxRate, n.taxFixed, n.credit, n.issueDate, n.dueDate, n.notes, now, now,
  );
  return getInvoice(Number(r.lastInsertRowid))!;
}

const COLUMN = {
  number: "number", clientName: "client_name", clientEmail: "client_email", clientAddress: "client_address", event: "event", eventDate: "event_date", venue: "venue", items: "items",
  discount: "discount", taxRate: "tax_rate", credit: "credit", paid: "paid", paidAt: "paid_at", issueDate: "issue_date", dueDate: "due_date", notes: "notes", coverSubject: "cover_subject", coverBody: "cover_body",
} as const;
export type InvoiceEdit = Partial<Pick<Invoice, keyof typeof COLUMN>>;
/** These do not change what the client was sent. */
const AFTER_SENDING = new Set(["paid", "paidAt"]);

/** Saves changes. An invoice that changed after it was sent goes back to a draft, so the client is never left with an old copy unnoticed. */
export function editInvoice(id: number, set: InvoiceEdit): Invoice {
  const cur = getInvoice(id);
  if (!cur) throw new Error("That invoice is gone.");
  if (set.number !== undefined && get("SELECT id FROM invoices WHERE number = ? AND id != ?", set.number, id)) throw new Error(`There is already an invoice ${set.number}.`);
  const now = nowIso(), stamp = cur.updatedAt >= now ? new Date(Date.parse(cur.updatedAt) + 1).toISOString() : now;
  const keys = Object.keys(set) as (keyof typeof COLUMN)[];
  for (const k of keys) run(`UPDATE invoices SET ${COLUMN[k]} = ? WHERE id = ?`, k === "items" ? JSON.stringify(set.items) : (set[k] as string | number | null), id);
  if (keys.some((k) => k === "items" || k === "discount" || k === "taxRate")) run("UPDATE invoices SET tax_fixed = NULL WHERE id = ?", id);
  if (cur.status === "sent" && keys.some((k) => !AFTER_SENDING.has(k))) run("UPDATE invoices SET status = 'draft' WHERE id = ?", id);
  run("UPDATE invoices SET updated_at = ? WHERE id = ?", stamp, id);
  return getInvoice(id)!;
}
export const removeInvoice = (id: number) => Number(run("DELETE FROM invoices WHERE id = ?", id).changes) > 0;

// ---- before it goes out ------------------------------------------------------------------------------------------------------

const EMAIL = /^[^\s@<>,;]+@[^\s@<>,;]+\.[^\s@<>,;]+$/;
export function invoiceProblems(v: Invoice, s: Settings = getSettings()): string[] {
  const out: string[] = [], t = invoiceTotals(v);
  if (!v.clientName.trim()) out.push("Add the client's name.");
  if (!EMAIL.test(v.clientEmail.trim())) out.push("Add the client's email address.");
  else if (v.clientEmail.trim().toLowerCase() === s.business.email.trim().toLowerCase()) out.push("The client's email is your own address. Enter the client's email.");
  if (!v.items.length || t.total <= 0) out.push("Add at least one line with a price.");
  if (!s.howToPay.trim()) out.push("Say how clients pay you, once. It goes on every invoice.");
  if (t.tax > 0 && !s.taxNumber.trim()) out.push(`Add your ${s.taxLabel} number, since this invoice charges ${s.taxLabel}.`);
  return out;
}

/** The email that carries it. Your own words if you changed them. */
export function invoiceCover(v: Invoice, s: Settings = getSettings()): { subject: string; body: string } {
  const t = invoiceTotals(v), first = v.clientName.trim().split(/\s+/)[0] || "there", about = v.event ? ` for your ${v.event.toLowerCase()}` : "";
  return {
    subject: v.coverSubject || `Invoice ${v.number} from ${s.business.name}`,
    body: v.coverBody || `Hi ${first},\n\nHere is your invoice${about}. ${t.due > 0 ? `${money(t.due)} is due by ${longDate(v.dueDate)}, and how to pay is on the invoice.` : "It is paid in full, so this copy is for your records."}\n\nIf anything looks off, just reply and I'll fix it.\n\nThank you,\n${s.business.signer}`,
  };
}

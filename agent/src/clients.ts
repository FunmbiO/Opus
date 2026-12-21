import { get, logActivity, run } from "./db.js";

/**
 * Deleting a client removes Opus's own record of them: the inquiry, its contract draft and the waiting reply draft in the dashboard.
 * It never touches Gmail. The original email and any Gmail draft stay where they are. Only the dashboard can call this.
 */
export function deleteClient(id: number): { name: string; hadSentContract: boolean } | null {
  const inq = get<{ id: number; name: string; email: string; thread_id: string | null }>("SELECT id, name, email, thread_id FROM inquiries WHERE id = ?", id);
  if (!inq) return null;
  const contract = get<{ status: string }>("SELECT status FROM contracts WHERE inquiry_id = ?", id);
  run("DELETE FROM contracts WHERE inquiry_id = ?", id);
  if (inq.thread_id) run("UPDATE drafts SET status = 'dismissed' WHERE thread_id = ? AND status = 'waiting'", inq.thread_id);
  run("DELETE FROM inquiries WHERE id = ?", id);
  logActivity({ kind: "system", job: "clients", summary: `You deleted the client "${inq.name || inq.email || `#${id}`}"${contract ? (contract.status === "sent" ? " and their sent contract record" : " and their contract draft") : ""}. Gmail was not touched.` });
  return { name: inq.name, hadSentContract: contract?.status === "sent" };
}

/** The steps of a booked job, in order. Before that, the inquiry's own stage (new, replied, contract, sent) says where it is. */
export const PHASES = ["planning", "production", "editing", "review", "delivered", "done"] as const;

/** Moves a booked job along, or sets when you promised it. Returns a message if it cannot. */
export function setProgress(id: number, b: Record<string, unknown>): string | null {
  const c = get<{ name: string; outcome: string | null; phase: string | null }>("SELECT name, outcome, phase FROM inquiries WHERE id = ?", id);
  if (!c) return "That client is gone.";
  if (c.outcome !== "booked") return "Mark them as booked first.";
  if (b.phase !== undefined) {
    if (!(PHASES as readonly unknown[]).includes(b.phase)) return "That is not one of the steps.";
    run("UPDATE inquiries SET phase = ? WHERE id = ?", b.phase as string, id);
    if (b.phase !== (c.phase ?? "planning")) logActivity({ kind: "system", job: "clients", summary: `You moved ${c.name || "a client"} to ${b.phase as string}` });
  }
  if (b.deliverBy !== undefined) {
    const d = b.deliverBy;
    if (d !== null && d !== "" && (typeof d !== "string" || !/^\d{4}-\d{2}-\d{2}$/.test(d) || Number.isNaN(Date.parse(d)))) return "Pick a date.";
    run("UPDATE inquiries SET deliver_by = ? WHERE id = ?", d ? (d as string) : null, id);
  }
  return null;
}

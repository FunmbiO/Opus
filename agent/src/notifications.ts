import { all, cleanForLog, get, kvGet, kvSet, nowIso, run } from "./db.js";
import { config } from "./config.js";
import { deviceCount, pushAll } from "./push.js";
import { telegram } from "./telegram.js";

/**
 * The notification inbox and the rules for when Opus bothers your phone.
 *
 * Every alert is written to the inbox first, so the bell in the dashboard always has the full history even if a push
 * was muted, throttled or missed. Then, unless the kind is muted, it is quiet hours, or this is a burst, it goes to
 * every device with push on. Telegram (if you set it up) is the fallback when no device took it.
 */

export const KINDS = ["approval", "client", "money", "security", "system"] as const;
export type Kind = (typeof KINDS)[number];
export const TABS = ["today", "clients", "ask", "budget", "subs", "approvals", "activity"] as const;
export type Tab = (typeof TABS)[number];

export interface Prefs {
  kinds: Record<Kind, boolean>;
  quiet: { on: boolean; from: string; to: string };
  tz: string;
  /** Lock screens show a plain heading instead of the details (client names, shops, amounts). */
  hideDetails: boolean;
}
const DEFAULTS: Prefs = { kinds: { approval: true, client: true, money: true, security: true, system: true }, quiet: { on: false, from: "22:00", to: "07:00" }, tz: "UTC", hideDetails: false };

const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
const validTz = (z: unknown): z is string => { if (typeof z !== "string" || z.length > 64) return false; try { new Intl.DateTimeFormat("en", { timeZone: z }); return true; } catch { return false; } };

export function getPrefs(): Prefs {
  try {
    const raw = JSON.parse(kvGet("notify_prefs") ?? "{}") as Partial<Prefs>;
    return normalise(raw);
  } catch { return structuredClone(DEFAULTS); }
}

/** Takes anything and returns valid prefs. Security alerts cannot be turned off: they are how you learn someone is guessing your password. */
export function normalise(raw: unknown): Prefs {
  const r = (raw && typeof raw === "object" ? raw : {}) as Partial<Prefs>;
  const kinds = { ...DEFAULTS.kinds };
  for (const k of KINDS) if (typeof r.kinds?.[k] === "boolean") kinds[k] = r.kinds[k];
  kinds.security = true;
  const q = r.quiet;
  return {
    kinds,
    quiet: { on: q?.on === true, from: typeof q?.from === "string" && HHMM.test(q.from) ? q.from : DEFAULTS.quiet.from, to: typeof q?.to === "string" && HHMM.test(q.to) ? q.to : DEFAULTS.quiet.to },
    tz: validTz(r.tz) ? r.tz : DEFAULTS.tz,
    hideDetails: r.hideDetails === true,
  };
}
export function setPrefs(raw: unknown): Prefs { const p = normalise(raw); kvSet("notify_prefs", JSON.stringify(p)); return p; }

/** Is it quiet hours right now? Handles ranges that cross midnight (22:00 to 07:00). */
export function inQuietHours(p: Prefs, at = new Date()): boolean {
  if (!p.quiet.on) return false;
  const parts = new Intl.DateTimeFormat("en-GB", { timeZone: p.tz, hour: "2-digit", minute: "2-digit", hourCycle: "h23" }).format(at);
  const now = parts.replace(/^24/, "00");
  const { from, to } = p.quiet;
  if (from === to) return false;
  return from < to ? now >= from && now < to : now >= from || now < to;
}

// ---- the inbox -----------------------------------------------------------------------------------------
export interface Row { id: number; ts: string; kind: Kind; title: string; body: string; tab: Tab | null; urgent: number; read_at: string | null }
const KEEP = 200;

export const unreadCount = () => get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL")!.n;
export const listNotifications = (limit = 50) => all<Row>("SELECT * FROM notifications ORDER BY id DESC LIMIT ?", limit);
export function markRead(ids?: number[]) {
  if (!ids) { run("UPDATE notifications SET read_at = ? WHERE read_at IS NULL", nowIso()); return; }
  for (const id of ids.slice(0, 200)) if (Number.isInteger(id)) run("UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL", nowIso(), id);
}
export const clearNotifications = () => { run("DELETE FROM notifications"); };

// At most this many pushes in ten minutes (urgent ones are exempt). A flurry of bank charges should not buzz you ten times.
const BURST = { max: 10, windowMs: 10 * 60_000 };
let recent: number[] = [];
export const resetBurst = () => { recent = []; };

const PRIVATE_TITLE: Record<Kind, string> = { approval: "Needs your decision", client: "Client update", money: "Spending alert", security: "Security alert", system: "Opus" };

export interface Raise { kind: Kind; title: string; body: string; tab?: Tab | null; urgent?: boolean }
export interface Outcome { id: number; pushed: number; via: "push" | "telegram" | "inbox"; why?: "muted" | "quiet" | "burst" | "mock" | "no-device" }

export async function raise(n: Raise): Promise<Outcome> {
  const prefs = getPrefs();
  const kind: Kind = (KINDS as readonly string[]).includes(n.kind) ? n.kind : "system";
  const tab = n.tab && (TABS as readonly string[]).includes(n.tab) ? n.tab : null;
  const urgent = n.urgent === true;
  const title = cleanForLog(n.title, 120), body = cleanForLog(n.body, 300);
  const muted = !prefs.kinds[kind];
  // A muted kind still lands in the inbox, already read, so it never badges.
  const id = Number(run("INSERT INTO notifications (ts, kind, title, body, tab, urgent, read_at) VALUES (?, ?, ?, ?, ?, ?, ?)", nowIso(), kind, title, body, tab, urgent ? 1 : 0, muted ? nowIso() : null).lastInsertRowid);
  run("DELETE FROM notifications WHERE id <= ?", id - KEEP);
  if (muted) return { id, pushed: 0, via: "inbox", why: "muted" };
  if (config.mock) return { id, pushed: 0, via: "inbox", why: "mock" };
  if (!urgent && inQuietHours(prefs)) return { id, pushed: 0, via: "inbox", why: "quiet" };
  const now = Date.now();
  recent = recent.filter((t) => now - t < BURST.windowMs);
  if (!urgent && recent.length >= BURST.max) return { id, pushed: 0, via: "inbox", why: "burst" };

  // With hideDetails the phone (and Telegram) only see a generic heading. The inbox in the app still has the full text.
  const shown = prefs.hideDetails ? { title: PRIVATE_TITLE[kind], body: "Open Opus to see it." } : { title, body };
  let pushed = 0;
  if (deviceCount() > 0) {
    recent.push(now);
    pushed = (await pushAll({ id, ...shown, tab, urgent, unread: unreadCount() })).sent;
  }
  if (pushed > 0) return { id, pushed, via: "push" };
  if (await telegram(`${shown.title}: ${shown.body}`, urgent)) return { id, pushed: 0, via: "telegram" };
  return { id, pushed: 0, via: "inbox", why: "no-device" };
}

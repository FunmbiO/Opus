import { all, cleanForLog, get, kvGet, kvSet, nowIso, run } from "./db.js";
import { config } from "./config.js";
import { useZone } from "./clock.js";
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

export type MoneyMode = "smart" | "all" | "big";
export interface MoneyPrefs {
  /** smart: Opus decides what matters. all: every transaction. big: only charges at or above bigOver. */
  mode: MoneyMode;
  bigOver: number;
  types: { spending: boolean; income: boolean; bills: boolean; budget: boolean };
}
export interface Prefs {
  kinds: Record<Kind, boolean>;
  money: MoneyPrefs;
  quiet: { on: boolean; from: string; to: string };
  tz: string;
  /** Lock screens show a plain heading instead of the details (client names, shops, amounts). */
  hideDetails: boolean;
}
const DEFAULTS: Prefs = { kinds: { approval: true, client: true, money: true, security: true, system: true }, money: { mode: "smart", bigOver: config.plaid.alertOver > 0 ? config.plaid.alertOver : 200, types: { spending: true, income: true, bills: true, budget: true } }, quiet: { on: false, from: "22:00", to: "07:00" }, tz: "UTC", hideDetails: false };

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
  const m = (r.money ?? {}) as Partial<MoneyPrefs>;
  const bigOver = typeof m.bigOver === "number" && Number.isFinite(m.bigOver) ? Math.min(100_000, Math.max(0, Math.round(m.bigOver))) : DEFAULTS.money.bigOver;
  const types = { ...DEFAULTS.money.types };
  for (const k of Object.keys(types) as (keyof MoneyPrefs["types"])[]) if (typeof m.types?.[k] === "boolean") types[k] = m.types[k];
  return {
    kinds,
    money: { mode: m.mode === "all" || m.mode === "big" || m.mode === "smart" ? m.mode : "smart", bigOver, types },
    quiet: { on: q?.on === true, from: typeof q?.from === "string" && HHMM.test(q.from) ? q.from : DEFAULTS.quiet.from, to: typeof q?.to === "string" && HHMM.test(q.to) ? q.to : DEFAULTS.quiet.to },
    tz: validTz(r.tz) ? r.tz : DEFAULTS.tz,
    hideDetails: r.hideDetails === true,
  };
}
export function setPrefs(raw: unknown): Prefs { const p = normalise(raw); kvSet("notify_prefs", JSON.stringify(p)); useZone(p.tz); return p; }
/** Your time zone, or null while nobody has told Opus. */
export function savedZone(): string | null { try { const z = (JSON.parse(kvGet("notify_prefs") ?? "{}") as Partial<Prefs>).tz; return validTz(z) ? z : null; } catch { return null; } }
/** The dashboard sends the phone's zone each time it opens. Only the first one is kept: after that it is a setting you control. */
export function learnZone(tz: unknown) { if (savedZone() === null && validTz(tz)) setPrefs({ ...getPrefs(), tz }); }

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
export interface Row { id: number; ts: string; kind: Kind; title: string; body: string; tab: Tab | null; urgent: number; read_at: string | null; why: string | null; ref: string | null; ref_label: string | null; level: string | null; key: string | null; resolved_at: string | null }
const KEEP = 200;

export const unreadCount = () => get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE read_at IS NULL")!.n;
export const listNotifications = (limit = 50) => all<Row>("SELECT * FROM notifications ORDER BY id DESC LIMIT ?", limit);
export function markRead(ids?: number[]) {
  if (!ids) { run("UPDATE notifications SET read_at = ? WHERE read_at IS NULL", nowIso()); return; }
  for (const id of ids.slice(0, 200)) if (Number.isInteger(id)) run("UPDATE notifications SET read_at = ? WHERE id = ? AND read_at IS NULL", nowIso(), id);
}
export const clearNotifications = () => { run("DELETE FROM notifications"); };

/** The problem behind these notifications went away: mark them resolved (and read), so the bell can fold them away. */
export function resolveNotifications(key: string): number {
  return Number(run("UPDATE notifications SET resolved_at = ?, read_at = COALESCE(read_at, ?) WHERE key = ? AND resolved_at IS NULL", nowIso(), nowIso(), key).changes);
}
/** Is there an unresolved notification for this problem already? */
export const hasOpenNotification = (key: string) => !!get("SELECT 1 FROM notifications WHERE key = ? AND resolved_at IS NULL", key);

// At most this many pushes in ten minutes (urgent ones are exempt). A flurry of bank charges should not buzz you ten times.
const BURST = { max: 10, windowMs: 10 * 60_000 };
let recent: number[] = [];
export const resetBurst = () => { recent = []; };

const PRIVATE_TITLE: Record<Kind, string> = { approval: "Needs your decision", client: "Client update", money: "Spending alert", security: "Security alert", system: "Opus" };

export interface Raise {
  kind: Kind; title: string; body: string; tab?: Tab | null; urgent?: boolean;
  /** Why Opus decided this was worth (or not worth) a buzz. Shown under the alert. */
  why?: string;
  /** The shop this is about, so you can tune it from the bell. */
  ref?: { key: string; label: string };
  /** Money alerts only. "quiet" saves it to the bell already read and never pushes. */
  level?: "urgent" | "notify" | "quiet";
  /** A fingerprint for the problem this is about ("google-auth", "outlook"). Lets Opus mark it resolved later. */
  key?: string;
}
export interface Outcome { id: number; pushed: number; via: "push" | "telegram" | "inbox"; why?: "muted" | "quiet" | "burst" | "mock" | "no-device" | "silent" }

export async function raise(n: Raise): Promise<Outcome> {
  const prefs = getPrefs();
  const kind: Kind = (KINDS as readonly string[]).includes(n.kind) ? n.kind : "system";
  const tab = n.tab && (TABS as readonly string[]).includes(n.tab) ? n.tab : null;
  const level = n.level === "urgent" || n.level === "notify" || n.level === "quiet" ? n.level : null;
  const urgent = n.urgent === true || level === "urgent";
  const silent = level === "quiet";
  const why = n.why ? cleanForLog(n.why, 140) : null;
  const ref = n.ref ? cleanForLog(n.ref.key, 80) : null;
  const title = cleanForLog(n.title, 120), body = cleanForLog(n.body, 300);
  const muted = !prefs.kinds[kind];
  // A muted kind, or one Opus judged not worth a buzz, still lands in the inbox, already read, so it never badges.
  const key = n.key ? cleanForLog(n.key, 80) : null;
  const id = Number(run("INSERT INTO notifications (ts, kind, title, body, tab, urgent, read_at, why, ref, ref_label, level, key) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)", nowIso(), kind, title, body, tab, urgent ? 1 : 0, muted || silent ? nowIso() : null, why, ref, n.ref ? cleanForLog(n.ref.label, 80) : null, level, key).lastInsertRowid);
  run("DELETE FROM notifications WHERE id <= ?", id - KEEP);
  if (muted) return { id, pushed: 0, via: "inbox", why: "muted" };
  if (silent) return { id, pushed: 0, via: "inbox", why: "silent" };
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

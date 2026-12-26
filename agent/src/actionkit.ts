import { getPrefs } from "./notifications.js";
import { localDate } from "./work.js";

/** Small pieces every kind of change uses: plain errors, cleaned text, checked amounts and dates, and finding a thing by its name. */

export class ActionError extends Error {
  /** `outside` is set when the message quotes text somebody else wrote (a client, a shop, an email). */
  constructor(message: string, public outside = false) { super(message); }
}
export const bad = (m: string, outside = false): never => { throw new ActionError(m, outside); };

export const round2 = (n: number) => Math.round(n * 100) / 100;
export const usd = (n: number) => `$${n.toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
export const clean = (v: unknown, max: number) => (typeof v === "string" ? v.replace(/[\u0000-\u001f\u007f\u2028\u2029]+/g, " ").replace(/\s+/g, " ").trim().slice(0, max) : "");
export const amountOf = (v: unknown, what = "amount", zero = false) => {
  const n = typeof v === "number" ? v : typeof v === "string" && v.trim() ? Number(v.replace(/[$,\s]/g, "")) : NaN;
  if (!Number.isFinite(n) || (zero ? n < 0 : n <= 0) || n > 1_000_000) bad(`The ${what} must be a number ${zero ? "of zero or more" : "above zero"}.`);
  return round2(n);
};
export const has = (i: Record<string, unknown>, k: string) => i[k] !== undefined;

const DAY = 86_400_000;
const isYmd = (v: unknown): v is string => typeof v === "string" && /^\d{4}-\d{2}-\d{2}$/.test(v) && !Number.isNaN(Date.parse(v)) && new Date(`${v}T00:00:00Z`).toISOString().slice(0, 10) === v;
/** "2026-03-04", "today", "yesterday" or "tomorrow", as a day in your time zone. */
export function dayOf(v: unknown, what: string, now = new Date()): string {
  const word = typeof v === "string" ? v.trim().toLowerCase() : "", off = { today: 0, yesterday: -1, tomorrow: 1 }[word];
  if (off !== undefined) return new Date(Date.parse(`${localDate(now, getPrefs().tz)}T12:00:00Z`) + off * DAY).toISOString().slice(0, 10);
  if (!isYmd(v)) return bad(`Give the ${what} as YYYY-MM-DD.`);
  if (Math.abs(Date.parse(v) - now.getTime()) > 5 * 366 * DAY) bad(`The ${what} is too far away.`);
  return v;
}
/** A day, or null when you clear it. */
export const dayOrNone = (v: unknown, what: string) => (v === null || v === "" ? null : dayOf(v, what));
/** "Thu, Dec 25" */
export const niceDay = (ymd: string) => new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", weekday: "short", month: "short", day: "numeric" }).format(new Date(`${ymd}T12:00:00Z`)).replace(/\./g, "");
export const fmtWhen = (iso: string) => new Intl.DateTimeFormat("en-CA", { timeZone: getPrefs().tz, weekday: "short", month: "short", day: "numeric", hour: "numeric", minute: "2-digit" }).format(new Date(iso));

const words = (s: string) => s.toLowerCase().normalize("NFKD").replace(/[\u0300-\u036f]/g, "").split(/[^\p{L}\p{N}@.]+/u).map((w) => w.replace(/^\.+|\.+$/g, "")).filter(Boolean);
/**
 * Finds the one thing you mean, by its number or by its name as you said it. If more than one fits, it says which, so
 * Opus can ask instead of guessing. `outside` marks lists whose names were written by other people.
 */
export function pick<T>(rows: T[], want: unknown, o: { what: string; id: (r: T) => number | string; label: (r: T) => string; also?: (r: T) => string; outside?: boolean; missing?: string }): T {
  const none = () => bad(o.missing ?? `There is no ${o.what} like that.${rows.length ? ` You have: ${rows.slice(0, 12).map(o.label).join("; ")}.` : ""}`, !!o.outside && rows.length > 0);
  if (typeof want === "number" || (typeof want === "string" && rows.some((r) => String(o.id(r)) === want.trim()))) return rows.find((r) => String(o.id(r)) === String(want).trim()) ?? none();
  const ask = typeof want === "string" ? words(want.slice(0, 200)) : [];
  if (!ask.length) return bad(`Say which ${o.what}.`);
  const exact = rows.filter((r) => words(o.label(r)).join(" ") === ask.join(" "));
  const hits = exact.length ? exact : rows.filter((r) => { const w = words(`${o.label(r)} ${o.also?.(r) ?? ""}`); return ask.every((a) => w.some((x) => x === a || (a.length > 2 && x.includes(a)))); });
  if (!hits.length) return none();
  if (hits.length > 1) return bad(`More than one ${o.what} fits: ${hits.slice(0, 8).map((r) => `[#${o.id(r)}] ${o.label(r)}`).join("; ")}. Ask which one, or use its number.`, o.outside);
  return hits[0]!;
}

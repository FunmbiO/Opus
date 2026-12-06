import { kvGet, kvSet, logActivity, run } from "./db.js";
import { openString, sealString } from "./crypto.js";
import { getPrefs } from "./notifications.js";
import { checkUrl, safeGet, UnsafeUrl } from "./netsafe.js";

/**
 * Your calendar, read only. You paste the private "subscribe" address your calendar app gives you (Google, Apple and
 * Outlook all have one). Opus fetches it every half hour, keeps the next 60 days, and can answer "what is on Thursday"
 * and mention today's events in the morning brief. It can never change your calendar. The address is sealed with
 * Opus's own key because anyone holding it can read your calendar, and it is never shown back to you in full.
 */

export interface CalEvent { title: string; start: string; end: string; allDay: boolean; location: string }

const DAY = 86_400_000;
export const hasFeed = () => !!kvGet("cal_feed");
export const feedHint = (): string | null => { const v = kvGet("cal_feed"); if (!v) return null; try { return new URL(openString(v)).hostname; } catch { return null; } };

export function setFeed(raw: string) {
  const u = checkUrl(raw);                                     // throws UnsafeUrl with a plain message
  kvSet("cal_feed", sealString(u.toString()));
  run("DELETE FROM kv WHERE key IN ('cal_events', 'cal_synced', 'cal_error')");
  logActivity({ kind: "system", job: "calendar", summary: `You connected a calendar feed (${u.hostname})` });
}
export function clearFeed() {
  run("DELETE FROM kv WHERE key IN ('cal_feed', 'cal_events', 'cal_synced', 'cal_error')");
  logActivity({ kind: "system", job: "calendar", summary: "You disconnected your calendar" });
}

// ---- reading the file ----------------------------------------------------------------------------------------------------

/** Turns a wall-clock time in a zone into a real instant. */
export function zonedToUtc(y: number, mo: number, d: number, h: number, mi: number, s: number, tz: string): number {
  const guess = Date.UTC(y, mo - 1, d, h, mi, s);
  const offsetAt = (t: number) => {
    try {
      const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, hourCycle: "h23", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit", second: "2-digit" }).formatToParts(new Date(t)).map((x) => [x.type, x.value]));
      return Date.UTC(+p.year!, +p.month! - 1, +p.day!, +p.hour!, +p.minute!, +p.second!) - t;
    } catch { return 0; }
  };
  const o1 = offsetAt(guess - offsetAt(guess));
  return guess - o1;
}

interface Raw { title: string; start: number; end: number; allDay: boolean; location: string; rrule: string; ex: Set<number> }

function parseWhen(name: string, value: string, defaultTz: string): { t: number; allDay: boolean } | null {
  const tzm = /TZID=([^;:]+)/i.exec(name);
  const m = /^(\d{4})(\d{2})(\d{2})(?:T(\d{2})(\d{2})(\d{2})?(Z)?)?$/.exec(value.trim());
  if (!m) return null;
  const [y, mo, d] = [+m[1]!, +m[2]!, +m[3]!];
  if (m[4] === undefined) return { t: zonedToUtc(y, mo, d, 0, 0, 0, defaultTz), allDay: true };
  const [h, mi, s] = [+m[4], +m[5]!, +(m[6] ?? 0)];
  if (m[7]) return { t: Date.UTC(y, mo - 1, d, h, mi, s), allDay: false };
  return { t: zonedToUtc(y, mo, d, h, mi, s, tzm?.[1] ?? defaultTz), allDay: false };
}

const unesc = (s: string) => s.replace(/\\n/gi, " ").replace(/\\([,;\\])/g, "$1").replace(/[\u0000-\u001f\u007f]+/g, " ").trim();

/** Reads the events that fall between `from` and `to`, with repeating ones expanded. */
export function parseIcs(text: string, from: number, to: number, tz = getPrefs().tz): CalEvent[] {
  const lines = text.replace(/\r\n?/g, "\n").replace(/\n[ \t]/g, "").split("\n");
  const raws: Raw[] = []; let cur: Raw | null = null;
  for (const line of lines) {
    if (line === "BEGIN:VEVENT") { cur = { title: "", start: NaN, end: NaN, allDay: false, location: "", rrule: "", ex: new Set() }; continue; }
    if (line === "END:VEVENT") { if (cur && !Number.isNaN(cur.start)) { if (Number.isNaN(cur.end)) cur.end = cur.start + (cur.allDay ? DAY : 3_600_000); raws.push(cur); } cur = null; continue; }
    if (!cur) continue;
    const i = line.indexOf(":"); if (i < 0) continue;
    const name = line.slice(0, i), value = line.slice(i + 1), key = name.split(";")[0]!.toUpperCase();
    if (key === "SUMMARY") cur.title = unesc(value).slice(0, 120);
    else if (key === "LOCATION") cur.location = unesc(value).slice(0, 120);
    else if (key === "DTSTART") { const w = parseWhen(name, value, tz); if (w) { cur.start = w.t; cur.allDay = w.allDay; } }
    else if (key === "DTEND") { const w = parseWhen(name, value, tz); if (w) cur.end = w.t; }
    else if (key === "RRULE") cur.rrule = value;
    else if (key === "EXDATE") for (const v of value.split(",")) { const w = parseWhen(name, v, tz); if (w) cur.ex.add(w.t); }
  }
  const out: CalEvent[] = [];
  const push = (r: Raw, start: number) => {
    const end = start + (r.end - r.start);
    if (end < from || start > to || r.ex.has(start)) return;
    out.push({ title: r.title || "(no title)", start: new Date(start).toISOString(), end: new Date(end).toISOString(), allDay: r.allDay, location: r.location });
  };
  for (const r of raws) {
    if (!r.rrule) { push(r, r.start); continue; }
    const rule = Object.fromEntries(r.rrule.split(";").map((p) => p.split("=") as [string, string]));
    const freq = rule.FREQ, interval = Math.max(1, Math.min(52, Number(rule.INTERVAL) || 1));
    const count = rule.COUNT ? Number(rule.COUNT) : Infinity;
    const until = rule.UNTIL ? parseWhen("", rule.UNTIL.length === 8 ? rule.UNTIL : rule.UNTIL.replace(/Z?$/, "Z"), tz)?.t ?? Infinity : Infinity;
    const days = rule.BYDAY ? rule.BYDAY.split(",").map((d) => ["SU", "MO", "TU", "WE", "TH", "FR", "SA"].indexOf(d.slice(-2))).filter((n) => n >= 0) : [];
    // Step through wall-clock days in the calendar's own zone so a 9am event stays at 9am across a clock change.
    const startLocal = new Date(r.start + (r.allDay ? 0 : 0));
    let produced = 0;
    for (let n = 0; n < 4000 && produced < count; n++) {
      let t: number;
      if (freq === "DAILY") t = r.start + n * interval * DAY;
      else if (freq === "WEEKLY") {
        const weeks = Math.floor(n / Math.max(1, days.length || 1)), k = n % Math.max(1, days.length || 1);
        const base = r.start + weeks * interval * 7 * DAY;
        if (days.length) { const dow = new Date(r.start).getUTCDay(); t = base + (((days.slice().sort((a, b) => a - b)[k]! - dow) + 7) % 7) * DAY; if (t < r.start) continue; }
        else t = base;
      } else if (freq === "MONTHLY") { const d = new Date(r.start); t = Date.UTC(d.getUTCFullYear(), d.getUTCMonth() + n * interval, d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()); }
      else if (freq === "YEARLY") { const d = new Date(r.start); t = Date.UTC(d.getUTCFullYear() + n * interval, d.getUTCMonth(), d.getUTCDate(), d.getUTCHours(), d.getUTCMinutes(), d.getUTCSeconds()); }
      else { push(r, r.start); break; }
      void startLocal;
      if (t > until) break;
      produced += 1;
      if (t > to) { if (freq !== "WEEKLY" || !days.length) break; if (t > to + 7 * DAY) break; continue; }
      push(r, t);
    }
  }
  return out.sort((a, b) => a.start.localeCompare(b.start)).slice(0, 400);
}

// ---- keeping it fresh ---------------------------------------------------------------------------------------------------

export async function refreshCalendar(now = new Date(), fetcher: typeof safeGet = safeGet): Promise<{ ok: boolean; count: number; error?: string }> {
  const sealed = kvGet("cal_feed"); if (!sealed) return { ok: false, count: 0, error: "No calendar connected." };
  try {
    const url = openString(sealed);
    const res = await fetcher(url);
    if (res.status !== 200) throw new Error(`The calendar answered with status ${res.status}.`);
    if (!/BEGIN:VCALENDAR/i.test(res.text)) throw new Error("That address did not return a calendar.");
    const events = parseIcs(res.text, now.getTime() - DAY, now.getTime() + 60 * DAY);
    kvSet("cal_events", JSON.stringify(events));
    kvSet("cal_synced", now.toISOString());
    run("DELETE FROM kv WHERE key = 'cal_error'");
    return { ok: true, count: events.length };
  } catch (err) {
    const message = err instanceof UnsafeUrl || err instanceof Error ? err.message : "Could not read the calendar.";
    kvSet("cal_error", message.slice(0, 160));
    return { ok: false, count: 0, error: message };
  }
}

/** Called every few minutes; fetches at most once every 30. */
export async function syncIfStale(now = new Date()) {
  if (!hasFeed()) return;
  const last = Date.parse(kvGet("cal_synced") ?? "");
  if (!Number.isNaN(last) && now.getTime() - last < 30 * 60_000) return;
  const r = await refreshCalendar(now);
  if (!r.ok) console.warn("[calendar]", r.error);
}

export const calendarStatus = () => ({ connected: hasFeed(), host: feedHint(), synced: kvGet("cal_synced") ?? null, error: kvGet("cal_error") ?? null });

export function storedEvents(): CalEvent[] { try { return JSON.parse(kvGet("cal_events") ?? "[]") as CalEvent[]; } catch { return []; } }

/** Events overlapping [from, to). */
export function eventsBetween(from: Date, to: Date): CalEvent[] {
  return storedEvents().filter((e) => Date.parse(e.end) > from.getTime() && Date.parse(e.start) < to.getTime());
}

/** The start and end of the local day that contains `now`, as instants. */
export function dayBounds(now: Date, tz = getPrefs().tz, offsetDays = 0): [Date, Date] {
  const p = Object.fromEntries(new Intl.DateTimeFormat("en-US", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).formatToParts(now).map((x) => [x.type, x.value]));
  const y = +p.year!, m = +p.month!, d = +p.day! + offsetDays;
  return [new Date(zonedToUtc(y, m, d, 0, 0, 0, tz)), new Date(zonedToUtc(y, m, d + 1, 0, 0, 0, tz))];
}

export function fmtEvent(e: CalEvent, tz = getPrefs().tz): string {
  const day = new Intl.DateTimeFormat("en-CA", { timeZone: tz, weekday: "short", month: "short", day: "numeric" }).format(new Date(e.start));
  const time = e.allDay ? "all day" : new Intl.DateTimeFormat("en-CA", { timeZone: tz, hour: "numeric", minute: "2-digit" }).format(new Date(e.start));
  return `${day} ${time}: ${e.title}${e.location ? ` (${e.location})` : ""}`;
}

/** Plain text for the model: what is on in the next `days` days. */
export function agendaText(now = new Date(), days = 7): string {
  if (!hasFeed()) return "No calendar is connected.";
  const list = eventsBetween(now, new Date(now.getTime() + Math.min(Math.max(days, 1), 60) * DAY));
  return list.length ? list.slice(0, 40).map((e) => fmtEvent(e)).join("\n") : `Nothing on the calendar for the next ${days} day(s).`;
}

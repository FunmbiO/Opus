import { auth as googleAuth, calendar } from "@googleapis/calendar";
import { googleOk } from "./reminders.js";
import { config } from "./config.js";

/**
 * Puts events straight into your Google Calendar. It can create an event, and take back one it created itself.
 * It never edits or deletes anything you made: the delete path checks that the event carries Opus's own marker first.
 * Needs the calendar.events permission, which the sign-in (`npm run auth`) asks for.
 */

export class CalendarUnavailable extends Error {
  constructor(message: string, public reason: "not-set-up" | "needs-reauth") { super(message); }
}

export interface NewEvent { title: string; start: string; end: string; location: string; notes: string; tz: string }

/** The few calls this file needs, so tests can stand in for Google. */
export interface CalendarApi {
  insert(ev: NewEvent): Promise<{ id: string; link: string }>;
  /** Returns false when the event is gone or is not one Opus made. */
  removeOurs(id: string): Promise<boolean>;
}

let override: CalendarApi | null = null;
export const useCalendarApi = (api: CalendarApi | null) => { override = api; };

const MARK = { opus: "1" };

function realApi(): CalendarApi {
  const { clientId, clientSecret, refreshToken } = config.google;
  if (config.mock || !clientId || !clientSecret || !refreshToken) throw new CalendarUnavailable("Google is not connected.", "not-set-up");
  const auth = new googleAuth.OAuth2(clientId, clientSecret);
  auth.setCredentials({ refresh_token: refreshToken });
  auth.on("tokens", () => googleOk()); // Google handed out a fresh access token: the sign-in is healthy
  const cal = calendar({ version: "v3", auth });
  const wrap = (e: unknown): never => {
    const code = (e as { code?: number; status?: number })?.code ?? (e as { status?: number })?.status;
    const msg = e instanceof Error ? e.message : String(e);
    if (code === 403 || code === 401 || /insufficient|scope|invalid_grant/i.test(msg)) throw new CalendarUnavailable("Google has not allowed Opus to use your calendar yet.", "needs-reauth");
    throw e;
  };
  return {
    async insert(ev) {
      try {
        const r = await cal.events.insert({
          calendarId: "primary",
          requestBody: {
            summary: ev.title, location: ev.location || undefined, description: ev.notes || undefined,
            start: { dateTime: ev.start, timeZone: ev.tz }, end: { dateTime: ev.end, timeZone: ev.tz },
            extendedProperties: { private: MARK },
          },
        });
        return { id: r.data.id ?? "", link: r.data.htmlLink ?? "" };
      } catch (e) { return wrap(e); }
    },
    async removeOurs(id) {
      try {
        const got = await cal.events.get({ calendarId: "primary", eventId: id });
        if (got.data.extendedProperties?.private?.opus !== "1" || got.data.status === "cancelled") return false;
        await cal.events.delete({ calendarId: "primary", eventId: id });
        return true;
      } catch (e) {
        const code = (e as { code?: number })?.code;
        if (code === 404 || code === 410) return false;
        return wrap(e);
      }
    },
  };
}

export const calendarApi = (): CalendarApi => override ?? realApi();

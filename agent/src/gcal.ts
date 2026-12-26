import { auth as googleAuth, calendar } from "@googleapis/calendar";
import { googleOk } from "./reminders.js";
import { config } from "./config.js";

/**
 * Puts events straight into your Google Calendar. It can create an event, and change or take back one it created itself.
 * It never edits or deletes anything you made: both paths check that the event carries Opus's own marker first.
 * Needs the calendar.events permission, which the sign-in (`npm run auth`) asks for.
 */

export class CalendarUnavailable extends Error {
  constructor(message: string, public reason: "not-set-up" | "needs-reauth") { super(message); }
}

export interface NewEvent { title: string; start: string; end: string; location: string; notes: string; tz: string }

/** The few calls this file needs, so tests can stand in for Google. */
export interface CalendarApi {
  insert(ev: NewEvent): Promise<{ id: string; link: string }>;
  /** Changes an event Opus made. False when it is gone or is not one of Opus's. */
  changeOurs(id: string, ev: NewEvent): Promise<boolean>;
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
  const body = (ev: NewEvent) => ({
    summary: ev.title, location: ev.location, description: ev.notes,
    start: { dateTime: ev.start, timeZone: ev.tz }, end: { dateTime: ev.end, timeZone: ev.tz },
    extendedProperties: { private: MARK },
  });
  /** Runs only on an event that carries Opus's marker and is still there. */
  const ifOurs = async (id: string, then: () => Promise<unknown>): Promise<boolean> => {
    try {
      const got = await cal.events.get({ calendarId: "primary", eventId: id });
      if (got.data.extendedProperties?.private?.opus !== "1" || got.data.status === "cancelled") return false;
      await then();
      return true;
    } catch (e) {
      const code = (e as { code?: number })?.code;
      if (code === 404 || code === 410) return false;
      return wrap(e);
    }
  };
  return {
    async insert(ev) {
      try {
        const r = await cal.events.insert({ calendarId: "primary", requestBody: body(ev) });
        return { id: r.data.id ?? "", link: r.data.htmlLink ?? "" };
      } catch (e) { return wrap(e); }
    },
    changeOurs: (id, ev) => ifOurs(id, () => cal.events.patch({ calendarId: "primary", eventId: id, requestBody: body(ev) })),
    removeOurs: (id) => ifOurs(id, () => cal.events.delete({ calendarId: "primary", eventId: id })),
  };
}

export const calendarApi = (): CalendarApi => override ?? realApi();

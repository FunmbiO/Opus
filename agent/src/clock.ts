/**
 * One answer to "what day is it?". The server's own clock is usually set to UTC (Docker's default), so without this the
 * budget page could roll over to tomorrow at 5 pm in Edmonton while the outlook still said today.
 *
 * Once your time zone is known (your phone sends it), the whole process uses it: every plain Date call, every log line and
 * every page agrees. Code that is handed a time zone on purpose keeps using that one.
 */
export function useZone(tz: string | null | undefined) {
  if (!tz || process.env.TZ === tz) return;
  try { new Intl.DateTimeFormat("en", { timeZone: tz }); } catch { return; }
  process.env.TZ = tz; // Node resets its own clock when this changes
}

const pad = (n: number) => String(n).padStart(2, "0");
/** YYYY-MM-DD on the process clock, or on the wall clock of `tz`. */
export const localYmd = (d: Date, tz?: string) => (tz
  ? new Intl.DateTimeFormat("en-CA", { timeZone: tz, year: "numeric", month: "2-digit", day: "2-digit" }).format(d)
  : `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`);

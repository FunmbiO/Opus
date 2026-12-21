import { createHash } from "node:crypto";
import { config } from "./config.js";
import { kvGet, kvSet, logActivity, nowIso, run } from "./db.js";
import { hasOpenNotification, raise, resolveNotifications } from "./notifications.js";

/**
 * Google connection health.
 *
 * The Google app is published (in production), so a sign-in does not run out after 7 days any more. The Google
 * library refreshes the short-lived access token by itself. Opus therefore no longer counts days. It only speaks up
 * when Google actually refuses: the login was revoked or replaced (invalid_grant), or a permission Opus needs was not
 * granted. Network blips and Google outages are shown as "temporarily unavailable" and never notify you.
 *
 * One problem gives one notification. When the next Google call works, the alert clears itself and the notification is
 * marked resolved. Nothing here stores the token: only a short fingerprint, to notice that you signed in again.
 */

export type GoogleStatus = "not-set-up" | "connected" | "unavailable" | "reconnect" | "missing-scope";
interface Health { status: GoogleStatus; reason: string; since: string; lastOk: string | null; failures: number; fp: string }

const KEY = "google-health";
const ALERT = "google-auth";
const NOTE = "google-auth";
const LEGACY_ALERTS = ["google-reauth-soon", "google-reauth-expired"];
const HOW = "On the server, in the agent folder, run: npm run auth. Paste the new GOOGLE_REFRESH_TOKEN into .env, then restart Opus.";

const fingerprint = () => (config.google.refreshToken ? createHash("sha256").update(config.google.refreshToken).digest("hex").slice(0, 16) : "");

function read(): Health {
  try {
    const h = JSON.parse(kvGet(KEY) ?? "null") as Health | null;
    if (h && typeof h.status === "string") return h;
  } catch { /* fall through */ }
  return { status: "connected", reason: "", since: nowIso(), lastOk: null, failures: 0, fp: fingerprint() };
}
const write = (h: Health) => kvSet(KEY, JSON.stringify(h));

/** Sorts a Google error. Null means it is not a Google sign-in or permission problem at all. */
export function classifyGoogleError(err: unknown): "reconnect" | "missing-scope" | "transient" | null {
  const e = err as { code?: unknown; status?: unknown; message?: unknown; response?: { status?: number; data?: unknown } } | null;
  const text = `${err instanceof Error ? err.message : String(err)} ${JSON.stringify(e?.response?.data ?? "")}`;
  const code = Number(e?.response?.status ?? e?.status ?? (typeof e?.code === "number" ? e.code : NaN));
  if (/invalid_grant|token has been (expired or )?revoked|unauthorized_client|deleted_client|invalid_client/i.test(text)) return "reconnect";
  if (/insufficient authentication scopes|insufficientPermissions|ACCESS_TOKEN_SCOPE_INSUFFICIENT|insufficient_scope/i.test(text)) return "missing-scope";
  if (/ENOTFOUND|ETIMEDOUT|ECONNRESET|ECONNREFUSED|EAI_AGAIN|socket hang up|network|rateLimitExceeded|backendError/i.test(text) || code === 429 || (code >= 500 && code < 600)) return "transient";
  return null;
}

/** Call when a Google request worked. Clears any open problem and says so once if you had been asked to reconnect. */
export function googleOk(now = new Date()) {
  const h = read();
  const was = h.status;
  h.lastOk = now.toISOString();
  h.failures = 0;
  h.fp = fingerprint();
  if (was === "connected") { write(h); return; }
  h.status = "connected"; h.reason = ""; h.since = now.toISOString();
  write(h);
  run("DELETE FROM alerts WHERE id = ?", ALERT);
  const resolved = resolveNotifications(NOTE);
  if (was === "reconnect" || was === "missing-scope") {
    logActivity({ kind: "system", job: "google", summary: "Google is connected again" });
    if (resolved > 0) void raise({ kind: "system", title: "Google is connected again", body: "Opus can read your mail and calendar again.", tab: "activity", level: "quiet", key: `${NOTE}-ok` }).catch(() => undefined);
  }
}

/** Call from any catch block. Returns true when the error was a Google sign-in or permission problem. */
export function reportIfAuthError(err: unknown, now = new Date()): boolean {
  const kind = classifyGoogleError(err);
  if (!kind) return false;
  const h = read();
  if (kind === "transient") {
    // Shown in the app as "temporarily unavailable". Never a notification: it fixes itself.
    if (h.status === "connected") { h.status = "unavailable"; h.since = now.toISOString(); h.reason = "Google did not answer. Opus will keep trying."; }
    h.failures += 1;
    write(h);
    return false;
  }
  const status: GoogleStatus = kind;
  const reason = kind === "reconnect"
    ? "Google no longer accepts the saved sign-in (it was revoked or replaced)."
    : "Google has not given Opus a permission it needs.";
  const fresh = h.status !== status;
  h.status = status; h.reason = reason; h.failures += 1;
  if (fresh) h.since = now.toISOString();
  write(h);
  run(
    `INSERT INTO alerts (id, severity, title, detail, dismissed) VALUES (?, 'high', ?, ?, 0)
     ON CONFLICT(id) DO UPDATE SET severity = excluded.severity, title = excluded.title, detail = excluded.detail`,
    ALERT, kind === "reconnect" ? "Reconnect Google" : "Google permission missing", `${reason} ${HOW}`,
  );
  // One notification per problem: not again until it has been fixed and broken again.
  if (fresh && !hasOpenNotification(NOTE)) {
    logActivity({ kind: "system", job: "google", summary: kind === "reconnect" ? "Google refused the saved sign-in" : "Google refused a request for lack of permission" });
    void raise({ kind: "system", title: kind === "reconnect" ? "Reconnect Google" : "Google permission missing", body: `${reason} Run npm run auth on the server to fix it.`, tab: "activity", urgent: kind === "reconnect", key: NOTE }).catch(() => undefined);
  }
  return true;
}

/**
 * Runs once at start-up. Removes the old 7-day countdown alerts (they were a Testing-mode workaround) and, when you
 * have signed in again since the last problem, gives the new sign-in a clean slate.
 */
export function initGoogleHealth() {
  run(`DELETE FROM alerts WHERE id IN (${LEGACY_ALERTS.map(() => "?").join(", ")})`, ...LEGACY_ALERTS);
  run("DELETE FROM kv WHERE key IN ('google-auth-at', 'google-token-fp') OR key LIKE 'reauth-pinged:%' OR key LIKE 'reauth-failed:%'");
  const h = read();
  const fp = fingerprint();
  if (h.fp !== fp && (h.status === "reconnect" || h.status === "missing-scope")) {
    h.status = "connected"; h.reason = ""; h.since = nowIso(); h.fp = fp; h.failures = 0;
    write(h);
    run("DELETE FROM alerts WHERE id = ?", ALERT);
    resolveNotifications(NOTE);
  } else if (h.fp !== fp) { h.fp = fp; write(h); }
}

/** The compact status the app shows under Settings and on Today when something is wrong. */
export function googleStatus() {
  if (config.mock) return { status: "connected" as GoogleStatus, label: "Connected (demo)", detail: "", since: null, lastOk: null };
  if (!config.google.refreshToken) return { status: "not-set-up" as GoogleStatus, label: "Not set up", detail: "Run npm run auth on the server to connect Gmail and Calendar.", since: null, lastOk: null };
  const h = read();
  const label = { "not-set-up": "Not set up", connected: "Connected", unavailable: "Temporarily unavailable", reconnect: "Reconnection required", "missing-scope": "Permission missing" }[h.status];
  return { status: h.status, label, detail: h.status === "connected" ? "" : h.status === "unavailable" ? h.reason : `${h.reason} ${HOW}`, since: h.since, lastOk: h.lastOk };
}

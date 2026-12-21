// Google connection health: no 7-day countdown, one notification per real problem, auto-clear. Run: npm run test:google
// Throwaway database. Nothing talks to Google.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-google-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { all, get, kvSet, run } = await import("../src/db.js");
const { config } = await import("../src/config.js");
const G = await import("../src/reminders.js");

config.mock = false;
(config.google as { refreshToken: string }).refreshToken = "1//token-one";
let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const notes = () => all<{ title: string; key: string | null; resolved_at: string | null; urgent: number }>("SELECT title, key, resolved_at, urgent FROM notifications ORDER BY id");
const alert = () => get<{ title: string }>("SELECT title FROM alerts WHERE id = 'google-auth'");
const tick = () => new Promise((r) => setTimeout(r, 5));
const gaxios = (status: number, data: unknown, message = "Request failed") => Object.assign(new Error(message), { response: { status, data } });

console.log("Google connection health");

// 1. Old Testing-mode countdown alerts are removed at start-up, even if the sign-in is ancient.
run("INSERT INTO alerts (id, severity, title, detail) VALUES ('google-reauth-soon', 'medium', 'Google login expires in 2 days', 'x')");
run("INSERT INTO alerts (id, severity, title, detail) VALUES ('google-reauth-expired', 'high', 'Google login has probably expired', 'x')");
kvSet("google-auth-at", new Date(Date.now() - 30 * 86_400_000).toISOString());
G.initGoogleHealth();
assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM alerts WHERE id LIKE 'google-reauth-%'")!.n, 0);
assert.equal(get("SELECT 1 FROM kv WHERE key = 'google-auth-at'"), undefined);
assert.equal(G.googleStatus().status, "connected");
assert.equal(notes().length, 0);
ok("a 30-day-old sign-in raises nothing: the 7-day countdown and its alerts are gone");

// 2. Classification
assert.equal(G.classifyGoogleError(gaxios(400, { error: "invalid_grant", error_description: "Token has been expired or revoked." })), "reconnect");
assert.equal(G.classifyGoogleError(new Error("invalid_grant")), "reconnect");
assert.equal(G.classifyGoogleError(gaxios(403, { error: { message: "Request had insufficient authentication scopes.", status: "PERMISSION_DENIED" } })), "missing-scope");
assert.equal(G.classifyGoogleError(Object.assign(new Error("getaddrinfo ENOTFOUND gmail.googleapis.com"), { code: "ENOTFOUND" })), "transient");
assert.equal(G.classifyGoogleError(gaxios(503, { error: "backendError" })), "transient");
assert.equal(G.classifyGoogleError(gaxios(429, {})), "transient");
assert.equal(G.classifyGoogleError(new Error("Cannot read properties of undefined")), null);
ok("errors sorted: revoked/invalid_grant -> reconnect, scopes -> missing-scope, network/5xx/429 -> transient, bugs -> not Google");

// 3. Network blips: status shows temporarily unavailable, never a notification or alert.
for (let i = 0; i < 5; i++) assert.equal(G.reportIfAuthError(gaxios(503, { error: "backendError" })), false);
await tick();
assert.equal(G.googleStatus().status, "unavailable");
assert.equal(G.googleStatus().label, "Temporarily unavailable");
assert.equal(notes().length, 0);
assert.equal(alert(), undefined);
G.googleOk();
assert.equal(G.googleStatus().status, "connected");
assert.equal(notes().length, 0);
ok("five outages in a row: shown as temporarily unavailable, zero notifications, healthy again on the next success");

// 4. Revoked sign-in: one notification and one alert, however many calls fail.
for (let i = 0; i < 6; i++) assert.equal(G.reportIfAuthError(gaxios(400, { error: "invalid_grant" })), true);
await tick();
assert.equal(notes().length, 1);
assert.equal(notes()[0]!.title, "Reconnect Google");
assert.equal(notes()[0]!.key, "google-auth");
assert.equal(alert()!.title, "Reconnect Google");
assert.equal(G.googleStatus().status, "reconnect");
ok("six refused calls give exactly one notification and one alert (Reconnect Google)");

// 5. A transient blip while reconnect is pending does not hide the real problem.
G.reportIfAuthError(gaxios(503, {}));
assert.equal(G.googleStatus().status, "reconnect");
ok("a network blip during a sign-in problem keeps the status at Reconnection required");

// 6. Fixed: the next working call clears the alert, resolves the notification, says so quietly once.
G.googleOk();
await tick();
assert.equal(alert(), undefined);
const after = notes();
assert.ok(after[0]!.resolved_at, "first notification marked resolved");
assert.equal(after.length, 2);
assert.equal(after[1]!.title, "Google is connected again");
assert.equal(get<{ read_at: string | null }>("SELECT read_at FROM notifications WHERE id = (SELECT MAX(id) FROM notifications)")!.read_at !== null, true);
G.googleOk(); G.googleOk();
await tick();
assert.equal(notes().length, 2);
ok("recovery clears the alert, marks the notification resolved and adds one quiet 'connected again' (no badge, no repeats)");

// 7. Breaks again later: a new incident gets a new notification.
G.reportIfAuthError(gaxios(400, { error: "invalid_grant" }));
await tick();
assert.equal(notes().filter((x) => x.title === "Reconnect Google").length, 2);
ok("a new problem after recovery notifies again (once)");

// 8. Missing scope is its own status and message.
G.googleOk(); await tick();
G.reportIfAuthError(gaxios(403, { error: { message: "Request had insufficient authentication scopes." } }));
await tick();
assert.equal(G.googleStatus().status, "missing-scope");
assert.equal(notes().at(-1)!.title, "Google permission missing");
ok("missing scope: status Permission missing, one notification");

// 9. Signing in again (new token) gives a clean slate at start-up.
(config.google as { refreshToken: string }).refreshToken = "1//token-two";
G.initGoogleHealth();
assert.equal(G.googleStatus().status, "connected");
assert.equal(alert(), undefined);
assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM notifications WHERE key = 'google-auth' AND resolved_at IS NULL")!.n, 0);
ok("after npm run auth and a restart, the new sign-in starts clean and old notifications are resolved");

// 10. The fingerprint is stored, never the token.
const raw = get<{ value: string }>("SELECT value FROM kv WHERE key = 'google-health'")!.value;
assert.ok(!raw.includes("token-two") && !raw.includes("1//"));
ok("only a short fingerprint is stored, never the refresh token");

console.log(`\n${n} groups passed`);

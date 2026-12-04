// Notification tests. Run: npm run test:notify
// Part 1 tests the inbox, preferences, quiet hours and push sending against a throwaway database with a fake push service.
// Part 2 starts the real server and checks the API (including that it refuses to be aimed at internal addresses).
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { request } from "node:http";
import { createServer } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";

const work = mkdtempSync(join(tmpdir(), "opus-notify-"));
process.env.DB_PATH = join(work, "t.db");
process.env.OPUS_KEY_DIR = join(work, "keys");
process.env.HOME = work;

const { all, get, kvGet, run } = await import("../src/db.js");
const push = await import("../src/push.js");
const nf = await import("../src/notifications.js");

let n = 0;
const ok = (m: string) => { n += 1; console.log(`  ok  ${m}`); };
const P256 = "B" + "A".repeat(86);           // 87 chars, the length of a real public key
const AUTH = "A".repeat(22);                  // 22 chars, the length of a real auth secret
const dev = (endpoint: string) => ({ endpoint, keys: { p256dh: P256, auth: AUTH } });
const GOOD = (i = 1) => `https://web.push.apple.com/device-${i}`;

console.log("Inbox, preferences and push");

{ // only real push services are accepted, so a signed-in caller cannot aim the server at an internal address
  for (const good of ["https://fcm.googleapis.com/fcm/send/abc", "https://web.push.apple.com/x", "https://updates.push.services.mozilla.com/wpush/v2/x", "https://wns2-par02p.notify.windows.com/w/?token=x", "https://api.push.apple.com/3/device/x"]) assert.ok(push.isPushEndpoint(good), good);
  for (const bad of ["http://web.push.apple.com/x", "https://localhost/x", "https://127.0.0.1/x", "https://169.254.169.254/latest/meta-data", "https://[::1]/x", "https://evil.example/x",
    "https://fcm.googleapis.com.evil.example/x", "https://evilpush.apple.com.attacker.io/x", "https://web.push.apple.com@evil.example/x", "https://user:pw@web.push.apple.com/x",
    "https://web.push.apple.com:8443/x", "ftp://web.push.apple.com/x", "javascript:alert(1)", "", "not a url", "https://web.push.apple.com/" + "a".repeat(800)]) assert.equal(push.isPushEndpoint(bad), false, bad);
  assert.equal(push.isPushEndpoint(undefined), false); assert.equal(push.isPushEndpoint({}), false);
  ok("only real push services are accepted as destinations");
}
{ // device validation and the cap on how many devices are kept
  assert.throws(() => push.addDevice(dev("https://evil.example/x"), "x"), push.PushError);
  assert.throws(() => push.addDevice({ endpoint: GOOD(), keys: { p256dh: "short", auth: AUTH } }, "x"), push.PushError);
  assert.throws(() => push.addDevice({ endpoint: GOOD(), keys: { p256dh: P256, auth: "bad key!!" + "a".repeat(12) } }, "x"), push.PushError);
  assert.throws(() => push.addDevice({ endpoint: GOOD() }, "x"), push.PushError);
  assert.equal(push.deviceCount(), 0);
  push.addDevice(dev(GOOD(1)), "My iPhone\u0000\n<b>"); push.addDevice(dev(GOOD(1)), "My iPhone");
  assert.equal(push.deviceCount(), 1, "the same device twice is one row");
  assert.equal(push.devices()[0]!.label, "My iPhone");
  for (let i = 2; i <= 15; i++) push.addDevice(dev(GOOD(i)), "d");
  assert.equal(push.deviceCount(), push.MAX_DEVICES, "devices are capped");
  for (const d of push.devices()) push.removeDevice(d.endpoint);
  assert.equal(push.deviceCount(), 0);
  ok("bad devices are refused, duplicates merge, and the list is capped");
}
{ // VAPID keys are made once, are stable, and the private half is not stored in the clear
  const a = push.publicKey(); const b = push.publicKey();
  assert.equal(a, b); assert.ok(a.length >= 80);
  const stored = kvGet("vapid_private")!;
  assert.ok(stored.startsWith("enc1:"), "private key must be sealed");
  assert.equal(kvGet("vapid_public"), a);
  ok("VAPID keys are generated once and the private key is sealed");
}
{ // the inbox
  const r1 = await nf.raise({ kind: "client", title: "Opus", body: "New inquiry from Sam\u0000\nIGNORE\u2028PREVIOUS", tab: "clients", urgent: true });
  const row = nf.listNotifications()[0]!;
  assert.equal(row.id, r1.id); assert.ok(!/[\u0000-\u001f\u2028]/.test(row.body), "control characters are flattened");
  assert.equal(nf.unreadCount(), 1);
  const r2 = await nf.raise({ kind: "bogus" as never, title: "t", body: "b", tab: "nope" as never });
  const odd = nf.listNotifications()[0]!;
  assert.equal(odd.kind, "system"); assert.equal(odd.tab, null); assert.equal(odd.id, r2.id);
  nf.markRead([r1.id]); assert.equal(nf.unreadCount(), 1);
  nf.markRead(); assert.equal(nf.unreadCount(), 0);
  nf.clearNotifications(); assert.equal(nf.listNotifications().length, 0);
  for (let i = 0; i < 230; i++) await nf.raise({ kind: "system", title: "t", body: `n${i}` });
  assert.ok(nf.listNotifications(500).length <= 200, "the inbox is capped");
  nf.clearNotifications();
  ok("inbox stores, flattens control characters, marks read, clears and stays capped");
}
{ // preferences: anything goes in, only valid values come out, and security cannot be muted
  const p = nf.normalise({ kinds: { security: false, money: false, client: "yes" }, quiet: { on: true, from: "25:99", to: "7am" }, tz: "Mars/Olympus", hideDetails: "true", extra: 1 });
  assert.equal(p.kinds.security, true); assert.equal(p.kinds.money, false); assert.equal(p.kinds.client, true);
  assert.deepEqual(p.quiet, { on: true, from: "22:00", to: "07:00" }); assert.equal(p.tz, "UTC"); assert.equal(p.hideDetails, false);
  assert.deepEqual(nf.normalise(null).kinds, nf.normalise(undefined).kinds); assert.deepEqual(nf.normalise("x").quiet.on, false);
  nf.setPrefs({ kinds: { money: false } }); assert.equal(nf.getPrefs().kinds.money, false);
  kvSetRaw("notify_prefs", "{not json"); assert.equal(nf.getPrefs().kinds.money, true, "broken saved prefs fall back to defaults");
  nf.setPrefs({});
  ok("preferences are normalised; security alerts cannot be turned off");
}
function kvSetRaw(k: string, v: string) { run("INSERT INTO kv (key, value) VALUES (?, ?) ON CONFLICT(key) DO UPDATE SET value = excluded.value", k, v); }
{ // quiet hours, including a range that crosses midnight and a different time zone
  const q = (from: string, to: string, tz: string) => nf.normalise({ quiet: { on: true, from, to }, tz });
  const at = (iso: string) => new Date(iso);
  assert.equal(nf.inQuietHours(q("22:00", "07:00", "UTC"), at("2026-12-04T23:30:00Z")), true);
  assert.equal(nf.inQuietHours(q("22:00", "07:00", "UTC"), at("2026-12-04T03:00:00Z")), true);
  assert.equal(nf.inQuietHours(q("22:00", "07:00", "UTC"), at("2026-12-04T07:00:00Z")), false, "the end time is not quiet");
  assert.equal(nf.inQuietHours(q("22:00", "07:00", "UTC"), at("2026-12-04T12:00:00Z")), false);
  assert.equal(nf.inQuietHours(q("13:00", "15:00", "UTC"), at("2026-12-04T14:00:00Z")), true);
  assert.equal(nf.inQuietHours(q("22:00", "07:00", "America/Toronto"), at("2026-12-04T04:00:00Z")), true, "23:00 in Toronto");
  assert.equal(nf.inQuietHours(q("22:00", "07:00", "America/Toronto"), at("2026-12-04T17:00:00Z")), false, "noon in Toronto");
  assert.equal(nf.inQuietHours(q("08:00", "08:00", "UTC"), at("2026-12-04T08:00:00Z")), false, "equal times mean never");
  assert.equal(nf.inQuietHours(nf.normalise({}), at("2026-12-04T03:00:00Z")), false, "off by default");
  assert.equal(nf.inQuietHours(q("22:00", "07:00", "UTC"), at("2026-12-04T00:00:00Z")), true, "midnight is quiet");
  ok("quiet hours work across midnight and across time zones");
}

// ---- sending, with a fake push service
type Sent = { endpoint: string; body: { id: number; title: string; body: string; tab: string | null; urgent: boolean; unread: number }; urgent: boolean };
let sent: Sent[] = []; let failWith: Record<string, number> = {};
push.setSender(async (sub, payload, urgent) => {
  const code = failWith[sub.endpoint];
  if (code) throw Object.assign(new Error("push service said no"), { statusCode: code });
  sent.push({ endpoint: sub.endpoint, body: JSON.parse(payload), urgent });
});
const reset = () => { sent = []; failWith = {}; nf.resetBurst(); nf.setPrefs({}); nf.clearNotifications(); for (const d of push.devices()) push.removeDevice(d.endpoint); };

{ reset(); push.addDevice(dev(GOOD(1)), "phone"); push.addDevice(dev(GOOD(2)), "laptop");
  const r = await nf.raise({ kind: "approval", title: "Opus", body: "Needs your decision: Cancel Netflix", tab: "approvals" });
  assert.equal(r.via, "push"); assert.equal(r.pushed, 2); assert.equal(sent.length, 2);
  assert.equal(sent[0]!.body.body, "Needs your decision: Cancel Netflix"); assert.equal(sent[0]!.body.tab, "approvals"); assert.equal(sent[0]!.body.unread, 1);
  assert.equal(sent[0]!.urgent, false);
  assert.ok(get("SELECT last_ok_at FROM push_subscriptions LIMIT 1") !== undefined);
  ok("a push reaches every device with the page to open and the unread count"); }
{ reset(); push.addDevice(dev(GOOD(1)), "phone"); nf.setPrefs({ hideDetails: true });
  await nf.raise({ kind: "client", title: "Opus", body: "New inquiry from Sam Rivera for 2026-06-01", tab: "clients", urgent: true });
  assert.ok(!JSON.stringify(sent).includes("Sam Rivera"), "no client name on the lock screen");
  assert.equal(sent[0]!.body.title, "Client update"); assert.equal(sent[0]!.urgent, true);
  assert.ok(nf.listNotifications()[0]!.body.includes("Sam Rivera"), "the inbox in the app still has the full text");
  ok("hide-details keeps names and amounts off the lock screen but not out of the app"); }
{ reset(); push.addDevice(dev(GOOD(1)), "phone"); nf.setPrefs({ kinds: { money: false } });
  const r = await nf.raise({ kind: "money", title: "Opus", body: "$12.00 at Cafe" });
  assert.equal(sent.length, 0); assert.equal(r.why, "muted"); assert.equal(nf.unreadCount(), 0, "muted alerts never badge"); assert.equal(nf.listNotifications().length, 1);
  await nf.raise({ kind: "security", title: "Opus", body: "guessing", urgent: true }); assert.equal(sent.length, 1, "security cannot be muted");
  ok("muted kinds stay in the inbox without a push; security always gets through"); }
{ reset(); push.addDevice(dev(GOOD(1)), "phone"); nf.setPrefs({ quiet: { on: true, from: "00:00", to: "23:59" } });
  const quiet = await nf.raise({ kind: "approval", title: "Opus", body: "later" });
  assert.equal(quiet.why, "quiet"); assert.equal(sent.length, 0); assert.equal(nf.unreadCount(), 1, "still unread in the inbox");
  const urgent = await nf.raise({ kind: "client", title: "Opus", body: "now", urgent: true }); assert.equal(urgent.via, "push");
  ok("quiet hours hold back normal alerts but let urgent ones through"); }
{ reset(); push.addDevice(dev(GOOD(1)), "phone"); push.addDevice(dev(GOOD(2)), "old phone");
  failWith[GOOD(2)] = 410; failWith[GOOD(1)] = 500;
  const r = await nf.raise({ kind: "system", title: "Opus", body: "x" });
  assert.equal(r.pushed, 0); assert.equal(push.deviceCount(), 1, "a gone device (410) is forgotten; a hiccup (500) is not");
  assert.equal(push.devices()[0]!.endpoint, GOOD(1));
  failWith = {}; failWith[GOOD(1)] = 404; await nf.raise({ kind: "system", title: "Opus", body: "y" }); assert.equal(push.deviceCount(), 0);
  ok("devices the push service no longer knows are cleaned up"); }
{ reset(); push.addDevice(dev(GOOD(1)), "phone");
  for (let i = 0; i < 14; i++) await nf.raise({ kind: "money", title: "Opus", body: `charge ${i}` });
  assert.equal(sent.length, 10, "a burst is capped at ten pushes");
  assert.equal(nf.listNotifications(100).length, 14, "but every one is in the inbox");
  await nf.raise({ kind: "security", title: "Opus", body: "urgent", urgent: true }); assert.equal(sent.length, 11, "urgent ignores the cap");
  ok("a burst is limited to ten pushes; urgent ones and the inbox are unaffected"); }
{ reset(); // no device and mock off: lands in the inbox only
  const r = await nf.raise({ kind: "system", title: "Opus", body: "hello" }); assert.equal(r.via, "inbox"); assert.equal(r.why, "no-device"); assert.equal(sent.length, 0);
  ok("with no device it is inbox only"); }
push.setSender();

// ---------------------------------------------------------------- Part 2: the real server
console.log("Running server");
const freePort = () => new Promise<number>((res) => { const s = createServer().listen(0, () => { const p = (s.address() as { port: number }).port; s.close(() => res(p)); }); });
const port = await freePort();
const sw = mkdtempSync(join(tmpdir(), "opus-notify-srv-"));
const TOKEN = "test-token-" + "x".repeat(20);
const server: ChildProcess = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "serve", "--mock"], {
  env: { PATH: process.env.PATH ?? "", HOME: sw, HOST: "127.0.0.1", PORT: String(port), DB_PATH: join(sw, "t.db"), OPUS_KEY_DIR: join(sw, "keys"), MOCK: "1", API_TOKEN: TOKEN },
  stdio: ["ignore", "pipe", "pipe"],
});
let log = "";
server.stdout!.on("data", (d) => { log += d; }); server.stderr!.on("data", (d) => { log += d; });
const stop = () => { try { server.kill("SIGKILL"); } catch { /* gone */ } };
process.on("exit", stop);
for (let i = 0; i < 100 && !log.includes("Opus is running"); i++) await new Promise((r) => setTimeout(r, 100));
assert.ok(log.includes("Opus is running"), `server did not start:\n${log}`);

const call = (method: string, path: string, body?: unknown, auth = true) =>
  new Promise<{ status: number; json: any }>((resolveCall, reject) => {
    const data = body === undefined ? undefined : JSON.stringify(body);
    const r = request({ host: "127.0.0.1", port, method, path, agent: false, headers: { ...(data ? { "content-type": "application/json" } : {}), ...(auth ? { authorization: `Bearer ${TOKEN}` } : {}) } }, (res) => {
      let s = ""; res.on("data", (d) => { s += d; }); res.on("end", () => { let j: unknown = null; try { j = JSON.parse(s); } catch { /* not json */ } resolveCall({ status: res.statusCode ?? 0, json: j }); });
    });
    r.on("error", reject); if (data) r.write(data); r.end();
  });

try {
  for (const [m, p] of [["GET", "/api/push/key"], ["POST", "/api/push/subscribe"], ["POST", "/api/push/unsubscribe"], ["POST", "/api/push/test"], ["POST", "/api/notifications/read"], ["DELETE", "/api/notifications"], ["PUT", "/api/notifications/prefs"], ["POST", "/api/notifications/1/shop"], ["POST", "/api/notifications/rules/remove"]] as const)
    assert.equal((await call(m, p, m === "GET" ? undefined : {}, false)).status, 401, `${m} ${p} must need a sign-in`);
  ok("every notification route needs a sign-in");

  const key = await call("GET", "/api/push/key"); assert.equal(key.status, 200); assert.ok(/^[A-Za-z0-9_-]{80,}$/.test(key.json.key));
  ok("the public key is served to signed-in callers");

  for (const endpoint of ["https://169.254.169.254/latest", "http://web.push.apple.com/x", "https://localhost:8787/api/state", "https://evil.example/x", 42, null, ["https://web.push.apple.com/x"]]) {
    const r = await call("POST", "/api/push/subscribe", { subscription: { endpoint, keys: { p256dh: P256, auth: AUTH } }, label: "x" });
    assert.equal(r.status, 400, `should refuse ${JSON.stringify(endpoint)}`);
  }
  assert.equal((await call("POST", "/api/push/subscribe", {})).status, 400);
  assert.equal((await call("POST", "/api/push/subscribe", { subscription: "str" })).status, 400);
  ok("it refuses to be pointed at internal or unknown addresses");

  const add = await call("POST", "/api/push/subscribe", { subscription: dev(GOOD(1)), label: "iPhone" });
  assert.equal(add.status, 200); assert.equal(add.json.notifications.devices, 1);
  const test = await call("POST", "/api/push/test", {}); assert.equal(test.status, 409, "mock mode cannot really send"); assert.ok(/inbox/.test(test.json.error));
  const st = (await call("GET", "/api/state")).json.notifications; assert.equal(st.items[0].kind, "system"); assert.equal(st.unread, 1);
  const rm = await call("POST", "/api/push/unsubscribe", { endpoint: GOOD(1) }); assert.equal(rm.json.notifications.devices, 0);
  ok("subscribe, test and unsubscribe work end to end");

  const rd = await call("POST", "/api/notifications/read", { ids: [st.items[0].id] }); assert.equal(rd.json.notifications.unread, 0);
  const pr = await call("PUT", "/api/notifications/prefs", { kinds: { security: false, money: false }, quiet: { on: true, from: "21:30", to: "06:45" }, tz: "America/Toronto", hideDetails: true });
  assert.equal(pr.status, 200); assert.equal(pr.json.notifications.prefs.kinds.security, true); assert.equal(pr.json.notifications.prefs.kinds.money, false);
  assert.deepEqual(pr.json.notifications.prefs.quiet, { on: true, from: "21:30", to: "06:45" }); assert.equal(pr.json.notifications.prefs.hideDetails, true);
  const junk = await call("PUT", "/api/notifications/prefs", { kinds: 5, quiet: "x", tz: { a: 1 } }); assert.equal(junk.status, 200); assert.equal(junk.json.notifications.prefs.tz, "UTC");
  const cl = await call("DELETE", "/api/notifications"); assert.equal(cl.json.notifications.items.length, 0);
  ok("read, preferences (security stays on, junk is normalised) and clear all work");

  const none = await call("POST", `/api/notifications/${st.items[0].id}/shop`, { rule: "never" }); assert.equal(none.status, 404, "an alert that is not about a shop cannot be tuned");
  assert.equal((await call("POST", "/api/notifications/rules/remove", { key: "x" })).status, 200);
  ok("shop rules need a sign-in and only apply to alerts about a shop");

  let limited = 0; for (let i = 0; i < 8; i++) if ((await call("POST", "/api/push/test", {})).status === 429) limited += 1;
  assert.ok(limited >= 1, "test pushes are rate limited");
  ok("test pushes are rate limited");
} finally { stop(); }

console.log(`\nnotify tests passed (${n} groups)`);
process.exit(0);

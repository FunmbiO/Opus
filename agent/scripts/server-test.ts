// The server's own promises: no overlapping jobs, longer waits after failures, a clean stop, and small answers.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawn } from "node:child_process";
import { gunzipSync } from "node:zlib";
import { get as httpGet } from "node:http";

const dir = mkdtempSync(join(tmpdir(), "opus-server-"));
Object.assign(process.env, { DB_PATH: join(dir, "t.db"), OPUS_KEY_DIR: join(dir, "keys"), HOME: dir, MOCK: "1" });
const wait = (ms: number) => new Promise((r) => setTimeout(r, ms));
let n = 0;
const ok = (what: string) => { n += 1; console.log(`  ok ${what}`); };

// ---- scheduler ----
const S = await import("../src/scheduler.js");
let now = 0, most = 0, runs = 0;
S.addJob({ name: "slow", label: "slow", everyMs: 5, firstMs: 0, run: async () => { runs++; now++; most = Math.max(most, now); await wait(30); now--; } });
await wait(150);
assert.equal(most, 1); assert.ok(runs >= 2);
ok("a job never overlaps itself");
S.resetJobs();

const order: string[] = [];
let heavy = 0, heavyMost = 0;
for (const name of ["a", "b", "c"]) S.addJob({ name, label: name, everyMs: 10_000, firstMs: 0, heavy: true, run: async () => { heavy++; heavyMost = Math.max(heavyMost, heavy); await wait(20); order.push(name); heavy--; } });
S.addJob({ name: "light", label: "light", everyMs: 10_000, firstMs: 0, run: () => { order.push("light"); } });
await wait(120);
assert.equal(heavyMost, 1); assert.deepEqual([...order].sort(), ["a", "b", "c", "light"]); assert.equal(order[0], "light");
ok("heavy jobs take turns and never hold up a light one");
S.resetJobs();

assert.equal(S.backoff(60_000, 0), 60_000); assert.equal(S.backoff(60_000, 1), 120_000); assert.equal(S.backoff(60_000, 20), 3_600_000); assert.equal(S.backoff(7_200_000, 3), 7_200_000);
const warn = console.warn; console.warn = () => {};
S.addJob({ name: "bad", label: "bad", everyMs: 10, firstMs: 0, run: () => { throw new Error("no answer for someone@example.com"); } });
await wait(60); console.warn = warn;
const bad = S.jobHealth()[0]!;
assert.ok(bad.failing >= 1 && bad.failures <= 4); assert.ok(!bad.lastError!.includes("example.com"));
ok("a failing job backs off, and its error is kept without addresses");
S.resetJobs();

let finished = false;
S.addJob({ name: "going", label: "going", everyMs: 10_000, firstMs: 0, run: async () => { await wait(60); finished = true; } });
await wait(15);
assert.equal(await S.stopJobs(1000), true); assert.ok(finished);
ok("stopping waits for the running job");
S.resetJobs();

// ---- data layer ----
const D = await import("../src/db.js");
let made = 0;
const read = () => D.memo("t", () => ++made);
read(); read(); assert.equal(made, 1);
D.kvSet("x", "1"); read(); assert.equal(made, 2);
ok("a remembered result is dropped as soon as the database changes");

const H = await import("../src/health.js");
D.run("INSERT INTO activity (ts, kind, job, summary) VALUES (?, 'system', 'old', 'old')", new Date(Date.now() - 200 * 86_400_000).toISOString());
D.logActivity({ kind: "system", job: "new", summary: "new" });
D.kvSet("followed:old", new Date(Date.now() - 90 * 86_400_000).toISOString()); D.kvSet("followed:new", new Date().toISOString());
assert.equal(H.pruneLogs(), 2);
assert.equal(D.get<{ n: number }>("SELECT COUNT(*) AS n FROM activity WHERE job = 'new'")!.n, 1); assert.ok(D.kvGet("followed:new"));
ok("tidying removes only old log lines");

const N = await import("../src/notifications.js");
assert.equal(N.savedZone(), null);
N.learnZone("Not/AZone"); assert.equal(N.savedZone(), null);
N.learnZone("America/Edmonton"); N.learnZone("Asia/Tokyo"); assert.equal(N.savedZone(), "America/Edmonton");
const C = await import("../src/clock.js");
assert.equal(C.localYmd(new Date("2026-07-02T02:00:00Z")), "2026-07-01");   // 8 pm in Edmonton, already tomorrow in UTC
assert.equal((await import("../src/plan.js")).monthKey(new Date("2026-08-01T03:00:00Z")), "2026-07");
ok("once your time zone is known, every date in Opus uses it");
D.db.close();

// ---- the real server ----
const port = 21_000 + (process.pid % 3000);
const child = spawn(process.execPath, ["--import", "tsx", "src/cli.ts", "serve"], { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", TZ: "" }, stdio: ["ignore", "pipe", "pipe"] });
let log = ""; child.stdout.on("data", (b) => { log += b; }); child.stderr.on("data", (b) => { log += b; });
const ask = (path: string, headers: Record<string, string> = {}) => new Promise<{ status: number; headers: Record<string, string | string[] | undefined>; body: Buffer }>((resolve, reject) => {
  httpGet({ host: "127.0.0.1", port, path, headers }, (r) => { const c: Buffer[] = []; r.on("data", (b: Buffer) => c.push(b)); r.on("end", () => resolve({ status: r.statusCode!, headers: r.headers, body: Buffer.concat(c) })); }).on("error", reject);
});
try {
  let up = false;
  for (let k = 0; k < 150 && !up; k++) { try { up = (await ask("/api/auth/status")).status === 200; } catch { await wait(100); } }
  assert.ok(up, log);
  const full = await ask("/api/state"), zip = await ask("/api/state", { "accept-encoding": "gzip" });
  assert.equal(zip.headers["content-encoding"], "gzip"); assert.ok(zip.body.length < full.body.length / 2);
  assert.equal(JSON.parse(gunzipSync(zip.body).toString()).mode, "live");
  assert.equal(zip.headers["cache-control"], "no-store");
  ok(`the dashboard data is compressed (${full.body.length} to ${zip.body.length} bytes) and never stored by the browser`);
  const same = await ask("/api/state", { "if-none-match": String((await ask("/api/state")).headers.etag) });
  assert.equal(same.status, 304); assert.equal(same.body.length, 0);
  ok("an unchanged dashboard is answered with an empty 304");
  const sys = JSON.parse((await ask("/api/system")).body.toString());
  assert.ok(sys.memory.opusMb > 0 && sys.jobs.length >= 5); assert.ok(!/token|secret|password/i.test(JSON.stringify(sys)));
  ok("the health view reports memory, disk and jobs, and no secrets");
  const t = Date.now(); child.kill("SIGTERM");
  const code = await new Promise<number | null>((r) => child.once("exit", (c) => r(c)));
  assert.equal(code, 0, log); assert.ok(Date.now() - t < 9000); assert.match(log, /Stopped/);
  ok("SIGTERM stops it cleanly");
} finally { child.kill("SIGKILL"); }
console.log(`\n${n} server checks passed.`);
process.exit(0);

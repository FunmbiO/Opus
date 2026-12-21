// Measures Opus on made-up data: how long a page load takes, how many queries it runs, and how much memory the server
// uses. Everything lives in a throwaway folder; no real account, inbox or model is touched. Takes about half a minute.
//   npm run bench
//   npm run bench -- --cmd "node_modules/.bin/tsx src/cli.ts serve"     measure a different start command
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { performance } from "node:perf_hooks";

const dir = mkdtempSync(join(tmpdir(), "opus-bench-"));
const DB = join(dir, "bench.db");
Object.assign(process.env, { DB_PATH: DB, OPUS_KEY_DIR: join(dir, "keys"), HOME: dir, MOCK: "1" });
const at = process.argv.indexOf("--cmd");
const pkg = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")) as { scripts: Record<string, string> };
const cmd = (at > 0 ? process.argv[at + 1]! : pkg.scripts.start ?? "node_modules/.bin/tsx src/cli.ts serve").split(" ");

const { db, kvSet, run } = await import("../src/db.js");
const DAY = 86_400_000, now = new Date();
const ymd = (t: number) => new Date(t).toISOString().slice(0, 10);
const iso = (t: number) => new Date(t).toISOString();
let seed = 7;
const rnd = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };   // same data every run

// ---- two years of a made-up life ----------------------------------------------------------------------------------------
db.exec("BEGIN");
run("INSERT INTO bank_items (id, institution, access_token, cursor, last_sync, created_at) VALUES ('it', 'Sample Bank', 'x', 'c', ?, ?)", iso(now.getTime()), iso(now.getTime()));
for (const [id, name, mask, type, sub, bal, lim] of [["chq", "Everyday Chequing", "0377", "depository", "checking", 3200, null], ["sav", "Savings", "5518", "depository", "savings", 5400, null], ["visa", "Visa Card", "4821", "credit", "credit card", 640, 4000]] as const)
  run("INSERT INTO bank_accounts (id, item_id, name, mask, type, subtype, tracked, created_at, balance_current, balance_available, credit_limit, balance_at) VALUES (?, 'it', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)", id, name, mask, type, sub, iso(now.getTime()), bal, type === "credit" ? null : bal, lim, iso(now.getTime()));
const shops: [string, string, number][] = [["Corner Grocer", "Groceries", 46], ["Bean Cafe", "Dining", 7], ["Fuel Stop", "Gas", 52], ["City Transit", "Transport", 3], ["Noodle House", "Dining", 19], ["Book Nook", "Shopping", 28]];
let n = 0;
const tx = (t: number, acct: string, amount: number, merchant: string, category: string) => run("INSERT INTO transactions (id, account_id, date, amount, merchant, raw_name, category, category_source, pending, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'bank', 0, ?, ?)", `t${n++}`, acct, ymd(t), Math.round(amount * 100) / 100, merchant, merchant.toUpperCase(), category, iso(t), iso(t));
const subs = Array.from({ length: 25 }, (_, k) => ({ id: `svc-${k}`, name: `Sample${String.fromCharCode(65 + k)} Service${k}`, amount: 5 + k, day: 1 + k }));
for (let d = 730; d >= 0; d--) {
  const t = now.getTime() - d * DAY, dom = Number(ymd(t).slice(8));
  for (let k = 0; k < 3; k++) { const s = shops[Math.floor(rnd() * shops.length)]!; tx(t, rnd() < 0.7 ? "visa" : "chq", s[2] * (0.6 + rnd()), s[0], s[1]); }
  for (const s of subs) if (s.day === dom) tx(t, s.day % 3 ? "visa" : "chq", s.amount, s.name, "Subscriptions");
  if (d % 14 === 0) tx(t, "chq", -1400, "Sample Employer Payroll", "Income");
  if (dom === 20) { tx(t, "chq", 640, "Visa payment", "Transfers"); tx(t, "visa", -640, "Payment thank you", "Transfers"); }
}
for (const s of subs) { const next = new Date(now); next.setUTCDate(s.day); if (next < now) next.setUTCMonth(next.getUTCMonth() + 1); run("INSERT INTO subscriptions (id, name, amount, cycle, monthly_equivalent, next_charge, verdict, updated_at) VALUES (?, ?, ?, 'monthly', ?, ?, 'keep', ?)", s.id, s.name, s.amount, s.amount, ymd(next.getTime()), iso(now.getTime())); }
kvSet("pay_schedule", JSON.stringify({ anchor: ymd(now.getTime()), everyDays: 14, amount: 1400, source: "you" }));
kvSet("bills-seed-v1", "1");
const cats = ["jaded", "school", "bills", "personal", "junk"];
for (let k = 0; k < 9000; k++) { const t = now.getTime() - rnd() * 540 * DAY; run("INSERT INTO threads (id, subject, sender, received_at, category, needs_reply, triaged_at) VALUES (?, ?, ?, ?, ?, ?, ?)", `th${k}`, `Sample subject ${k}`, `Person ${k % 400} <p${k % 400}@example.com>`, iso(t), cats[k % 5]!, k % 40 === 0 ? 1 : 0, iso(t)); }
for (let k = 0; k < 40_000; k++) run("INSERT INTO activity (ts, kind, job, summary, model, input_tokens, output_tokens, cost_usd, ms) VALUES (?, ?, 'triage', 'Sample entry', ?, 900, 80, 0.0004, 800)", iso(now.getTime() - (40_000 - k) * 18 * 60_000), k % 3 ? "tool" : "model", k % 3 ? null : "sample-model");
for (let k = 0; k < 60; k++) {
  run("INSERT INTO inquiries (thread_id, name, email, event_date, message, summary, created_at) VALUES (?, ?, ?, ?, ?, 'Sample inquiry', ?)", `th${k}`, `Client ${k}`, `c${k}@example.com`, ymd(now.getTime() + k * 9 * DAY), "Sample message. ".repeat(40), iso(now.getTime() - k * 6 * DAY));
  if (k % 2) run("INSERT INTO contracts (inquiry_id, client_name, items, terms, created_at, updated_at) VALUES (?, ?, '[]', ?, ?, ?)", k + 1, `Client ${k}`, "Sample terms. ".repeat(120), iso(now.getTime()), iso(now.getTime()));
}
for (let k = 0; k < 200; k++) run("INSERT INTO notifications (ts, kind, title, body, tab) VALUES (?, 'money', 'Sample', 'Sample alert body', 'budget')", iso(now.getTime() - k * 3_600_000));
db.exec("COMMIT");

// ---- a page load, inside one process -------------------------------------------------------------------------------------
const proto = Object.getPrototypeOf(db.prepare("SELECT 1")) as Record<"all" | "get" | "run", (...a: unknown[]) => unknown>;
let queries = 0;
for (const m of ["all", "get", "run"] as const) { const real = proto[m]; proto[m] = function (this: unknown, ...a: unknown[]) { queries += 1; return real.apply(this, a); }; }
const timed = async (name: string, times: number, fn: () => unknown) => {
  await fn();
  queries = 0;
  const ms: number[] = [];
  for (let k = 0; k < times; k++) { const t = performance.now(); await fn(); ms.push(performance.now() - t); }
  ms.sort((a, b) => a - b);
  return { what: name, "median ms": +ms[Math.floor(times / 2)]!.toFixed(1), "p95 ms": +ms[Math.floor(times * 0.95)]!.toFixed(1), queries: Math.round(queries / times) };
};
const { buildState } = await import("../src/state.js");
const { getOutlook } = await import("../src/outlookdata.js");
const { buildMorning } = await import("../src/brief.js");
console.log(`Node ${process.version}, ${process.platform}. Made-up data: ${n} transactions, 9,000 threads, 40,000 activity rows, 25 subscriptions, 60 clients.\n`);
console.table([
  await timed("whole dashboard (buildState)", 40, () => buildState()),
  await timed("financial outlook", 40, () => getOutlook()),
  await timed("morning brief", 20, () => buildMorning(null)),
]);
console.log(`Dashboard JSON: ${(JSON.stringify(buildState()).length / 1024).toFixed(0)} KB. Database: ${(statSync(DB).size / 1048576).toFixed(1)} MB.`);
db.close();

// ---- the real server, started the way production starts it ----------------------------------------------------------------
const kids = (pid: number): number[] => {
  const out = [pid];
  for (const p of readdirSync("/proc")) if (/^\d+$/.test(p)) try { if (Number(/^PPid:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/status`, "utf8"))?.[1]) === pid) out.push(...kids(Number(p))); } catch { /* it ended */ }
  return out;
};
const memory = (pid: number) => { let mb = 0; const all_ = kids(pid); for (const p of all_) try { mb += Number(/^Pss:\s+(\d+)/m.exec(readFileSync(`/proc/${p}/smaps_rollup`, "utf8"))?.[1] ?? 0) / 1024; } catch { /* it ended */ } return { mb: Math.round(mb), processes: all_.length }; };
if (process.platform === "linux") {
  const port = 18_000 + (process.pid % 2000);
  const started = performance.now();
  const server: ChildProcess = spawn(cmd[0]!, cmd.slice(1), { env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", AUTORUN: "" }, stdio: "ignore" });
  const url = `http://127.0.0.1:${port}`;
  const up = async () => { for (let k = 0; k < 200; k++) { try { if ((await fetch(`${url}/api/auth/status`)).ok) return true; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 50)); } return false; };
  if (!await up()) { console.log("The server did not start."); process.exitCode = 1; }
  else {
    const ready = performance.now() - started;
    await new Promise((r) => setTimeout(r, 4000));
    const idle = memory(server.pid!);
    const lat: number[] = [];
    let size = 0, wire = "";
    for (let k = 0; k < 40; k++) { const t = performance.now(); const r = await fetch(`${url}/api/state`, { headers: { "accept-encoding": "gzip" } }); size = (await r.arrayBuffer()).byteLength; wire = r.headers.get("content-length") ?? "?"; lat.push(performance.now() - t); }
    lat.sort((a, b) => a - b);
    const busy = memory(server.pid!);
    console.log(`\nServer: ${cmd.join(" ")}`);
    console.table([{ "ready in ms": Math.round(ready), processes: idle.processes, "idle MB (PSS)": idle.mb, "after 40 loads MB": busy.mb, "/api/state median ms": +lat[20]!.toFixed(1), "p95 ms": +lat[38]!.toFixed(1), "body KB": Math.round(size / 1024), "sent KB": wire === "?" ? "?" : Math.round(Number(wire) / 1024) }]);
  }
  for (const p of kids(server.pid!).reverse()) try { process.kill(p, "SIGTERM"); } catch { /* gone */ }
}
rmSync(dir, { recursive: true, force: true });
process.exit();

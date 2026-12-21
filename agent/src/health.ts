import { readdirSync, statfsSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { monitorEventLoopDelay } from "node:perf_hooks";
import { freemem, loadavg, totalmem } from "node:os";
import { config } from "./config.js";
import { all, get, run } from "./db.js";
import { backupStatus } from "./backups.js";
import { googleStatus } from "./reminders.js";
import { jobHealth } from "./scheduler.js";

/**
 * How the server itself is doing, for the System section under Activity. Sizes, times and job names only: no email,
 * no amounts, no keys. Everything is read on demand, so watching costs nothing while the page is closed.
 */

const delay = monitorEventLoopDelay({ resolution: 50 });
delay.enable();
const timings: number[] = [];
/** The server reports how long each API answer took. The last 200 are kept. */
export function noteRequest(ms: number) { timings.push(ms); if (timings.length > 200) timings.shift(); }

const mb = (bytes: number) => Math.round(bytes / 1048576);
const size = (p: string) => { try { return statSync(p).size; } catch { return 0; } };
const folder = (p: string): number => { try { return readdirSync(p, { withFileTypes: true }).reduce((n, e) => n + (e.isDirectory() ? folder(join(p, e.name)) : size(join(p, e.name))), 0); } catch { return 0; } };

export function systemHealth() {
  const dir = dirname(config.dbPath);
  const m = process.memoryUsage();
  const ms = [...timings].sort((a, b) => a - b);
  let diskFreeMb: number | null = null, diskTotalMb: number | null = null;
  try { const s = statfsSync(dir); diskFreeMb = mb(s.bavail * s.bsize); diskTotalMb = mb(s.blocks * s.bsize); } catch { /* not on this platform */ }
  const count = (t: "transactions" | "threads" | "activity" | "notifications") => get<{ n: number }>(`SELECT COUNT(*) AS n FROM ${t}`)!.n;
  return {
    at: new Date().toISOString(),
    uptimeSec: Math.round(process.uptime()),
    memory: { opusMb: mb(m.rss), heapMb: mb(m.heapUsed), serverFreeMb: mb(freemem()), serverTotalMb: mb(totalmem()) },
    load: Math.round(loadavg()[0]! * 100) / 100,
    /** How late timers run, at worst (99th percentile), since start. High means something is hogging the process. */
    lagMs: Number.isFinite(delay.percentile(99)) ? Math.max(0, Math.round(delay.percentile(99) / 1e6 - 50)) : 0,
    api: { answers: ms.length, medianMs: ms.length ? Math.round(ms[Math.floor(ms.length / 2)]!) : null, slowMs: ms.length ? Math.round(ms[Math.floor(ms.length * 0.95)]!) : null },
    disk: { databaseMb: Math.round((size(config.dbPath) + size(`${config.dbPath}-wal`)) / 104857.6) / 10, backupsMb: mb(folder(join(dir, "backups"))), filesMb: mb(folder(join(dir, "files"))), freeMb: diskFreeMb, totalMb: diskTotalMb },
    rows: { transactions: count("transactions"), mail: count("threads"), activity: count("activity"), notifications: count("notifications") },
    jobs: jobHealth(),
    google: googleStatus().status,
    banks: all<{ institution: string; last_sync: string | null; error: string | null }>("SELECT institution, last_sync, error FROM bank_items").map((b) => ({ name: b.institution, lastSync: b.last_sync, ok: !b.error })),
    backup: { lastAt: backupStatus().lastAt, count: backupStatus().count },
  };
}

/** Old log lines go after this long. Money, mail, clients, notes and files are never touched by this. */
export const KEEP_LOG_DAYS = 180;
export function pruneLogs(now = new Date()): number {
  const before = (days: number) => new Date(now.getTime() - days * 86_400_000).toISOString();
  let n = Number(run("DELETE FROM activity WHERE ts < ?", before(KEEP_LOG_DAYS)).changes);
  n += Number(run("DELETE FROM captures WHERE ts < ?", before(KEEP_LOG_DAYS)).changes);
  // One marker per thread already mentioned in a brief. A thread is only ever checked for 30 days.
  n += Number(run("DELETE FROM kv WHERE key LIKE 'followed:%' AND value < ?", before(60)).changes);
  return n;
}

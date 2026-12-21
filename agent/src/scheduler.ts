/**
 * Every background job runs through here, so they share four rules a small server needs:
 *  - a job never overlaps itself, and only one heavy job (mail, bank, backup, a model call) runs at a time;
 *  - a job that fails waits longer each time before trying again, up to an hour;
 *  - each job's last run, last success and last error are remembered for the health view;
 *  - shutting down stops new work and gives running work a moment to finish.
 * In-process timers only: no queue service, no worker, nothing extra running.
 */

export interface JobSpec {
  name: string;
  /** What it does, in words you would recognise. */
  label: string;
  everyMs: number;
  /** How long after start-up the first run waits. */
  firstMs?: number;
  /** Heavy jobs queue behind each other. Light ones (a due reminder) never wait. */
  heavy?: boolean;
  /** Longest wait after repeated failures. Defaults to an hour. */
  maxWaitMs?: number;
  run: () => Promise<unknown> | unknown;
}

export interface JobHealth {
  name: string; label: string; everyMin: number; running: boolean; runs: number; failures: number;
  /** Failures in a row right now. Zero means the last run worked. */
  failing: number;
  lastStart: string | null; lastOk: string | null; lastError: string | null; lastMs: number | null; next: string | null;
}

interface Entry { spec: JobSpec; health: JobHealth; timer: ReturnType<typeof setTimeout> | null }

const jobs = new Map<string, Entry>();
const running = new Set<Promise<void>>();
let stopping = false;
let heavyLine: Promise<void> = Promise.resolve();

/** Only the kind of problem is kept: an error message can quote an email or an account. */
const short = (e: unknown) => (e instanceof Error ? e.message : String(e)).replace(/[\u0000-\u001f]+/g, " ").replace(/[^\s@]+@[^\s@]+/g, "[address]").slice(0, 160);

export const backoff = (everyMs: number, failing: number, maxMs = 3_600_000) => (failing === 0 ? everyMs : Math.max(everyMs, Math.min(maxMs, everyMs * 2 ** Math.min(failing, 10))));

async function execute(e: Entry) {
  const h = e.health;
  h.running = true;
  const t = Date.now();
  h.lastStart = new Date(t).toISOString();
  h.runs += 1;
  try {
    await e.spec.run();
    h.lastOk = new Date().toISOString(); h.lastError = null; h.failing = 0;
  } catch (err) {
    h.failures += 1; h.failing += 1; h.lastError = short(err);
    console.warn(`[${e.spec.name}] failed (${h.failing} in a row):`, h.lastError);
  } finally { h.lastMs = Date.now() - t; h.running = false; }
}

/** Runs a job now. A second call while it is running does nothing: the run already under way covers it. */
function start(e: Entry): Promise<void> {
  if (stopping || e.health.running) return Promise.resolve();
  const p = e.spec.heavy
    ? (heavyLine = heavyLine.then(() => (stopping ? undefined : execute(e))))
    : execute(e);
  running.add(p);
  return p.finally(() => running.delete(p));
}

function arm(e: Entry, wait: number) {
  if (stopping) return;
  e.health.next = new Date(Date.now() + wait).toISOString();
  e.timer = setTimeout(() => {
    e.timer = null;
    void start(e).then(() => arm(e, backoff(e.spec.everyMs, e.health.failing, e.spec.maxWaitMs)));
  }, wait);
}

export function addJob(spec: JobSpec) {
  const old = jobs.get(spec.name);
  if (old?.timer) clearTimeout(old.timer);
  const e: Entry = { spec, timer: null, health: { name: spec.name, label: spec.label, everyMin: Math.round((spec.everyMs / 60_000) * 10) / 10, running: false, runs: 0, failures: 0, failing: 0, lastStart: null, lastOk: null, lastError: null, lastMs: null, next: null } };
  jobs.set(spec.name, e);
  arm(e, spec.firstMs ?? spec.everyMs);
}

export const jobHealth = (): JobHealth[] => [...jobs.values()].map((e) => ({ ...e.health }));

/** Stops starting anything new and waits (up to `graceMs`) for what is running. True when everything finished. */
export async function stopJobs(graceMs = 8_000): Promise<boolean> {
  stopping = true;
  for (const e of jobs.values()) { if (e.timer) clearTimeout(e.timer); e.timer = null; e.health.next = null; }
  let late: ReturnType<typeof setTimeout> | undefined;
  const done = await Promise.race([
    Promise.allSettled([...running]).then(() => true),
    new Promise<boolean>((r) => { late = setTimeout(() => r(false), graceMs); }),
  ]);
  clearTimeout(late);
  return done;
}

/** For tests: forget everything. */
export function resetJobs() { for (const e of jobs.values()) if (e.timer) clearTimeout(e.timer); jobs.clear(); running.clear(); stopping = false; heavyLine = Promise.resolve(); }

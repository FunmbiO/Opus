import { all, kvGet, kvSet, logActivity } from "./db.js";
import { config } from "./config.js";
import { monthKey, monthRange } from "./cost.js";

/**
 * Which model does which job. Two tiers: a fast, cheap one for sorting and reading (mail triage, card categories, money
 * alerts, paystub figures, quick capture) and a stronger one for planning and writing (Ask, drafts, inquiries, cancellations,
 * the subscription scan). Every job has a default tier; you can move a job to the other tier from the dashboard and see what
 * each one costs and how long it takes. The two model names themselves come from the TRIAGE_MODEL and DRAFT_MODEL settings.
 */

export type Tier = "fast" | "strong";

export const JOBS: Record<string, { tier: Tier; label: string; scan?: boolean }> = {
  triage: { tier: "fast", label: "Sorting new mail" },
  categorize: { tier: "fast", label: "Naming card vendors" },
  moneytriage: { tier: "fast", label: "Judging money alerts" },
  paystubs: { tier: "fast", label: "Reading paystubs" },
  capture: { tier: "fast", label: "Quick capture" },
  ask: { tier: "strong", label: "Ask" },
  draft: { tier: "strong", label: "Reply drafts" },
  inquiry: { tier: "strong", label: "Client inquiries" },
  cancel: { tier: "strong", label: "Cancellation emails" },
  subs: { tier: "strong", label: "Subscription scan", scan: true },
};

const known = (job: string) => Object.hasOwn(JOBS, job);   // not `in`: that would accept "__proto__" and "constructor"
export const isTier = (v: unknown): v is Tier => v === "fast" || v === "strong";

const overrides = (): Record<string, Tier> => {
  try {
    const raw = JSON.parse(kvGet("router") ?? "{}") as Record<string, unknown>;
    return Object.fromEntries(Object.entries(raw).filter(([j, t]) => known(j) && isTier(t))) as Record<string, Tier>;
  } catch { return {}; }
};

export const tierFor = (job: string): Tier => (known(job) ? overrides()[job] ?? JOBS[job]!.tier : "strong");   // an unknown job gets the careful model

/** The model name for a tier. */
export const modelOfTier = (t: Tier): string => (t === "fast" ? config.models.triage : config.models.draft);
export const modelFor = (job: string): string => (known(job) && JOBS[job]!.scan && tierFor(job) === "strong" ? config.models.scan : modelOfTier(tierFor(job)));

export class RouterError extends Error {}

/** Moves one job to a tier. Choosing the job's own default removes the override. */
export function setTier(job: string, tier: unknown) {
  if (!known(job)) throw new RouterError("That is not one of Opus's jobs.");
  if (!isTier(tier)) throw new RouterError("Pick fast or strong.");
  const next = overrides();
  if (tier === JOBS[job]!.tier) delete next[job]; else next[job] = tier;
  kvSet("router", JSON.stringify(next));
  logActivity({ kind: "system", job: "router", summary: `You set ${JOBS[job]!.label} to the ${tier} model${tier === JOBS[job]!.tier ? " (its default)" : ""}` });
}

export interface JobStat { job: string; label: string; tier: Tier; model: string; changed: boolean; calls: number; avgMs: number | null; slowestMs: number | null; inTokens: number; outTokens: number; costUsd: number }

/** What each job used this month. Latency is only counted for calls that were timed. */
export function routerStats(now = new Date()): { fast: string; strong: string; jobs: JobStat[]; totalUsd: number } {
  const rows = all<{ job: string; calls: number; timed: number; ms: number; maxms: number; i: number; o: number; usd: number }>(
    `SELECT job, COUNT(*) AS calls, SUM(CASE WHEN ms > 0 THEN 1 ELSE 0 END) AS timed, COALESCE(SUM(ms), 0) AS ms, COALESCE(MAX(ms), 0) AS maxms,
            COALESCE(SUM(input_tokens), 0) AS i, COALESCE(SUM(output_tokens), 0) AS o, COALESCE(SUM(cost_usd), 0) AS usd
     FROM activity WHERE kind = 'model' AND ts >= ? AND ts < ? GROUP BY job`, ...monthRange(monthKey(now)));
  const by = new Map(rows.map((r) => [r.job, r]));
  const jobs: JobStat[] = Object.entries(JOBS).map(([job, d]) => {
    const r = by.get(job);
    return { job, label: d.label, tier: tierFor(job), model: modelFor(job), changed: tierFor(job) !== d.tier,
      calls: r?.calls ?? 0, avgMs: r && r.timed > 0 ? Math.round(r.ms / r.timed) : null, slowestMs: r && r.maxms > 0 ? r.maxms : null,
      inTokens: r?.i ?? 0, outTokens: r?.o ?? 0, costUsd: Math.round((r?.usd ?? 0) * 10_000) / 10_000 };
  });
  // Jobs that called a model but are not in the table above (so nothing is hidden).
  for (const r of rows) if (!known(r.job)) jobs.push({ job: r.job, label: r.job, tier: "strong", model: "other", changed: false, calls: r.calls, avgMs: r.timed > 0 ? Math.round(r.ms / r.timed) : null, slowestMs: r.maxms > 0 ? r.maxms : null, inTokens: r.i, outTokens: r.o, costUsd: Math.round(r.usd * 10_000) / 10_000 });
  return { fast: config.models.triage, strong: config.models.draft, jobs, totalUsd: Math.round(rows.reduce((n, r) => n + r.usd, 0) * 100) / 100 };
}

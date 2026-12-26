import { kvGet, kvSet, logActivity } from "./db.js";
import { GROUPS, groupOf, isFinal, type ActionKind, type Group } from "./actions.js";

/**
 * When you ask Opus for a change in your own words, it does it. You can tell it to wait for your tap instead, one part of
 * Opus at a time. Two things always wait: a change that can't be taken back, and any change asked for in an answer where
 * Opus read something from outside first (an email, a file, a web page), because those can carry text that tries to give
 * Opus orders. Anything it did can be taken back with Undo.
 */

export type AutoApply = Record<Group, boolean>;
export const AUTO_DEFAULT: AutoApply = { hours: true, budget: true, reminders: true, calendar: true, clients: true, settings: true };
const KEY = "straight_away";

export function normaliseAuto(raw: unknown, base: AutoApply = AUTO_DEFAULT): AutoApply {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = { ...base };
  for (const g of GROUPS) if (typeof r[g] === "boolean") out[g] = r[g] as boolean;
  return out;
}
/** Settings from before there were groups. Reminders and calendar were on unless you switched them off, so only that choice of yours is kept. */
function before(): AutoApply {
  try {
    const o = JSON.parse(kvGet("auto_apply") ?? "{}") as Record<string, unknown> | null;
    return { ...AUTO_DEFAULT, ...(o?.reminder === false ? { reminders: false } : {}), ...(o?.calendar_event === false ? { calendar: false } : {}) };
  } catch { return { ...AUTO_DEFAULT }; }
}
export function getAuto(): AutoApply {
  const saved = kvGet(KEY);
  if (!saved) return before();
  try { return normaliseAuto(JSON.parse(saved)); } catch { return { ...AUTO_DEFAULT }; }
}
export const isAuto = (kind: ActionKind) => !isFinal(kind) && getAuto()[groupOf(kind)];
export function setAuto(raw: unknown): AutoApply {
  const next = normaliseAuto(raw, getAuto());
  kvSet(KEY, JSON.stringify(next));
  const wait = GROUPS.filter((g) => !next[g]);
  logActivity({ kind: "system", job: "approvals", summary: `You changed what Opus does straight away: ${wait.length ? `${wait.join(", ")} wait for your tap` : "everything you ask for"}` });
  return next;
}

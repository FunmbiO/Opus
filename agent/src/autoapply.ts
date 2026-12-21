import { kvGet, kvSet, logActivity } from "./db.js";
import { ACTION_KINDS, type ActionKind } from "./actions.js";

/**
 * Which changes Opus does straight away when you ask for them in your own words, and which wait for your tap.
 * Straight away only applies when Opus has not read anything from outside during that answer (an email, a file, a web
 * page, your card shop names or calendar titles), because those can carry text that tries to give Opus orders.
 * Anything it did can be taken back with Undo.
 */

export type AutoApply = Record<ActionKind, boolean>;
export const AUTO_DEFAULT: AutoApply = { reminder: true, calendar_event: true, budget_move: false, budget_set: false, budget_add: false, automation: false };

export function normaliseAuto(raw: unknown): AutoApply {
  const r = (raw && typeof raw === "object" ? raw : {}) as Record<string, unknown>;
  const out = { ...AUTO_DEFAULT };
  for (const k of ACTION_KINDS) if (typeof r[k] === "boolean") out[k] = r[k] as boolean;
  return out;
}
export function getAuto(): AutoApply { try { return normaliseAuto(JSON.parse(kvGet("auto_apply") ?? "{}")); } catch { return { ...AUTO_DEFAULT }; } }
export const isAuto = (kind: ActionKind) => getAuto()[kind];
export function setAuto(raw: unknown): AutoApply {
  const next = normaliseAuto(raw);
  kvSet("auto_apply", JSON.stringify(next));
  const on = ACTION_KINDS.filter((k) => next[k]);
  logActivity({ kind: "system", job: "approvals", summary: `You changed what Opus does straight away: ${on.length ? on.join(", ") : "nothing, everything waits for your tap"}` });
  return next;
}

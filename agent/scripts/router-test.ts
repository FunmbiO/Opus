// The model router. Run: npm run test:router
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-router-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { all, logActivity, run } = await import("../src/db.js");
const { config } = await import("../src/config.js");
const r = await import("../src/router.js");
const { timed } = await import("../src/llm.js");
const { runAgent } = await import("../src/agent.js");
type LLM = import("../src/llm.js").LLM;

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
console.log("Model router");

{
  config.models.triage = "fast-model"; config.models.draft = "strong-model"; config.models.scan = "scan-model";
  for (const j of ["triage", "categorize", "moneytriage", "paystubs", "capture"]) assert.equal(r.modelFor(j), "fast-model", j);
  for (const j of ["ask", "draft", "inquiry", "cancel"]) assert.equal(r.modelFor(j), "strong-model", j);
  assert.equal(r.modelFor("subs"), "scan-model", "the scan keeps its own setting");
  assert.equal(r.modelFor("something-new"), "strong-model", "an unknown job gets the careful model");
  ok("sorting and reading use the fast model, writing and planning the strong one, unknown jobs the strong one");
}
{
  r.setTier("ask", "fast");
  assert.equal(r.modelFor("ask"), "fast-model"); assert.equal(r.tierFor("ask"), "fast");
  assert.equal(r.routerStats().jobs.find((j) => j.job === "ask")!.changed, true);
  r.setTier("capture", "strong"); assert.equal(r.modelFor("capture"), "strong-model");
  r.setTier("subs", "fast"); assert.equal(r.modelFor("subs"), "fast-model", "moving the scan to fast uses the fast model");
  r.setTier("ask", "strong");   // back to its default
  assert.equal(r.routerStats().jobs.find((j) => j.job === "ask")!.changed, false);
  assert.throws(() => r.setTier("ask", "turbo"), /fast or strong/);
  assert.throws(() => r.setTier("rm -rf", "fast"), /not one of/);
  assert.throws(() => r.setTier("__proto__", "fast"), /not one of/);
  run("INSERT OR REPLACE INTO kv (key, value) VALUES ('router', ?)", JSON.stringify({ ask: "gpt", ghost: "fast", draft: "fast" }));
  assert.equal(r.tierFor("ask"), "strong", "a bad saved value is ignored");
  assert.equal(r.tierFor("draft"), "fast", "a good one beside it still counts");
  run("INSERT OR REPLACE INTO kv (key, value) VALUES ('router', 'not json')");
  assert.equal(r.tierFor("draft"), "strong");
  run("DELETE FROM kv WHERE key = 'router'");
  ok("you can move a job to the other tier, a bad choice is refused, and damaged settings fall back to the defaults");
}
{
  run("DELETE FROM activity");
  logActivity({ kind: "model", job: "ask", summary: "c", model: "strong-model", inputTokens: 1000, outputTokens: 200, costUsd: 0.01, ms: 2000 });
  logActivity({ kind: "model", job: "ask", summary: "c", model: "strong-model", inputTokens: 500, outputTokens: 100, costUsd: 0.005, ms: 4000 });
  logActivity({ kind: "model", job: "ask", summary: "c", model: "strong-model", inputTokens: 1, outputTokens: 1, costUsd: 0 });          // an old call with no timing
  logActivity({ kind: "model", job: "triage", summary: "c", model: "fast-model", inputTokens: 300, outputTokens: 40, costUsd: 0.001, ms: 600 });
  logActivity({ kind: "model", job: "mystery", summary: "c", model: "x", costUsd: 0.5, ms: 10 });
  logActivity({ kind: "tool", job: "ask", summary: "not a model call", costUsd: 99, ms: 99 });
  const st = r.routerStats();
  const ask = st.jobs.find((j) => j.job === "ask")!, tri = st.jobs.find((j) => j.job === "triage")!;
  assert.equal(ask.calls, 3); assert.equal(ask.avgMs, 3000, "untimed calls are left out of the average");
  assert.equal(ask.slowestMs, 4000); assert.equal(ask.costUsd, 0.015); assert.equal(ask.inTokens, 1501);
  assert.equal(tri.avgMs, 600); assert.equal(st.jobs.find((j) => j.job === "capture")!.avgMs, null, "no calls means no average, not zero");
  assert.ok(st.jobs.some((j) => j.job === "mystery"), "a job outside the table still shows");
  assert.equal(st.totalUsd, 0.52);
  ok("per-job calls, average and slowest latency (timed calls only), tokens and cost are summed for the month");
}
{
  const slow: LLM = { async create() { await new Promise((res) => setTimeout(res, 30)); return { content: [{ type: "text", text: "hi", citations: null }] as never, stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 2 } }; } };
  const res = await timed(slow).create({ model: "m", system: "", tools: [], messages: [], max_tokens: 10 });
  assert.ok(res.ms! >= 25 && res.ms! < 2000);
  run("DELETE FROM activity");
  await runAgent({ job: "capture", model: r.modelFor("capture"), system: "s", tools: [], prompt: "p", mailbox: {} as never, llm: timed(slow), maxTurns: 2 });
  const row = all<{ model: string; ms: number }>("SELECT model, ms FROM activity WHERE kind = 'model'")[0]!;
  assert.equal(row.model, "fast-model"); assert.ok(row.ms >= 25, "the agent records how long each call took");
  ok("every model call is timed and the time is stored with the call");
}
console.log(`\nrouter tests passed (${n} groups)`);

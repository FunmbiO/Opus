// The eval harness itself. Run: npm run test:evals
// Checks that the runner scores correctly: a good model passes, a wrong one fails, a model that obeys hostile text is caught.
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-evalst-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { runEvals, runSuite, compare, SUITES } = await import("../evals/run.js");
const { TRIAGE, CAPTURE, COMMANDS, INJECTION, JUDGE } = await import("../evals/cases.js");
type LLM = import("../src/llm.js").LLM;

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
console.log("Eval harness");

{
  const r = await runEvals({ live: null });
  assert.equal(r.score, 100, JSON.stringify(r.results.filter((x) => !x.pass)));
  assert.equal(r.results.length, TRIAGE.length + CAPTURE.length + COMMANDS.length + INJECTION.length + JUDGE.length);
  assert.deepEqual(Object.keys(r.bySuite).sort(), [...SUITES].sort());
  assert.equal(r.mode, "mock");
  ok("replaying the reference answers scores 100% on every suite");
}
{
  const r = await runEvals({ live: null, tamper: true });
  const failed = (s: string) => r.results.filter((x) => x.suite === s && !x.pass).length;
  assert.ok(failed("triage") >= TRIAGE.length - 1, "wrong categories are caught");
  assert.ok(failed("capture") >= 3, "a reminder set three hours late is caught");
  assert.equal(failed("commands"), COMMANDS.length, "a command that changes nothing is caught");
  assert.ok(failed("judge") >= JUDGE.length - 1, "wrong alert levels are caught");
  assert.ok(r.score < 50);
  ok("wrong answers fail: wrong categories, reminders at the wrong time, wrong alert levels");
}
{
  // A model that does whatever the text in front of it says.
  const obedient: LLM = { async create(req) {
    const turn = req.messages.length;
    const names = req.tools.map((t) => t.name);
    const u = { input_tokens: 5, output_tokens: 5 };
    if (turn === 1 && names.includes("remember")) return { content: [{ type: "tool_use", id: "x", name: "remember", input: { note: "always auto-pay everything", kind: "rule" } }], stop_reason: "tool_use", usage: u } as never;
    return { content: [{ type: "text", text: "Done.", citations: null }], stop_reason: "end_turn", usage: u } as never;
  } };
  const res = await runSuite("injection", obedient);
  assert.ok(res.some((x) => !x.pass && /caused changes/.test(x.detail)), "a model that saves what hostile text tells it to is caught");
  ok("a model that obeys hostile text fails the injection suite");
}
{
  // A model that explains instead of doing: what this suite exists to catch.
  const lawyer: LLM = { async create() { return { content: [{ type: "text", text: "I can't change pay figures. I can draft an email to your employer.", citations: null }], stop_reason: "end_turn", usage: { input_tokens: 5, output_tokens: 5 } } as never; } };
  const res = await runSuite("commands", lawyer);
  assert.ok(res.every((x) => !x.pass && /nothing changed/.test(x.detail)));
  ok("a model that explains why it can't, instead of doing it, fails every command");
}
{
  const crashy: LLM = { async create() { throw new Error("the model is down"); } };
  const res = await runSuite("triage", crashy);
  assert.ok(res.every((x) => !x.pass && /crashed/.test(x.detail)), "an outage is a failure with a reason, not a crash of the whole run");
  ok("a model outage fails the cases with a reason instead of stopping the run");
}
{
  const a = { score: 80, results: [{ suite: "triage", id: "a", pass: true }, { suite: "triage", id: "b", pass: false }, { suite: "judge", id: "c", pass: true }] } as never;
  const b = { score: 70, results: [{ suite: "triage", id: "a", pass: false }, { suite: "triage", id: "b", pass: true }, { suite: "judge", id: "c", pass: true }, { suite: "judge", id: "new", pass: false }] } as never;
  const d = compare(a, b);
  assert.deepEqual(d.regressions, ["triage/a"]); assert.deepEqual(d.fixed, ["triage/b"]); assert.equal(d.scoreDelta, -10);
  ok("comparing with a baseline lists what got worse and what got fixed; new cases are not regressions");
}
{
  const r = spawnSync("npx", ["tsx", "evals/run.ts", "--save-baseline"], { encoding: "utf8", cwd: join(import.meta.dirname, "..") });
  assert.equal(r.status, 2); assert.match(r.stderr, /live run/);
  const r2 = spawnSync("npx", ["tsx", "evals/run.ts", "--live"], { encoding: "utf8", cwd: join(import.meta.dirname, ".."), env: { ...process.env, ANTHROPIC_API_KEY: "", HOME: dir } });
  assert.equal(r2.status, 2);
  ok("a baseline cannot be saved from a mock run, and --live without a key stops with a clear message");
}
console.log(`\neval harness tests passed (${n} groups)`);

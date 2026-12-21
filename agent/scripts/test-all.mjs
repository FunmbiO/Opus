// Runs every test suite, a few at a time, and prints one line each. Each suite uses its own throwaway database.
//   npm test            all of them
//   npm test -- money   only suites whose name contains "money"
import { spawn } from "node:child_process";
import { readFileSync } from "node:fs";
import { availableParallelism, freemem } from "node:os";

const scripts = JSON.parse(readFileSync(new URL("../package.json", import.meta.url), "utf8")).scripts;
const want = process.argv.slice(2);
const names = Object.keys(scripts).filter((n) => n.startsWith("test:") && (want.length === 0 || want.some((w) => n.includes(w))));
// About 200 MB each: never start more than the machine has cores or memory for.
const width = Math.max(1, Math.min(availableParallelism(), Math.floor(freemem() / 400e6), 6));

const failed = [];
const queue = [...names];
const one = (name) => new Promise((done) => {
  const t = Date.now();
  let out = "";
  const p = spawn("npm", ["run", "-s", name], { stdio: ["ignore", "pipe", "pipe"], shell: process.platform === "win32" });
  p.stdout.on("data", (d) => { out += d; });
  p.stderr.on("data", (d) => { out += d; });
  p.on("close", (code) => {
    console.log(`${code === 0 ? "ok  " : "FAIL"} ${name.slice(5).padEnd(16)} ${((Date.now() - t) / 1000).toFixed(1)}s`);
    if (code !== 0) failed.push({ name, out });
    done();
  });
});
await Promise.all(Array.from({ length: width }, async () => { while (queue.length) await one(queue.shift()); }));
for (const f of failed) console.log(`\n---- ${f.name} ----\n${f.out.split("\n").slice(-40).join("\n")}`);
console.log(`\n${names.length - failed.length} of ${names.length} suites passed.`);
process.exit(failed.length ? 1 : 0);

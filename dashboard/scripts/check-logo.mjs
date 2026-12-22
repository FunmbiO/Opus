// Checks the logo files. Run: npm run check:logo   (from dashboard/)
//   - the generated files match what scripts/make-logo.mjs produces now (nobody hand-edited them, none are stale)
//   - every path coordinate is a real number inside the 0..100 drawing box
//   - every app icon and launch screen exists at exactly the size it claims
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { spawnSync } from "node:child_process";

const root = new URL("..", import.meta.url).pathname;
let n = 0;
const ok = (m) => { n += 1; console.log(`  ok  ${m}`); };

// 1. in sync with the generator
const tmp = mkdtempSync(join(tmpdir(), "opus-logo-"));
const run = spawnSync(process.execPath, [join(root, "scripts/make-logo.mjs")], { env: { ...process.env, OUT_DIR: tmp }, encoding: "utf8" });
assert.equal(run.status, 0, run.stderr);
for (const f of ["public/logo.svg", "public/favicon.svg", "src/components/markPaths.ts", "src/opening/shapes.ts"]) {
  assert.equal(readFileSync(join(tmp, f.replaceAll("/", "-")), "utf8"), readFileSync(join(root, f), "utf8"),
    `${f} does not match make-logo.mjs. Run: node scripts/make-logo.mjs   (and do not edit generated files by hand)`);
}
ok("logo.svg, favicon.svg, markPaths.ts and the opening's shapes match the generator");

// 2. the shapes are sane
const shapes = JSON.parse(readFileSync(join(root, "scripts/mark/shapes.json"), "utf8"));
for (const weight of ["full", "small"]) for (const part of ["snake", "eye", "note", "dot"]) {
  const d = shapes[weight][part];
  assert.ok(/^(M[\d. L-]+Z)+$/.test(d), `${weight} ${part} has unexpected characters`);
  const nums = d.match(/-?\d+(\.\d+)?/g).map(Number);
  assert.ok(nums.length >= 8 && nums.length % 2 === 0, `${weight} ${part} has an odd number of coordinates`);
  assert.ok(nums.every((x) => Number.isFinite(x) && x >= 0 && x <= 100), `${weight} ${part} has a coordinate outside the drawing box`);
}
const { sec, su, path } = shapes.opening;
assert.ok(sec.length === su.length && sec.every((q) => q.length === 4) && path.length === 151, "the opening's slices and path do not line up");
assert.ok(su.every((v, i) => i === 0 || v > su[i - 1]) && su[0] === 0 && su.at(-1) === 1, "the note's slices are out of order");
for (const f of ["public/logo.svg", "public/favicon.svg"]) {
  const svg = readFileSync(join(root, f), "utf8");
  for (const id of ["note", "snake", "eye"]) assert.ok(svg.includes(`id="${id}"`), `${f} is missing the ${id}`);
  assert.ok(!/<script|onload=|javascript:|href=/i.test(svg), `${f} contains something that could run code or load a file`);
}
ok("both weights are valid and stay inside the 0..100 box, the opening's parts line up, and the SVG files are safe and complete");

// 3. icons and launch screens exist at their stated sizes
const size = (f) => {
  assert.ok(existsSync(join(root, "public", f)), `${f} is missing`);
  const b = readFileSync(join(root, "public", f));
  assert.equal(b.toString("latin1", 1, 4), "PNG", `${f} is not a PNG`);
  return [b.readUInt32BE(16), b.readUInt32BE(20)];
};
const want = { "icon-512.png": [512, 512], "icon-192.png": [192, 192], "icon-maskable-512.png": [512, 512], "apple-touch-icon.png": [180, 180],
  "splash/1320x2868.png": [1320, 2868], "splash/1206x2622.png": [1206, 2622], "splash/1290x2796.png": [1290, 2796], "splash/1179x2556.png": [1179, 2556], "splash/1170x2532.png": [1170, 2532],
  "splash/1125x2436.png": [1125, 2436], "splash/828x1792.png": [828, 1792], "splash/750x1334.png": [750, 1334] };
for (const [f, [w, h]] of Object.entries(want)) assert.deepEqual(size(f), [w, h], `${f} should be ${w}x${h}`);
ok(`${Object.keys(want).length} icons and launch screens are the right size`);

// 4. the page points at them
const html = readFileSync(join(root, "index.html"), "utf8");
for (const need of ["/favicon.svg", "/apple-touch-icon.png", ...Object.keys(want).filter((f) => f.startsWith("splash/")).map((f) => "/" + f)]) {
  assert.ok(html.includes(need), `index.html does not reference ${need}`);
}
ok("index.html references the favicon, touch icon and every launch screen");

console.log(`\nlogo check passed (${n} groups)`);

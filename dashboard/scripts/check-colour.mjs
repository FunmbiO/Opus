// Measures the contrast of every text and background pair in src/theme.css, in the bright and the dark theme, and checks
// that every colour the other stylesheets ask for exists. Run: npm run check:colour   (it is also part of every build)
// Small text needs 4.5 to 1. Shapes that carry meaning (chart blocks, the logo) need 3 to 1.
import { readFileSync } from "node:fs";

const read = (f) => readFileSync(new URL(`../src/${f}`, import.meta.url), "utf8").replace(/\/\*[\s\S]*?\*\//g, "");
const theme = read("theme.css"), rest = read("ui.css") + read("styles.css");
const tokens = Object.fromEntries([...theme.matchAll(/--([\w-]+):\s*light-dark\((#[0-9a-f]{6}),\s*(#[0-9a-f]{6})\)/g)].map((m) => [m[1], { bright: m[2], dark: m[3] }]));

const light = (hex) => {
  const [r, g, b] = [1, 3, 5].map((i) => parseInt(hex.slice(i, i + 2), 16) / 255).map((v) => (v <= 0.04045 ? v / 12.92 : ((v + 0.055) / 1.055) ** 2.4));
  return 0.2126 * r + 0.7152 * g + 0.0722 * b;
};
const ratio = (a, b) => { const [hi, lo] = [light(a), light(b)].sort((x, y) => y - x); return (hi + 0.05) / (lo + 0.05); };

const on = (grounds, texts, need = 4.5) => grounds.flatMap((g) => texts.map((t) => [t, g, need]));
const pairs = [
  ...on(["paper", "paper-2"], ["ink", "ink-2", "ink-3", "accent-ink", "code-word", "code-text", "code-num", "green", "bad", "warn"]),
  ...on(["paper-3"], ["ink", "ink-2"]),
  ["on-accent", "accent", 4.5], ["accent-ink", "accent-soft", 4.5], ["on-card", "card", 4.5], ["on-card-btn", "card-btn", 4.5],
  ["on-missing", "missing", 4.5], ["on-added", "added", 4.5], ["green", "green-soft", 4.5], ["ink", "green-soft", 4.5], ["ink", "bad-soft", 4.5], ["bad", "bad-soft", 4.5],
  ["on-green", "green", 4.5], ["on-bad", "bad", 4.5],
  ["card-btn", "card", 3], ["mark-snake", "paper", 3], ["mark-note", "paper", 3], ["mark-snake", "mark-moon", 3],
  ...on(["paper", "paper-2"], ["chart", "chart-low"], 3),
];

const bad = [];
let worst = Infinity;
for (const [text, ground, need] of pairs) for (const mode of ["bright", "dark"]) {
  if (!tokens[text] || !tokens[ground]) { bad.push(`--${tokens[text] ? ground : text} is missing from theme.css`); continue; }
  const r = ratio(tokens[text][mode], tokens[ground][mode]);
  if (need === 4.5) worst = Math.min(worst, r);
  if (r < need) bad.push(`${mode}: --${text} on --${ground} is ${r.toFixed(2)} to 1, needs ${need}`);
}
const own = new Set([...(theme + rest).matchAll(/(--[\w-]+)\s*:/g)].map((m) => m[1]));
for (const [, name] of rest.matchAll(/var\((--[\w-]+)/g)) if (!own.has(name)) bad.push(`${name} is used but never set`);

if (bad.length) { console.error(`Colour check found ${new Set(bad).size} problems:`); for (const b of new Set(bad)) console.error(" - " + b); process.exit(1); }
console.log(`theme.css: ${Object.keys(tokens).length} colours, ${pairs.length} pairs readable in both themes (lowest text contrast ${worst.toFixed(2)} to 1).`);

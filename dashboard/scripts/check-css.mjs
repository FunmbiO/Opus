// Fails the build if a stylesheet has unbalanced braces. An unclosed block can silently swallow every rule after it
// (a browser just treats them as part of the open block), and nothing else notices.
import { readFileSync } from "node:fs";

for (const name of ["theme.css", "ui.css", "styles.css"]) {
  const css = readFileSync(new URL(`../src/${name}`, import.meta.url), "utf8")
    .replace(/\/\*[\s\S]*?\*\//g, "")        // comments
    .replace(/"(?:\\.|[^"\\])*"|'(?:\\.|[^'\\])*'/g, '""'); // strings (and with them, data: URLs)

  let depth = 0, line = 1, opened = 0;
  for (const ch of css) {
    if (ch === "\n") line += 1;
    if (ch === "{") { depth += 1; opened += 1; }
    if (ch === "}") { depth -= 1; if (depth < 0) { console.error(`${name}: an extra "}" near line ${line} (after comment removal)`); process.exit(1); } }
  }
  if (depth !== 0) { console.error(`${name}: ${depth} block${depth === 1 ? " is" : "s are"} never closed.`); process.exit(1); }
  console.log(`${name}: ${opened} blocks, all closed.`);
}

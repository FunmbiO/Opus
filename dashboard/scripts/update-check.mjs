// An Opus left open on a phone must pick up a new version when you come back to it, without losing what you were doing.
//   npm run build && npm run check:update
// Serves the built dashboard, then swaps in a "new version" (the same files with a new entry name) under an open page.
// Needs Playwright installed (a dev tool, not a dependency).
import assert from "node:assert/strict"; import { createServer } from "node:http"; import { existsSync, readFileSync } from "node:fs"; import { createRequire } from "node:module"; import { extname, join } from "node:path"; import { fileURLToPath } from "node:url";
const { chromium } = createRequire(import.meta.url)("playwright");
const DIST = fileURLToPath(new URL("../dist", import.meta.url));
const html = readFileSync(join(DIST, "index.html"), "utf8"), entry = /index-[\w-]+\.js/.exec(html)[0], NEXT = "index-NEWVERSION.js";
const mime = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".woff2": "font/woff2", ".png": "image/png", ".webmanifest": "application/manifest+json" };
let version = "old"; // "stuck" says there is a new version but keeps handing out the old page
const server = createServer((req, res) => {
  const path = new URL(req.url, "http://x").pathname;
  const send = (body, type) => { res.writeHead(200, { "content-type": type, "cache-control": "no-cache" }); res.end(body); };
  if (path === "/" || path === "/index.html") return send(version === "new" || (version === "stuck" && path === "/index.html") ? html.replace(entry, NEXT) : html, "text/html");
  const file = join(DIST, path.replace(NEXT, entry));
  if (path.startsWith("/api/")) return send(html, "text/html"); // no agent here: the page shows its sample data
  if (!existsSync(file)) { res.writeHead(404); return res.end(); }
  send(readFileSync(file), mime[extname(file)] ?? "application/octet-stream");
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const url = `http://127.0.0.1:${server.address().port}/`, b = await chromium.launch();
const open = async () => {
  version = "old";
  const p = await (await b.newContext({ viewport: { width: 440, height: 956 }, hasTouch: true, isMobile: true })).newPage(); p.setDefaultTimeout(8000);
  await p.addInitScript(() => localStorage.setItem("opus-opening", "seen")); // the short opening
  p.loads = 0; p.on("load", () => p.loads++);
  await p.goto(url); await p.waitForSelector(".tabbar"); await p.waitForFunction(() => navigator.serviceWorker.controller); await p.waitForFunction(() => !document.querySelector(".opening"));
  return p;
};
const back = (p) => p.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); });
const runs = (p) => p.evaluate(() => document.querySelector('script[type="module"]').src.split("/").pop());
try {
  let p = await open(); await back(p); await p.waitForTimeout(800); assert.equal(p.loads, 1, "nothing changed, so nothing reloads");
  version = "new"; await p.waitForTimeout(2100); await back(p); await p.waitForFunction((n) => document.querySelector('script[type="module"]')?.src.includes(n), NEXT);
  assert.equal(await runs(p), NEXT); console.log("  ok  coming back after an update loads the new version by itself");

  p = await open(); await p.locator(".tabbar button", { hasText: "Ask" }).click(); await p.locator(".composer textarea, .composer input:not([type=file])").first().fill("half a thought");
  version = "new"; await back(p); await p.locator(".banner", { hasText: "Opus was updated" }).waitFor();
  assert.equal(p.loads, 1, "typed words must not be thrown away"); assert.equal(await p.locator(".composer textarea, .composer input:not([type=file])").first().inputValue(), "half a thought");
  await p.locator(".banner button", { hasText: "Load it" }).click(); await p.waitForFunction((n) => document.querySelector('script[type="module"]')?.src.includes(n), NEXT);
  console.log("  ok  half-typed words are kept, and the new version is offered instead");

  p = await open(); version = "stuck"; for (let k = 0; k < 3; k++) { await back(p); await p.waitForTimeout(2300); }
  assert.equal(p.loads, 2, `a stuck server must cause one reload at most, saw ${p.loads - 1}`); console.log("  ok  a server stuck on an old page never causes a reload loop");
  console.log("update check passed");
} finally { await b.close(); server.close(); }

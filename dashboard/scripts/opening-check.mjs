// Checks the opening animation in a real browser. Run: npm run check:opening   (builds the demo first)
//   - a new device gets the whole film, after that the short one, and both end by handing over the app
//   - a tap or a key skips it, the tap does not press what is underneath, and the tap that opened Opus does not count
//   - "reduce motion" shows one still picture, and a browser with no canvas or no memory still gets into the app
//   - while Opus is loading, the light waits exactly where the launch screens have it
//   - it draws something at every moment, fits the screen, and comes back from search
// Needs Playwright installed (a dev tool, not a dependency). Exits 1 if anything fails.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import { existsSync, readFileSync } from "node:fs";
import { extname, join } from "node:path";
import { createRequire } from "node:module";
import { createServer as createVite } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");

const dist = new URL("../dist-demo", import.meta.url).pathname;
if (!existsSync(dist)) { console.error("dist-demo is missing. Run: npm run build:demo"); process.exit(1); }
const vite = await createVite({ root: new URL("..", import.meta.url).pathname, server: { middlewareMode: true }, appType: "custom", logLevel: "error" });
const { LENGTH, lightAtRest, shortAt } = await vite.ssrLoadModule("/src/opening/film.ts");
await vite.close();

const MIME = { ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".webmanifest": "application/manifest+json", ".woff2": "font/woff2" };
let slow = false; // holds back the sample data, so the page stays in its loading state
const server = createServer(async (req, res) => {
  const p = new URL(req.url, "http://x").pathname, f = join(dist, p === "/" ? "index.html" : p);
  if (slow && /\/demo-[\w-]+\.js$/.test(p)) await new Promise((r) => setTimeout(r, 2000));
  if (!existsSync(f)) { res.writeHead(404).end(); return; }
  res.writeHead(200, { "content-type": MIME[extname(f)] ?? "application/octet-stream" }).end(readFileSync(f));
}).listen(0, "127.0.0.1");
await new Promise((r) => server.once("listening", r));
const url = `http://127.0.0.1:${server.address().port}/`;
const browser = await chromium.launch();
let n = 0;
const ok = (m) => { n += 1; console.log(`  ok  ${m}`); };

/** A phone, with what it remembers, and a list of anything that went wrong on the page. */
async function phone({ seen = false, motion = "no-preference", size = { width: 440, height: 956 }, before } = {}) {
  const c = await browser.newContext({ viewport: size, hasTouch: true, isMobile: size.width < 900, reducedMotion: motion, serviceWorkers: "block" });
  if (seen) await c.addInitScript(() => localStorage.setItem("opus-opening", "seen"));
  if (before) await c.addInitScript(before);
  const page = await c.newPage(), wrong = [];
  page.on("pageerror", (e) => wrong.push(e.message));
  page.on("console", (m) => m.type() === "error" && wrong.push(m.text()));
  await page.goto(url);
  return { page, wrong, close: () => c.close() };
}
const film = (page) => page.locator(".opening[data-film]");
const gone = (page, ms) => page.waitForFunction(() => !document.querySelector(".opening"), null, { timeout: ms });

const tests = [
  async () => {
    assert.ok(LENGTH.full > 9 && LENGTH.full < 12 && LENGTH.short < 4, "the lengths changed");
    let last = -1;
    for (let s = 0; s <= LENGTH.short + 0.01; s += 0.05) { const t = shortAt(s); assert.ok(t > last || t === LENGTH.full, `the short version runs backwards at ${s}`); last = t; }
    assert.equal(shortAt(LENGTH.short), LENGTH.full);
    ok("the short version always moves forward and ends on the same last frame");
  },
  async () => {
    const { page, wrong, close } = await phone();
    await film(page).waitFor();
    const start = Date.now();
    assert.equal(await film(page).getAttribute("data-film"), "full");
    const ink = () => page.evaluate(() => {
      const cv = document.querySelector(".opening canvas"), d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
      let lit = 0; for (let i = 0; i < d.length; i += 64) if (d[i] > 120) lit++;
      return lit;
    });
    for (let i = 0; i < 12; i++) { assert.ok((await ink()) > 3, "a frame came out empty"); await page.waitForTimeout(700); }
    await gone(page, 9000);
    const took = (Date.now() - start) / 1000;
    assert.ok(took > LENGTH.full - 0.5, `it ended after ${took}s`);
    assert.equal(await page.evaluate(() => localStorage.getItem("opus-opening")), "seen");
    await page.reload(); await film(page).waitFor();
    assert.equal(await film(page).getAttribute("data-film"), "short");
    await gone(page, 9000);
    assert.deepEqual(wrong, []);
    await close();
    ok("a new device gets the whole film, the next visit gets the short one, and every sampled frame has something in it");
  },
  async () => {
    const { page, wrong, close } = await phone();
    await film(page).waitFor();
    await page.evaluate(() => document.querySelector(".opening[data-film]").click());
    assert.equal(await page.locator(".opening.leaving").count(), 0, "the tap that opened Opus skipped the film");
    await page.waitForTimeout(600);
    const tab = page.locator(".tabbar button, nav button").filter({ visible: true }).nth(1), box = await tab.boundingBox();
    await page.touchscreen.tap(box.x + box.width / 2, box.y + box.height / 2);
    await gone(page, 2500);
    assert.ok(await page.locator("h1").first().isVisible());
    assert.match(await page.locator('[aria-current="page"]').filter({ visible: true }).first().innerText(), /Today/, "the skipping tap also pressed the button underneath");
    await page.reload(); await film(page).waitFor(); await page.waitForTimeout(500);
    await page.keyboard.press("Escape");
    await gone(page, 2500);
    assert.deepEqual(wrong, []);
    await close();
    ok("a tap or a key skips it, without pressing what is underneath");
  },
  async () => {
    const { page, wrong, close } = await phone({ motion: "reduce" });
    await film(page).waitFor();
    assert.equal(await film(page).getAttribute("data-film"), "still");
    await gone(page, 3500);
    assert.deepEqual(wrong, []);
    await close();
    ok('"reduce motion" shows one still picture and moves on');
  },
  async () => {
    const none = await phone({ before: () => { HTMLCanvasElement.prototype.getContext = () => null; } });
    await gone(none.page, 6000);
    assert.ok(await none.page.locator("h1").first().isVisible());
    await none.close();
    const forgetful = await phone({ before: () => { Object.defineProperty(window, "localStorage", { get() { throw new Error("blocked"); } }); } });
    await film(forgetful.page).waitFor();
    assert.equal(await film(forgetful.page).getAttribute("data-film"), "short");
    await gone(forgetful.page, 9000);
    await forgetful.close();
    ok("no canvas, or a browser that won't remember, never keeps you out");
  },
  async () => {
    const { page, wrong, close } = await phone({ seen: true, size: { width: 1280, height: 800 } });
    await gone(page, 9000);
    await page.keyboard.press("Control+k");
    await page.keyboard.type("opening");
    await page.keyboard.press("Enter");
    await film(page).waitFor();
    assert.equal(await film(page).getAttribute("data-film"), "full");
    const fits = await page.evaluate(() => { const r = document.querySelector(".opening canvas").getBoundingClientRect(); return [r.left === 0 && r.width > innerWidth - 20, r.height, document.documentElement.scrollWidth <= innerWidth]; });
    assert.deepEqual(fits, [true, 800, true]);
    await page.mouse.move(600, 400); await page.mouse.wheel(0, 900); await page.waitForTimeout(300);
    assert.equal(await page.evaluate(() => scrollY), 0, "the page scrolls behind the film");
    assert.deepEqual(wrong, []);
    await close();
    ok('search "Play the opening again" plays the whole film, filling a desktop window, and the page behind holds still');
  },
];
try {
  await Promise.all(tests.map((t) => t()));
  // On its own: it slows the server down.
  slow = true;
  for (const size of [{ width: 440, height: 956 }, { width: 375, height: 667 }]) {
    const { page, close } = await phone({ size });
    await page.locator(".opening.waiting").waitFor();
    const at = await page.evaluate(() => {
      const cv = document.querySelector(".opening.waiting canvas"), k = cv.width / cv.clientWidth, d = cv.getContext("2d").getImageData(0, 0, cv.width, cv.height).data;
      let x = 0, y = 0, c = 0;
      for (let i = 0; i < d.length; i += 4) if (d[i] > 140) { const p = i / 4; x += p % cv.width; y += Math.floor(p / cv.width); c++; }
      return { x: (x / c + 0.5) / k, y: (y / c + 0.5) / k, r: Math.sqrt(c / Math.PI) / k };
    });
    const want = lightAtRest(size.width, size.height);
    for (const k of ["x", "y", "r"]) assert.ok(Math.abs(at[k] - want[k]) < 0.6, `the waiting light is off by ${at[k] - want[k]} (${k}) at ${size.width}px`);
    await film(page).waitFor();
    await close();
  }
  ok("while it loads, the light waits where the launch screens have it, then the film starts");
  console.log(`\nopening check passed (${n} groups)`);
} catch (e) { console.error(e); process.exitCode = 1; }
await browser.close();
server.close();

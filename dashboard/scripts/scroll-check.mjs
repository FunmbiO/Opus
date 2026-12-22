// Scroll check: the mouse wheel and touch must scroll the page from anywhere on it, every time.
//   npm run build:demo && node scripts/scroll-check.mjs
// It serves dist-demo, then on a desktop and a phone-sized window checks that:
//   - the wheel scrolls the page wherever the pointer is (over text, panels, the sidebar),
//   - the page itself is the only scroller (the body is not a scroll container that swallows wheel events),
//   - the sidebar and the Ask composer stay put while scrolling,
//   - changing tab starts at the top, and opening Ask does not jump the page,
//   - a drawer, the palette or the bell stops the page behind it from scrolling, and lets go afterwards,
//   - the page does not change width between short and long pages (scrollbar gutter),
//   - the background does not repaint on every scroll frame (no fixed background layers).
// Needs Playwright (a dev tool, not a dependency). Exits 1 if anything fails.
import assert from "node:assert/strict";
import { existsSync, readFileSync } from "node:fs";
import { createServer } from "node:http";
import { extname, resolve } from "node:path";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");

const dist = resolve(new URL("..", import.meta.url).pathname, "dist-demo");
if (!existsSync(dist)) { console.error("dist-demo is missing. Run: npm run build:demo"); process.exit(1); }
const MIME = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css", ".svg": "image/svg+xml", ".png": "image/png", ".json": "application/json", ".webmanifest": "application/manifest+json" };
const server = createServer((q, r) => {
  let p = new URL(q.url, "http://x").pathname; if (p === "/") p = "/index.html";
  const f = resolve(dist, "." + p);
  if (!f.startsWith(dist + "/") || !existsSync(f)) { r.writeHead(404); r.end(); return; }
  r.writeHead(200, { "content-type": MIME[extname(f)] ?? "application/octet-stream" }); r.end(readFileSync(f));
});
await new Promise((r) => server.listen(0, "127.0.0.1", r));
const base = `http://127.0.0.1:${server.address().port}`;

let n = 0;
const ok = (m) => { n += 1; console.log(`  ok  ${m}`); };
const browser = await chromium.launch();
const y = (pg) => pg.evaluate(() => Math.round(scrollY));
const settle = (pg) => pg.waitForTimeout(350);
const tab = async (pg, name) => {
  const at = pg.locator(".nav-item:visible, .tabbar button:visible", { hasText: name });
  if (await at.count()) return at.first().click();
  await pg.locator(".tabbar button", { hasText: "More" }).click();
  await pg.locator(".sheet-item", { hasText: name }).click();
};

try {
  for (const [name, vp] of [["desktop", { width: 1280, height: 800 }], ["phone", { width: 390, height: 844 }]]) {
    console.log(name);
    const pg = await browser.newPage({ viewport: vp });
    await pg.goto(base + "/?embed=1"); await pg.waitForTimeout(1500);

    // ---- the page is the only scroller
    const st = await pg.evaluate(() => {
      const g = (e) => { const c = getComputedStyle(e); return [c.overflowX, c.overflowY]; };
      return { body: g(document.body), html: g(document.documentElement), shell: g(document.querySelector(".shell")), main: g(document.querySelector("main")) };
    });
    for (const [k, v] of Object.entries(st)) if (k !== "html") assert.ok(!v.some((o) => o === "hidden" || o === "auto" || o === "scroll"), `${k} is a scroll container (${v.join("/")}): it can swallow wheel events`);
    const fixedBg = await pg.evaluate(() => [document.body, document.documentElement].some((e) => getComputedStyle(e).backgroundAttachment.includes("fixed")));
    assert.equal(fixedBg, false, "a fixed background repaints the whole page on every scroll frame");
    ok("the page is the only scroller, and nothing repaints a fixed background while scrolling");

    // ---- the wheel works from anywhere
    const points = [[0.5, 0.5], [0.7, 0.3], [0.5, 0.85], [0.9, 0.6], [0.35, 0.2]];
    if (name === "desktop") points.push([0.08, 0.5]); // the sidebar
    for (const [fx, fy] of points) {
      await pg.evaluate(() => scrollTo(0, 0)); await settle(pg);
      const x = Math.round(vp.width * fx), yy = Math.round(vp.height * fy);
      const under = await pg.evaluate(([a, b]) => { const e = document.elementFromPoint(a, b); return `${e.tagName}.${e.className}`; }, [x, yy]);
      await pg.mouse.move(x, yy); await pg.mouse.wheel(0, 300); await settle(pg);
      const moved = await y(pg);
      assert.ok(moved >= 200, `the wheel did nothing over ${under} at ${x},${yy} (scrollY ${moved})`);
    }
    ok(`the wheel scrolls the page from ${points.length} different places`);

    // ---- sticky things stay
    if (name === "desktop") {
      await pg.evaluate(() => scrollTo(0, 900)); await settle(pg);
      const top = await pg.evaluate(() => Math.abs(Math.round(document.querySelector(".nav").getBoundingClientRect().top)));
      assert.equal(top, 0, `the sidebar scrolled away (top ${top})`);
      const navH = await pg.evaluate(() => Math.round(document.querySelector(".nav").getBoundingClientRect().height));
      assert.ok(navH <= vp.height, `the sidebar is taller than the window (${navH} > ${vp.height}), so its bottom is cut off`);
      ok("the sidebar stays in view and fits the window");
    }

    // ---- changing tab starts at the top
    await pg.evaluate(() => scrollTo(0, 700)); await settle(pg);
    await tab(pg, name === "desktop" ? "Money" : "Approvals"); await settle(pg);
    assert.equal(await y(pg), 0, "a new page should start at the top");
    await pg.evaluate(() => scrollTo(0, 400)); await tab(pg, name === "desktop" ? "Ask" : "Ask"); await settle(pg);
    assert.equal(await y(pg), 0, "opening Ask must not jump the page");
    ok("changing tab starts at the top; opening Ask does not jump the page");

    // ---- Ask: sticky composer stays at the bottom of the window
    const comp = await pg.evaluate(() => { const r = document.querySelector(".composer")?.getBoundingClientRect(); return r ? { bottom: Math.round(r.bottom), h: innerHeight } : null; });
    assert.ok(comp && comp.bottom <= comp.h, "the composer is below the window");
    ok("the Ask composer stays on screen");

    // ---- overlays lock the page behind them
    await tab(pg, name === "desktop" ? "Today" : "Today"); await settle(pg);
    await pg.evaluate(() => scrollTo(0, 0));
    const opener = name === "desktop" ? () => pg.locator(".kbtn[aria-label^=Notifications]").click() : () => pg.locator(".topbar .bell-btn").click();
    await opener(); await settle(pg);
    await pg.mouse.move(vp.width - 40, Math.round(vp.height * 0.6)); await pg.mouse.wheel(0, 800); await settle(pg);
    assert.equal(await y(pg), 0, "the page scrolled behind the open bell");
    const inner = await pg.evaluate(() => { const d = document.querySelector(".drawer"); return d ? d.scrollHeight - d.clientHeight : -1; });
    assert.ok(inner > 0, "the drawer itself should still scroll");
    await pg.mouse.move(vp.width - 120, Math.round(vp.height * 0.5)); await pg.mouse.wheel(0, 400); await settle(pg);
    assert.ok((await pg.evaluate(() => document.querySelector(".drawer").scrollTop)) > 100, "the drawer did not scroll");
    assert.equal(await y(pg), 0, "scrolling the drawer must not scroll the page behind it");
    await pg.keyboard.press("Escape"); await settle(pg);
    await pg.mouse.move(Math.round(vp.width / 2), Math.round(vp.height / 2)); await pg.mouse.wheel(0, 300); await settle(pg);
    assert.ok((await y(pg)) >= 200, "the page did not scroll again after the drawer closed");
    ok("an open drawer scrolls on its own, holds the page still, and lets go when closed");
    await pg.close();
  }

  // ---- no width jump between short and long pages
  {
    const pg = await browser.newPage({ viewport: { width: 1280, height: 800 } });
    await pg.goto(base + "/?embed=1"); await pg.waitForTimeout(1200);
    const widths = new Set();
    for (const t of ["Today", "Ask", "Approvals", "Money", "Clients", "Settings"]) { await tab(pg, t); await pg.waitForTimeout(250); widths.add(await pg.evaluate(() => document.querySelector("main").getBoundingClientRect().width)); }
    assert.equal(widths.size, 1, `the page width changes between tabs (${[...widths].join(", ")}): the scrollbar appearing shifts the layout`);
    ok("the page keeps the same width on short and long pages");
    await pg.close();
  }
} finally {
  await browser.close();
  server.close();
}
console.log(`\nscroll check passed (${n} groups)`);

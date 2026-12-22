// Money check: opens the demo at iPhone 16 to 18 Pro Max width (440px), 375px and desktop, and uses the outlook the way
// a person would: the figure on Today, a test purchase typed into search, a late pay, each range of the chart, and the
// chart by touch and by keyboard. Looks for sideways scrolling, overflow and console errors along the way.
//   npx vite --mode demo --port 5173      (in one terminal)
//   node scripts/outlook-check.mjs [url] [screenshot-folder]
// Uses the Playwright that is already installed on the machine. Exits 1 if anything fails.
import { createRequire } from "node:module";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const url = process.argv[2] ?? "http://127.0.0.1:5173/";
const out = process.argv[3];
const problems = [];
const browser = await chromium.launch();

async function run(name, ctxOpts) {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  page.setDefaultTimeout(8000);
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error" && !/ERR_|Failed to load resource/.test(m.text())) errors.push(m.text()); });
  const want = (ok, what) => { if (!ok) problems.push(`${name}: ${what}`); };
  const fits = async (where) => {
    const r = await page.evaluate(() => {
      const over = document.documentElement.scrollWidth - window.innerWidth;
      const box = document.querySelector("main").getBoundingClientRect();
      const wide = [...document.querySelectorAll(".outlook *, .glance *")].filter((e) => e.getBoundingClientRect().right > box.right + 1).map((e) => String(e.className?.baseVal ?? e.className) || e.tagName).slice(0, 4);
      return { over, wide };
    });
    want(r.over <= 1, `${where} scrolls sideways by ${r.over}px`);
    want(!r.wide.length, `${where}: too wide: ${r.wide.join(", ")}`);
  };
  await page.goto(`${url}?embed=1`);
  await page.waitForSelector(".glance .b-free", { timeout: 20000 });
  const figure = (await page.locator(".glance .figure").innerText()).trim();
  await fits("Today");

  // Today and Money must show the same figure.
  await page.locator(".glance button", { hasText: "Open Money" }).click();
  await page.waitForSelector(".outlook .b-free");
  want((await page.locator(".ol-lead h1").innerText()).startsWith(figure), "Today and Money disagree about what is free to spend");
  await fits("Outlook");

  // The chart answers a touch and the arrow keys with the same kind of tip, and every projection is drawn dotted.
  const chart = page.locator(".outlook .chart").first();
  await chart.scrollIntoViewIfNeeded();
  const box = await chart.boundingBox();
  await page.mouse.move(box.x + box.width * 0.6, box.y + 60);
  want(/\$/.test(await page.locator(".c-tip").innerText()), "pointing at the chart shows nothing");
  await page.mouse.move(2, 2);
  await chart.focus(); await page.keyboard.press("ArrowRight");
  want(/\$/.test((await chart.getAttribute("aria-valuetext")) ?? ""), "the chart says nothing to a screen reader");
  want(await page.evaluate(() => [...document.querySelectorAll(".c-line, .blocks path[class^=b-]")].every((l) => getComputedStyle(l).strokeDasharray !== "none")), "a projection is drawn as a solid line");

  // One tap on a price answers in place of the figure, and "Nothing" puts it back.
  for (const [k, n] of (await page.locator("#what-if .seg button").allInnerTexts()).entries()) {
    if (k === 0) continue;
    await page.locator("#what-if .seg button").nth(k).click();
    await page.waitForFunction((t) => { const e = document.querySelector(".said"); return e.innerText.includes(`buy ${t},`) && e.querySelector("b"); }, n);
    const ok = (await page.locator(".said b").innerText()) === "ok", big = await page.locator(".ol-lead h1").innerText();
    want(ok ? /^\$/.test(big) && big !== figure : !/^\$/.test(big), `buying ${n} says ${big}`);
    want(ok === ((await page.locator(".ol-top .b-under").count()) === 0), `buying ${n}: the blocks and the answer disagree`);
    await fits(`buying ${n}`);
    if (out) await page.screenshot({ path: `${out}/${name}-quick-${k}.png` });
  }
  await page.locator("#what-if .seg button").first().click();
  want((await page.locator(".ol-lead h1").innerText()) === figure, "taking the purchase away does not bring the figure back");
  for (const r of ["90 days", "1 year"]) { await page.locator(".outlook .seg button", { hasText: r }).click(); await page.waitForTimeout(150); await fits(r); }
  want((await page.locator(".paths tbody tr").count()) >= 3, "the 3, 6 and 12 month table is missing");

  // A purchase, typed into search. It must be answered by the page, with the amount filled in.
  if (out) await page.screenshot({ path: `${out}/${name}-year.png` });
  await page.evaluate(() => document.activeElement?.blur());
  await page.keyboard.press("Control+k");
  await page.locator(".pal-input input").fill("can i afford 600");
  want(/Test a \$600/.test(await page.locator(".pal-item.on").innerText()), "search does not offer to test the purchase first");
  await page.keyboard.press("Enter");
  await page.waitForSelector(".osim input");
  want((await page.locator(".osim input").first().inputValue()).includes("600"), "the amount was not filled in");
  await page.locator(".osim button[type=submit]").click();
  const verdict = await page.locator(".osim-res p").first().innerText();
  await fits("a tested purchase");
  if (out) await page.locator("#what-if").screenshot({ path: `${out}/${name}-buy.png` });

  await page.locator("#late summary").click();
  await page.locator("#late .choices button").nth(1).click();
  const late = await page.locator("#late .osim-res p").first().innerText();
  await fits("a late pay");

  await page.locator("summary", { hasText: "How Opus worked" }).click();
  await page.locator("summary", { hasText: "Minimum balance" }).click();
  await fits("the details");
  want(errors.length === 0, `console errors: ${errors.slice(0, 3).join(" | ")}`);
  console.log(`${name}: ${figure} | ${verdict} | ${late}`);
  await ctx.close();
}

await Promise.all([
  run("iphone440", { ...devices["iPhone 15 Pro Max"], viewport: { width: 440, height: 956 }, deviceScaleFactor: 2 }),
  run("iphone375", { ...devices["iPhone SE"], viewport: { width: 375, height: 667 } }),
  run("desktop", { viewport: { width: 1280, height: 900 } }),
]);
await browser.close();
console.log(problems.length ? `PROBLEMS:\n${problems.join("\n")}` : "No problems found.");
process.exit(problems.length ? 1 : 0);

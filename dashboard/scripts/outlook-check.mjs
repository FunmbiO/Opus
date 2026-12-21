// Outlook card check: opens the demo at iPhone 16/18 Pro Max width (440px), 375px and desktop, looks for sideways
// scrolling, overflow, small buttons and console errors, runs the purchase test and opens Details and settings.
//   npx vite --mode demo --port 5173      (in one terminal)
//   node scripts/outlook-check.mjs [screenshot-folder]
// Uses the Playwright that is already installed on the machine. Exits 1 if anything fails.
import { createRequire } from "node:module";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const url = "http://127.0.0.1:5173/";
const out = process.argv[2] ?? ".";
const problems = [];
const browser = await chromium.launch();

async function run(name, ctxOpts) {
  const ctx = await browser.newContext(ctxOpts);
  const page = await ctx.newPage();
  const errors = [];
  page.on("pageerror", (e) => errors.push(String(e)));
  page.on("console", (m) => { if (m.type() === "error") errors.push(m.text()); });
  await page.goto(url);
  await page.waitForSelector(".outlook", { timeout: 20000 });
  await page.waitForTimeout(4500);
  const w = page.viewportSize().width;
  const card = page.locator(".outlook").first();
  await card.scrollIntoViewIfNeeded();
  const over = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over > 1) problems.push(`${name}: page scrolls sideways by ${over}px`);
  // Nothing in the card wider than the card
  const wide = await page.evaluate(() => {
    const c = document.querySelector(".outlook").getBoundingClientRect();
    return [...document.querySelectorAll(".outlook *")].filter((e) => e.getBoundingClientRect().right > c.right + 1).map((e) => e.className || e.tagName).slice(0, 5);
  });
  if (wide.length) problems.push(`${name}: overflowing in card: ${wide.join(", ")}`);
  await card.screenshot({ path: `${out}/${name}-today.png` });
  // Tap targets in the card footer
  for (const b of await page.locator(".outlook .ofoot button").all()) {
    const box = await b.boundingBox();
    if (box && w < 900 && box.height < 40) problems.push(`${name}: small button "${await b.innerText()}" ${Math.round(box.height)}px`);
  }
  // Purchase test
  await page.locator(".outlook button", { hasText: "Test a purchase" }).click();
  await page.locator(".osim input[aria-label='Purchase amount']").fill("600");
  await page.locator(".osim button[type=submit]").click();
  await page.waitForSelector(".osim-res");
  const verdict = await page.locator(".osim-res p").first().innerText();
  await card.screenshot({ path: `${out}/${name}-test.png` });
  // Details
  await page.locator(".outlook button", { hasText: "Details" }).click();
  await page.waitForSelector(".odetails");
  await page.locator(".odetails button", { hasText: "Minimum balance" }).click();
  await card.screenshot({ path: `${out}/${name}-details.png` });
  const over2 = await page.evaluate(() => document.documentElement.scrollWidth - window.innerWidth);
  if (over2 > 1) problems.push(`${name}: details make the page scroll sideways by ${over2}px`);
  if (errors.length) problems.push(`${name}: console errors: ${errors.slice(0, 3).join(" | ")}`);
  console.log(`${name} (${w}px): verdict: ${verdict}`);
  await ctx.close();
}

await run("iphone16promax", { ...devices["iPhone 15 Pro Max"], viewport: { width: 440, height: 956 } });
await run("iphone375", { ...devices["iPhone SE"], viewport: { width: 375, height: 740 } });
await run("desktop", { viewport: { width: 1280, height: 900 }, deviceScaleFactor: 1 });
await browser.close();
console.log(problems.length ? `PROBLEMS:\n${problems.join("\n")}` : "No layout problems found.");
process.exit(problems.length ? 1 : 0);

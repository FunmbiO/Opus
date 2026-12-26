// Phone check: opens every page in an iPhone-sized browser and looks for the usual mobile problems.
//   npm run dev            (in one terminal)
//   node scripts/mobile-check.mjs [url] [screenshot-prefix]
// Needs Playwright installed (a dev tool, not a dependency). Exits 1 if anything fails.
import { createRequire } from "node:module";
const { chromium, devices } = createRequire(import.meta.url)("playwright");

const url = process.argv[2] ?? "http://127.0.0.1:5173/";
const shot = process.argv[3];
const MIN_TARGET = 44; // Apple's minimum comfortable tap size, in CSS pixels
const problems = [];

// The size the app is tuned for (iPhone 16 to 18 Pro Max), and the narrowest iPhone still in use. SIZE=440 runs one.
const SIZES = { 440: { width: 440, height: 956 }, 375: { width: 375, height: 667 } };
const width = process.env.SIZE ?? "440";
const browser = await chromium.launch();
const ctx = await browser.newContext({ ...devices["iPhone 14 Pro Max"], viewport: SIZES[width], screen: SIZES[width] });
await ctx.addInitScript(() => localStorage.setItem("opus-opening", "seen")); // the short opening
const page = await ctx.newPage();
const errors = [];
page.on("pageerror", (e) => errors.push(String(e)));
await page.goto(url);
await page.waitForSelector(".tabbar", { timeout: 15000 });
await page.waitForFunction(() => !document.querySelector(".opening")); // the opening has handed over

const primary = new Set(["Today", "Ask", "Money", "Clients"]);
/** Every page, and every view inside it. */
const tabs = ["Today", "Ask", "Clients", "Clients/Invoice", "Approvals", "Money", "Money/Spending", "Money/Plan", "Money/Pay", "Money/Subscriptions", "Settings", "Settings/Connections", "Settings/System", "Settings/Activity log"];

async function open(path) {
  const [name, view] = path.split("/");
  if (view === "Invoice") await page.locator(".inv-list .cl-row").first().click();
  else if (view) await page.locator(".subnav button", { hasText: view }).click();
  else if (primary.has(name)) await page.locator(".tabbar button", { hasText: name }).first().click();
  else {
    await page.locator(".tabbar button", { hasText: "More" }).click();
    await page.locator(".sheet-item", { hasText: name }).click();
  }
  await page.waitForTimeout(350);
  // Open everything that folds, so what is inside gets checked too.
  await page.evaluate(() => { for (const d of document.querySelectorAll("main details")) d.open = true; document.querySelector(".ins-main")?.click(); });
  await page.waitForTimeout(150);
}

const nav = await page.locator(".tabbar button").count();
if (nav !== 5) problems.push(`tab bar has ${nav} buttons, expected 5 (four tabs and More)`);

for (const name of tabs) {
  await open(name);

  const r = await page.evaluate((MIN) => {
    const doc = document.scrollingElement;
    const out = { overflow: doc.scrollWidth - window.innerWidth, small: [], smallInputs: [] };
    const sel = "button, a[href], [role=button], input, select, textarea, summary";
    for (const el of document.querySelectorAll(sel)) {
      const b = el.getBoundingClientRect();
      if (!b.width || !b.height || b.bottom < 0 || b.top > window.innerHeight * 6) continue;
      const cs = getComputedStyle(el);
      if (cs.visibility === "hidden" || cs.display === "none" || cs.opacity === "0") continue;
      if (el.closest(".boot-screen, [aria-hidden=true]")) continue;
      if (/INPUT|TEXTAREA|SELECT/.test(el.tagName) && parseFloat(cs.fontSize) < 16 && el.type !== "checkbox" && el.type !== "radio" && el.type !== "file") {
        out.smallInputs.push(`${el.tagName.toLowerCase()}.${el.className} ${cs.fontSize}`);
      }
      if (el.type === "checkbox" || el.type === "radio" || el.type === "file" || el.tagName === "SUMMARY") continue;
      // a ::after with negative insets widens the touch area without changing how the control looks
      const pa = getComputedStyle(el, "::after");
      const grow = pa.position === "absolute" ? -(parseFloat(pa.top) || 0) - (parseFloat(pa.bottom) || 0) : 0;
      if (b.height + Math.max(0, grow) < MIN - 0.5) out.small.push(`${el.tagName.toLowerCase()}.${String(el.className).split(" ")[0]} "${(el.innerText || el.getAttribute("aria-label") || "").trim().slice(0, 24)}" ${Math.round(b.width)}x${Math.round(b.height)}`);
    }
    return out;
  }, MIN_TARGET);

  if (r.overflow > 1) problems.push(`${name}: page scrolls sideways by ${r.overflow}px`);
  for (const s of [...new Set(r.small)].slice(0, 6)) problems.push(`${name}: tap target under ${MIN_TARGET}px: ${s}`);
  for (const s of [...new Set(r.smallInputs)]) problems.push(`${name}: input text under 16px (iOS will zoom): ${s}`);
  if (shot) await page.screenshot({ path: `${shot}-${name.toLowerCase().replace(/\W+/g, "-")}.png` });
}

// The More sheet
await page.locator(".tabbar button", { hasText: "More" }).click();
await page.waitForTimeout(300);
const items = await page.locator(".sheet-item").allInnerTexts();
for (const want of ["Approvals", "Settings", "Notifications", "Search"]) if (!items.some((t) => t.includes(want))) problems.push(`More sheet is missing ${want}`);
if (shot) await page.screenshot({ path: `${shot}-more.png` });
// The bell and the search box: the X must be on screen, and stay there after scrolling.
await page.locator(".sheet-item", { hasText: "Notifications" }).click();
await page.waitForTimeout(400);
await page.evaluate(() => { const d = document.querySelector(".drawer"); d.scrollTop = d.scrollHeight; });
const x = await page.locator(".drawer-top .icon-btn").boundingBox();
if (!x || x.y < 0 || x.y > 80 || x.width < 44 || x.height < 44) problems.push(`the notifications X is not reachable after scrolling (${JSON.stringify(x)})`);
await page.locator(".drawer-top .icon-btn").click();
if (await page.locator(".drawer").count()) problems.push("the notifications X did not close it");

if (errors.length) problems.push(`page errors: ${errors.join(" | ").slice(0, 300)}`);
await browser.close();

if (problems.length) {
  console.error(`Phone check at ${width}px found ${problems.length} problem${problems.length === 1 ? "" : "s"}:`);
  for (const p of problems) console.error(" - " + p);
  process.exit(1);
}
console.log(`Phone check at ${width}px passed on ${tabs.length} pages: no sideways scrolling, tap targets at least ${MIN_TARGET}px, inputs at least 16px.`);

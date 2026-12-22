// Reply check: opens the sample reply that is missing two details, answers them the way a person would, and makes sure the
// message, the Send button and the close button follow. Run while the demo is being served:
//   npx vite --mode demo --port 5173      (in one terminal)
//   node scripts/reply-check.mjs [url] [screenshot-folder]
import assert from "node:assert/strict";
import { createRequire } from "node:module";
const { chromium } = createRequire(import.meta.url)("playwright");

const url = process.argv[2] ?? "http://127.0.0.1:5173/", out = process.argv[3];
const browser = await chromium.launch();
try {
  for (const [name, width, height] of [["iphone440", 440, 956], ["iphone375", 375, 667], ["desktop", 1280, 800]]) {
    const ctx = await browser.newContext({ viewport: { width, height }, hasTouch: width < 900, isMobile: width < 900 });
    const page = await ctx.newPage(), errors = [];
    page.setDefaultTimeout(8000);
    page.on("pageerror", (e) => errors.push(String(e)));
    const shot = async (n) => { if (out) await page.screenshot({ path: `${out}/reply-${name}-${n}.png` }); };
    await page.goto(`${url}?embed=1`);
    await page.locator(".lead .btn").first().click();
    await page.waitForSelector(".askfor");
    const send = page.locator(".draft-actions .primary"), lines = page.locator(".lines");
    assert.equal(await lines.locator(".miss").count(), 2, "both missing details are marked in the message");
    assert.ok(await send.isDisabled(), "it cannot be sent with a detail missing");
    await shot("missing");

    // Yes writes the sentence, tapping it again takes it back, and No writes the other one.
    const yes = page.locator(".askfor-pick .btn", { hasText: "Yes" }), no = page.locator(".askfor-pick .btn", { hasText: "No" });
    await yes.click();
    assert.match(await lines.innerText(), /Yes, I am free on June 19, 2027\./);
    await yes.click();
    assert.equal(await lines.locator(".miss").count(), 2, "an answer can be taken back");
    await no.click();
    assert.match(await lines.innerText(), /already booked on June 19, 2027/);
    await yes.click();
    await page.locator(".askfor input").nth(1).fill("2400");
    assert.match(await lines.innerText(), /The price is \$2,400\./, "a bare amount becomes a sentence");
    assert.equal(await lines.locator(".add").count(), 2);
    assert.ok(await send.isEnabled(), "it can be sent once nothing is missing");
    await shot("answered");

    // Editing starts from the answered message, and a note typed back in stops it again.
    await page.locator(".letter .textbtn").click();
    const v = await page.locator(".draft-editor textarea").inputValue();
    assert.ok(v.includes("The price is $2,400.") && !v.includes("[CONFIRM"), "the answers are in the message itself");
    await page.locator(".draft-editor textarea").fill(`${v}\n[CONFIRM: parking]`);
    assert.ok(await send.isDisabled(), "a note typed into the message stops it being sent");
    await page.locator(".draft-editor textarea").fill(v);
    await page.locator(".textbtn", { hasText: "Done editing" }).click();
    await send.click();
    assert.match(await page.locator(".lock-err").innerText(), /switched off in the demo/);

    const fit = await page.evaluate(() => { const d = document.querySelector(".drawer"); d.scrollTop = d.scrollHeight; const x = d.querySelector(".drawer-top .icon-btn").getBoundingClientRect(); return { over: d.scrollWidth - d.clientWidth, y: x.top, seen: x.bottom <= innerHeight }; });
    assert.ok(fit.over <= 1, `the reply scrolls sideways by ${fit.over}px`);
    assert.ok(fit.y >= 0 && fit.y < 80 && fit.seen, "the X stays on screen after scrolling to the end");
    await page.locator(".draft-actions .btn", { hasText: "Later" }).click();
    assert.equal(await page.locator(".drawer").count(), 0, "Later closes it");
    assert.deepEqual(errors, []);
    console.log(`${name}: answered, edited, refused to send in the demo, closed`);
    await ctx.close();
  }
} finally { await browser.close(); }
console.log("reply check passed");

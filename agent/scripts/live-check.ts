// The real server, the real built dashboard and a made-up database, used the way a person would, in a phone-sized browser.
// Everything saved is checked again after a reload, so this catches a page and a server that disagree.
//   npm run build && npm --prefix ../dashboard run build
//   NODE_PATH=$(npm root -g) npm run check:live [-- screenshot-folder]
// Needs Playwright on the machine (a dev tool, not a dependency). No real account, inbox or model is touched.
import assert from "node:assert/strict";
import { spawn, type ChildProcess } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

interface Loc { last(): Loc; getAttribute(n: string): Promise<string | null>; click(): Promise<void>; fill(v: string): Promise<void>; first(): Loc; count(): Promise<number>; nth(k: number): Loc; innerText(): Promise<string>; inputValue(): Promise<string>; isChecked(): Promise<boolean>; selectOption(v: string | { label: string }): Promise<unknown>; waitFor(o?: { state?: string }): Promise<void>; locator(s: string, o?: { hasText?: string | RegExp }): Loc; evaluate<T>(f: (e: HTMLInputElement) => T): Promise<T> }
interface Page extends Pick<Loc, never> { goto(u: string): Promise<unknown>; reload(): Promise<unknown>; locator(s: string, o?: { hasText?: string | RegExp }): Loc; waitForTimeout(ms: number): Promise<void>; screenshot(o: object): Promise<unknown>; addInitScript(f: () => void): Promise<unknown>; on(e: string, f: (x: never) => void): void; setDefaultTimeout(ms: number): void; keyboard: { press(k: string): Promise<void> } }
const { chromium } = createRequire(import.meta.url)("playwright") as { chromium: { launch(): Promise<{ newContext(o: object): Promise<{ newPage(): Promise<Page> }>; close(): Promise<void> }> } };
const shots = process.argv[2];

// ---- a made-up month --------------------------------------------------------------------------------------------------
const dir = mkdtempSync(join(tmpdir(), "opus-live-"));
Object.assign(process.env, { DB_PATH: join(dir, "live.db"), OPUS_KEY_DIR: join(dir, "keys"), HOME: dir, MOCK: "1", USER_NAME: "Alex" });
const { db, run, kvSet } = await import("../src/db.js");
const DAY = 86_400_000, now = Date.now(), iso = (t: number) => new Date(t).toISOString(), ymd = (t: number) => iso(t).slice(0, 10);
run("INSERT INTO bank_items (id, institution, access_token, cursor, last_sync, created_at) VALUES ('it', 'Sample Bank', 'x', 'c', ?, ?)", iso(now), iso(now));
for (const [id, name, mask, type, sub, bal, lim] of [["chq", "Everyday Chequing", "0377", "depository", "checking", 1850, null], ["visa", "Visa Card", "4821", "credit", "credit card", 420, 3000]] as const)
  run("INSERT INTO bank_accounts (id, item_id, name, mask, type, subtype, tracked, created_at, balance_current, balance_available, credit_limit, balance_at) VALUES (?, 'it', ?, ?, ?, ?, 1, ?, ?, ?, ?, ?)", id, name, mask, type, sub, iso(now), bal, bal, lim, iso(now));
let n = 0;
const tx = (t: number, acct: string, amount: number, who: string, cat: string) => run("INSERT INTO transactions (id, account_id, date, amount, merchant, raw_name, category, category_source, pending, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, 'you', 0, ?, ?)", `t${n++}`, acct, ymd(t), amount, who, who, cat, iso(t), iso(t));
for (let d = 120; d >= 1; d--) { tx(now - d * DAY, "visa", 9 + (d % 5) * 4, "Corner Grocer", "Groceries"); if (d % 14 === 4) tx(now - d * DAY, "chq", -1400, "Sample Employer Payroll", "Income"); }
kvSet("pay", JSON.stringify({ anchor: ymd(now - 4 * DAY), everyDays: 14, amount: 1400, source: "you" })); kvSet("pay-seed-v1", "1");
kvSet("work", JSON.stringify({ rate: 20 }));
run("INSERT INTO subscriptions (id, name, amount, cycle, monthly_equivalent, next_charge, verdict, updated_at) VALUES ('film', 'Film Box', 16.99, 'monthly', 16.99, ?, 'keep', ?)", ymd(now + 5 * DAY), iso(now));
run("INSERT INTO threads (id, subject, sender, received_at, category, needs_reply, triaged_at) VALUES ('18f0a1b2c3d4e5f6', 'Dinner Sunday?', 'Sam Okafor <sam@example.com>', ?, 'personal', 1, ?)", iso(now - 3 * 3_600_000), iso(now));
const draftSql = "INSERT INTO drafts (thread_id, gmail_draft_id, view_url, subject, sender, category, body, created_at, to_addr, kind) VALUES (?, ?, ?, ?, ?, 'personal', ?, ?, ?, ?)";
run(draftSql, "18f0a1b2c3d4e5f6", "r1", "https://mail.google.com/mail/u/0/#drafts?compose=18f0", "Re: Dinner Sunday?", "Sam Okafor", "Hi Sam, Sunday works.", iso(now - 2 * 3_600_000), "sam@example.com", "reply");
run(draftSql, "", "r2", "https://mail.google.com/mail/u/0/#drafts?compose=18f1", "Admission fee & dates", "", "Hello,\n\nIs it $40?", iso(now - 3 * 3_600_000), "reg@example.com", "compose");
kvSet("gmail:address", "alex@example.com");
run("INSERT INTO inquiries (source, name, email, event_date, venue, message, summary, outcome, created_at) VALUES ('web', 'Chidi Eze', 'chidi@example.com', ?, 'Halifax', 'Hi', 'Video for a wedding', 'booked', ?)", ymd(now + 40 * DAY), iso(now - 9 * DAY));
run("INSERT INTO reminders (text, due_at, created_at) VALUES ('Pick up the prints', ?, ?)", iso(now + 2 * DAY), iso(now));
const slot = now + DAY - (now % 3_600_000);
kvSet("cal_events", JSON.stringify([{ title: "Dentist", start: iso(slot), end: iso(slot + 3_600_000), allDay: false, location: "" }, { title: "Client call", start: iso(slot + 1_800_000), end: iso(slot + 5_400_000), allDay: false, location: "" }]));
db.close();

const port = 20_000 + (process.pid % 2000), url = `http://127.0.0.1:${port}/`;
const cwd = fileURLToPath(new URL("..", import.meta.url));
const serve = async (): Promise<ChildProcess> => {
  const p = spawn("node", ["--disable-warning=ExperimentalWarning", "--max-old-space-size=384", "build/cli.js", "serve"], { cwd, env: { ...process.env, PORT: String(port), HOST: "127.0.0.1", AUTORUN: "" }, stdio: ["ignore", "ignore", "inherit"] });
  for (let k = 0; k < 100; k++) { try { if ((await fetch(`${url}api/auth/status`)).ok) return p; } catch { /* not yet */ } await new Promise((r) => setTimeout(r, 50)); }
  throw new Error("the server did not start");
};
const stop = (p: ChildProcess) => new Promise<number | null>((r) => { p.once("exit", (c) => r(c)); p.kill("SIGTERM"); });

let done = 0, server = await serve();
const ok = (m: string) => { done += 1; console.log(`  ok  ${m}`); };
const browser = await chromium.launch();
try {
  const ctx = await browser.newContext({ viewport: { width: 440, height: 956 }, hasTouch: true, isMobile: true, colorScheme: "dark", timezoneId: "America/Halifax" });
  const page = await ctx.newPage(); page.setDefaultTimeout(6000);
  await page.addInitScript(() => localStorage.setItem("opus-opening", "seen")); // the short opening
  const errors: string[] = []; page.on("pageerror", (e: never) => errors.push(String(e)));
  const shot = (name: string) => (shots ? page.screenshot({ path: `${shots}/live-${name}.png`, fullPage: true }) : null);
  const open = async (tab: string, view?: string) => { await page.goto(`${url}?tab=${tab}`); await page.locator("main .view, main .ask").first().waitFor(); if (view) await page.locator(".subnav button", { hasText: view }).click(); };
  await page.goto(url); await page.locator(".t-head").waitFor(); await page.waitForTimeout(2600);

  // ---- Today
  assert.equal(await page.locator(".banner", { hasText: "Sample data" }).count(), 0, "real data must not be labelled as a sample");
  const clash = page.locator(".lead", { hasText: /overlap|same time|Client call/i }).first();
  assert.ok(await clash.count(), "two overlapping appointments should be the first thing");
  assert.ok(await page.locator(".lead, .lane-act .ins", { hasText: /Sam (?:Okafor|is waiting)|Dinner/ }).count(), "a drafted reply should be waiting");
  assert.ok(await page.locator(".mo", { hasText: "Pick up the prints" }).count() && await page.locator(".mo", { hasText: "Film Box" }).count(), "the timeline holds reminders and charges together");
  await shot("today");
  const title = (await clash.locator("h2").innerText()).trim();
  await clash.locator(".lead-top button").click(); await clash.locator(".lead-why").waitFor(); await clash.locator("button", { hasText: "Dismiss" }).click(); await page.waitForTimeout(400);
  await page.reload(); await page.locator(".t-head").waitFor();
  assert.equal(await page.locator(".lead, .ins", { hasText: title }).count(), 0, "a dismissed item came back after a reload");
  await page.locator(".lane-past button", { hasText: "Earlier" }).click(); await page.locator(".past button", { hasText: "Bring back" }).first().click();
  await page.locator(".lead", { hasText: title }).first().waitFor();
  await page.locator(".mo", { hasText: "Pick up the prints" }).locator("button", { hasText: "Cancel" }).click(); await page.waitForTimeout(400);
  await page.reload(); await page.locator(".t-head").waitFor();
  assert.equal(await page.locator(".mo", { hasText: "Pick up the prints" }).count(), 0, "a cancelled reminder is still listed");
  ok("Today: overlapping appointments and a waiting reply are found; dismiss, bring back and cancel all last");

  // ---- Money
  await open("budget"); const before = await page.locator(".ol-lead h1").innerText();
  await page.locator("summary", { hasText: "Minimum balance" }).click();
  await page.locator("input[aria-label='Minimum chequing balance']").fill("900"); await page.locator(".osettings button", { hasText: "Save" }).first().click(); await page.waitForTimeout(500);
  await page.reload(); await page.locator(".view").first().waitFor(); await open("budget");
  const after = await page.locator(".ol-lead h1").innerText();
  assert.notEqual(after, before, "a higher minimum must leave less to spend"); await page.locator(".c-limit").first().waitFor({ state: "attached" });
  await page.locator("#what-if summary", { hasText: "Another amount" }).click(); await page.locator(".osim input").first().fill("1500"); await page.locator(".osim button[type=submit]").click(); await page.locator(".osim-res").waitFor();
  const buy = await page.locator(".osim-res p").first().innerText(); assert.match(buy, /\$/);
  await page.locator("#late summary").click(); await page.locator("#late .choices button").nth(1).click(); assert.match(await page.locator("#late .osim-res p").first().innerText(), /\$/);
  await shot("money");
  await page.locator(".subnav button", { hasText: "Subscriptions" }).click();
  await page.locator(".sub", { hasText: "Film Box" }).locator("button", { hasText: "Change" }).click(); await page.locator(".pickacct select").selectOption("visa"); await page.waitForTimeout(500);
  await open("subs"); assert.match(await page.locator(".sub", { hasText: "Film Box" }).locator(".sub-acct").innerText(), /4821/, "the account you picked was not kept");
  ok(`Money: minimum changes the figure (${before.split("\n")[0]} to ${after.split("\n")[0]}), a purchase and a late pay are tested, a subscription's account is kept`);

  // ---- Clients
  await open("clients"); await page.locator(".cl-row", { hasText: "Chidi" }).click();
  await page.locator(".phases button", { hasText: "Editing" }).click(); await page.waitForTimeout(400);
  await page.locator(".inline-field input[type=date]").fill(ymd(now + 4 * DAY)); await page.waitForTimeout(500);
  await open("clients"); assert.match(await page.locator(".cl-row", { hasText: "Chidi" }).innerText(), /Editing/);
  await open("today"); assert.ok(await page.locator(".mo", { hasText: /Chidi/ }).count(), "a promised date should be on the timeline");
  ok("Clients: the stage and promised date are kept, and the date reaches the timeline");

  // ---- Settings
  await open("activity"); await page.locator("button", { hasText: "New rule" }).click();
  await page.locator(".ruleform input").first().fill("$200"); await page.locator(".ruleform .wide input").fill("Large purchase"); await page.locator(".ruleform button", { hasText: "Save" }).click();
  await page.locator(".rule", { hasText: "Large purchase" }).waitFor();
  await page.locator("button", { hasText: "New rule" }).click(); await page.locator(".ruleform input").first().fill("$200"); await page.locator(".ruleform .wide input").fill("Large purchase"); await page.locator(".ruleform button", { hasText: "Save" }).click();
  await page.locator(".lock-err").waitFor(); const twice = await page.locator(".lock-err").innerText();
  await page.locator(".ruleform button", { hasText: "Cancel" }).click();
  await page.locator(".rule input[type=checkbox]").first().evaluate((e) => e.click()); await page.waitForTimeout(400);
  await page.locator(".brief-row", { hasText: "Every evening" }).locator("input[type=checkbox]").evaluate((e) => e.click()); await page.waitForTimeout(400);
  await open("activity"); assert.equal(await page.locator(".rule input[type=checkbox]").first().isChecked(), false); assert.equal(await page.locator(".brief-row", { hasText: "Every evening" }).locator("input[type=checkbox]").isChecked(), true);
  await shot("automations");
  await page.locator(".rule-btns button", { hasText: "Delete" }).click(); await page.locator(".rule-btns button", { hasText: "Yes" }).click(); await page.waitForTimeout(400); assert.equal(await page.locator(".rule").count(), 0);
  await page.locator(".subnav button", { hasText: "System" }).click(); await page.locator(".facts dd").first().waitFor(); await shot("system");
  assert.match(await page.locator("section[aria-label=Server]").innerText(), /Memory free/);
  ok(`Settings: a rule is made, refused twice ("${twice}"), switched off and deleted; the evening brief is on; server health shows`);

  // ---- Ask: notes
  await open("ask"); await page.locator(".filebox summary").click();
  await page.locator(".filebox .addrow input").first().fill("I shoot weddings on Saturdays"); await page.locator(".filebox .addrow button").first().click(); await page.locator(".filebox .brow", { hasText: "Saturdays" }).waitFor();
  ok("Ask: a note is saved");

  // ---- Invoices: how clients pay, set once; then asked for in chat, seen there, sent and paid
  await open("clients"); await page.locator("button", { hasText: "Pricing & terms" }).click();
  await page.locator(".fld", { hasText: "Business name" }).locator("input").fill("Jaded Media");
  await page.locator(".fld", { hasText: "How clients pay you" }).locator("textarea").fill("Interac e-transfer to pay@example.com");
  await shot("invoice-settings");
  await page.locator("button", { hasText: "Save pricing & terms" }).click(); await page.locator("button", { hasText: /^Saved$/ }).waitFor();
  await open("ask"); await page.locator("form.composer textarea").first().fill("Invoice Chidi $400 for the highlight film"); await page.locator("form.composer button[type=submit], form.composer .send").first().click();
  const sheet = page.locator(".msg.assistant").last().locator(".inv-page img"); await sheet.waitFor(); await page.waitForTimeout(600);
  assert.equal(await sheet.evaluate((e) => (e as unknown as { naturalWidth: number }).naturalWidth > 1000), true, "the page itself is in the chat"); assert.match((await sheet.getAttribute("alt")) ?? "", /JM-\d{4}-001 for Chidi Eze: Highlight film\. \$400\.00 due/);
  await shot("invoice-chat");
  // One tap, a real PDF.
  const saving = (page as unknown as { waitForEvent(n: string): Promise<{ suggestedFilename(): string; path(): Promise<string> }> }).waitForEvent("download");
  await page.locator(".inv-card button", { hasText: "Download PDF" }).click(); const file = await saving;
  assert.match(file.suggestedFilename(), /^Invoice-JM-\d{4}-001\.pdf$/); assert.equal(readFileSync(await file.path()).subarray(0, 5).toString(), "%PDF-");
  await page.locator("form.composer textarea").first().fill("Show me the invoice for Chidi"); await page.locator("form.composer button[type=submit], form.composer .send").first().click();
  await page.locator(".msg.assistant").nth(1).locator(".inv-page img").waitFor(); await page.waitForTimeout(400); await shot("invoice-again");
  await page.locator(".inv-card button", { hasText: "Email it from Opus" }).last().click(); await page.locator(".inv-view .inv-page img").waitFor(); await page.waitForTimeout(400); await shot("invoice-page");
  assert.ok(await page.locator(".inv-actions button", { hasText: "Download PDF" }).count());
  await page.locator(".cl-send button", { hasText: "Send" }).click(); await page.locator("button", { hasText: "Yes, send it to chidi@example.com" }).click(); await page.locator(".cl-sent", { hasText: "Sent to chidi@example.com" }).waitFor();
  await page.locator(".inv-actions button", { hasText: "Mark as paid" }).click(); await page.locator(".inv-lede", { hasText: "Paid" }).waitFor();
  await page.reload(); await page.locator(".view").first().waitFor(); await open("clients"); await page.locator("button", { hasText: "Show 1 paid" }).click();
  assert.match(await page.locator(".inv-list .cl-row").first().innerText(), /Chidi Eze[\s\S]*\$400\.00[\s\S]*Paid/); await shot("invoice-list");
  ok("Invoices: asked for in chat, the finished page shows there, one tap downloads the PDF, asking again brings it back; one Send, marked paid, kept after a reload");

  // ---- Ask: change something, see it on its page, and take it back
  const tell = async (t: string) => { await page.locator("form.composer textarea").first().fill(t); await page.locator("form.composer button[type=submit], form.composer .send").first().click(); await page.locator(".msg.assistant").last().locator(".made.change").first().waitFor(); };
  await open("ask"); await tell("Change my pay for today to double time");
  const card = page.locator(".msg.assistant").last().locator(".made.change");
  assert.match(await card.innerText(), /Done[\s\S]*now pays double time \(\$40\.00 an hour\)[\s\S]*Undo/); await shot("ask-change");
  await open("budget", "Pay"); await page.locator(".paydays li", { hasText: "double time" }).waitFor(); await shot("pay-day");
  await page.locator(".paydays button", { hasText: "Back to normal" }).click(); await page.waitForTimeout(500);
  await page.reload(); await page.locator(".view").first().waitFor(); await open("budget", "Pay"); await page.locator("#work").waitFor(); assert.equal(await page.locator(".paydays li").count(), 0);
  // The pay period: a guess says so, and is put right by the day it starts.
  await page.locator(".workguess").waitFor(); await shot("pay-guess");
  await page.locator(".workguess button").click(); await page.locator(".worksettings input[type=date]").first().fill(ymd(now + DAY));
  await page.locator(".worksettings button", { hasText: /^Save$/ }).first().click(); await page.waitForTimeout(500);
  assert.equal(await page.locator(".workguess").count(), 0, "it is not a guess any more");
  await page.reload(); await page.locator(".view").first().waitFor(); await open("budget", "Pay"); await page.locator("#work").waitFor();
  const ends = new Intl.DateTimeFormat("en-CA", { timeZone: "UTC", month: "short", day: "numeric" }).format(new Date(`${ymd(now)}T12:00:00Z`));
  assert.ok((await page.locator("#work .mstat").first().innerText()).includes(`to ${ends}`), `starting tomorrow means today, ${ends}, is the last day`);
  ok("Pay: a guessed pay period says so, and starting tomorrow puts today in the period that is ending");
  await open("ask"); await tell("Switch to light mode");
  await page.waitForTimeout(300); assert.equal(await page.locator("html").getAttribute("data-theme"), "light");
  await page.locator(".msg.assistant").last().locator(".made.change button", { hasText: "Undo" }).click(); await page.waitForTimeout(500);
  assert.equal(await page.locator("html").getAttribute("data-theme"), "dark", "Undo brings the old look back");
  ok("Ask: “Change my pay for today to double time” is done, shows on the Pay page and goes back; the look changes and Undo restores it");

  // ---- Open in Gmail, on an iPhone and on a computer. The link is caught instead of followed: there is no Gmail app here.
  for (const phone of [true, false]) {
    const c2 = await browser.newContext({ viewport: phone ? { width: 440, height: 956 } : { width: 1280, height: 800 }, hasTouch: phone, isMobile: phone, colorScheme: "dark", ...(phone ? { userAgent: "Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Mobile/15E148" } : {}) });
    const p2 = await c2.newPage() as unknown as Page & { evaluate<T>(f: () => T): Promise<T>; route(u: string, f: (r: never) => unknown): Promise<void> }; p2.setDefaultTimeout(6000); p2.on("pageerror", (e: never) => errors.push(String(e)));
    await p2.addInitScript(() => {
      localStorage.setItem("opus-opening", "seen");
      document.addEventListener("click", (e) => { const a = (e.target as Element).closest?.("a[href]"); if (a && /gmail|google/.test(a.getAttribute("href")!)) { e.preventDefault(); (window as unknown as { went: string }).went = `${a.getAttribute("target") ?? "same"} ${a.getAttribute("href")}`; } });
      window.open = (() => { const t = { location: { href: "" }, opener: null, close() {} }; (window as unknown as { tab: unknown }).tab = t; return t; }) as never;
    });
    const went = () => p2.evaluate(() => { const w = window as unknown as { went?: string; tab?: { location: { href: string } } }; return w.went ?? (w.tab ? `tab ${w.tab.location.href}` : ""); });
    const openDraft = async (id: number) => {
      await p2.goto(`${url}?tab=today`); await p2.locator(".t-head").waitFor(); await p2.waitForTimeout(400); await p2.locator(".opening").waitFor({ state: "detached" });
      await p2.waitForTimeout(300);
      await p2.evaluate(() => { document.body.dispatchEvent(new KeyboardEvent("keydown", { key: "/", bubbles: true })); });
      const words = id === 1 ? "Dinner Sunday" : "Admission fee"; await p2.locator(".palette input").fill(words); await p2.locator(".palette button, .palette [role=option]", { hasText: `${words}` }).first().click();
      await p2.locator(".to-gmail .btn").waitFor(); await p2.waitForTimeout(400);
    };
    await openDraft(1); await p2.locator(".to-gmail .btn").click();
    const reply = await went();
    if (phone) {
      assert.equal(reply, `same googlegmail://conversation/?conversationID=thread-f:${BigInt("0x18f0a1b2c3d4e5f6")}&account=alex@example.com`);
      await p2.locator(".to-gmail .link").click(); assert.match(await went(), /^same googlegmail:\/\/\/co\?to=sam%40example\.com&subject=Re%3A%20Dinner%20Sunday%3F&body=Hi%20Sam%2C%20Sunday%20works\.$/);
      if (shots) await p2.screenshot({ path: `${shots}/live-gmail.png` });
    } else assert.equal(reply, "_blank https://mail.google.com/mail/u/0/#drafts?compose=18f0");
    // words you just typed are saved before Gmail opens
    await openDraft(2); await p2.locator(".letter .textbtn").click(); await p2.locator(".draft-editor textarea").fill(phone ? "Hello,\n\nIs it $45 & up?" : "Is it $50?"); await p2.evaluate(() => { delete (window as unknown as { went?: string }).went; });
    await p2.locator(".to-gmail .btn").click(); await p2.waitForTimeout(700);
    assert.equal(await went(), phone ? "same googlegmail:///co?to=reg%40example.com&subject=Admission%20fee%20%26%20dates&body=Hello%2C%0D%0A%0D%0AIs%20it%20%2445%20%26%20up%3F" : "tab https://mail.google.com/mail/u/0/#drafts?compose=18f1");
    const kept = await (await fetch(`${url}api/state`)).json() as { drafts: { id: number; body: string }[] }; assert.match(kept.drafts.find((d) => d.id === 2)!.body, phone ? /\$45 & up/ : /\$50/);
    if (phone) {
      // Back from Gmail, where you sent it: Opus asks, takes it off the list and says so.
      await p2.route("**/api/drafts/2/check", (async (r: { fetch(): Promise<{ json(): Promise<{ drafts: { id: number }[] }> }>; fulfill(o: object): Promise<void> }) => { const b = await (await r.fetch()).json(); await r.fulfill({ json: { ...b, drafts: b.drafts.filter((d) => d.id !== 2) } }); }) as never);
      await p2.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); }); await p2.locator(".toast.show", { hasText: "Sent from Gmail" }).waitFor(); assert.equal(await p2.locator(".drawer").count(), 0);
      // The draft changed in Gmail while its drawer was open: the new words show, and closing does not put the old ones back.
      await openDraft(1);
      await p2.route("**/api/drafts/1/check", (async (r: { fetch(): Promise<{ json(): Promise<{ drafts: { id: number; body: string; version: string }[] }> }>; fulfill(o: object): Promise<void> }) => { const b = await (await r.fetch()).json(); await r.fulfill({ json: { ...b, drafts: b.drafts.map((d) => (d.id === 1 ? { ...d, body: "Changed in Gmail.", version: "9" } : d)) } }); }) as never);
      await p2.locator(".to-gmail .btn").click(); await p2.evaluate(() => { document.dispatchEvent(new Event("visibilitychange")); }); await p2.locator(".letter", { hasText: "Changed in Gmail." }).waitFor();
      await p2.locator(".drawer-top .icon-btn").click(); await p2.waitForTimeout(400);
      const after = await (await fetch(`${url}api/state`)).json() as { drafts: { id: number; version: string }[] }; assert.equal(after.drafts.find((d) => d.id === 1)!.version, iso(now - 2 * 3_600_000), "closing saved old words over the new ones");
    }
    await (c2 as unknown as { close(): Promise<void> }).close();
  }
  ok("Open in Gmail: the app on an iPhone, the website on a computer, typed words saved first; sent or changed there, Opus follows");

  // ---- the server goes away and comes back
  await open("today"); const code = await stop(server); assert.equal(code, 0, `a normal stop should end cleanly (exit ${code})`);
  await page.locator(".tabbar button", { hasText: "More" }).click(); await page.locator(".sheet-item", { hasText: "Refresh" }).click();
  await page.locator(".banner.offline").waitFor(); assert.ok(await page.locator(".ins").count(), "what was on screen must stay"); assert.equal(await page.locator(".banner", { hasText: "Sample data" }).count(), 0, "being offline must never show sample money");
  await shot("offline"); server = await serve(); await page.locator(".banner.offline button").click(); await page.locator(".banner.offline").waitFor({ state: "detached" });
  ok("The server stops cleanly; the page keeps your last real numbers, says so, and recovers");
  assert.deepEqual(errors, [], `page errors: ${errors.join(" | ")}`);
} finally {
  await browser.close(); if (server.exitCode === null) await stop(server);
  rmSync(dir, { recursive: true, force: true });
}
console.log(`\nlive check passed (${done} journeys)`);
process.exit();

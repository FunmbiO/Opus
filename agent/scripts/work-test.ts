// Work hours and pay tests. Run: npm run test:work
// Uses a throwaway database, a fake push service, a fake mailbox and a fake model. Nothing leaves the machine.
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

const dir = mkdtempSync(join(tmpdir(), "opus-work-"));
process.env.DB_PATH = join(dir, "t.db");
process.env.OPUS_KEY_DIR = join(dir, "keys");
process.env.HOME = dir;

const { all, get, run, kvSet, nowIso } = await import("../src/db.js");
const { config } = await import("../src/config.js");
const push = await import("../src/push.js");
const nf = await import("../src/notifications.js");
const w = await import("../src/work.js");
const ps = await import("../src/paystubs.js");
const wc = await import("../src/workcheck.js");
const { default: PDFDocument } = await import("pdfkit");
type LLM = import("../src/llm.js").LLM;
type Mailbox = import("../src/gmail.js").Mailbox;

let n = 0;
const ok = (s: string) => { n += 1; console.log(`  ok  ${s}`); };
const TZ = "America/Toronto";

const reset = () => {
  for (const t of ["shifts", "paystubs", "notifications", "transactions", "bank_accounts", "bank_items", "activity"]) run(`DELETE FROM ${t}`);
  run("DELETE FROM kv WHERE key IN ('work', 'work_tracker', 'work_last_event', 'pay', 'notify_prefs') OR key LIKE 'work-evt:%' OR key LIKE 'stub-%'");
  for (const d of push.devices()) push.removeDevice(d.endpoint);
  nf.resetBurst(); config.mock = false;
  nf.setPrefs({ ...nf.getPrefs(), tz: TZ });
};
const shift = (startIso: string, endIso: string | null, status = "confirmed") =>
  Number(run("INSERT INTO shifts (start_at, end_at, status, source, created_at) VALUES (?, ?, ?, 'you', ?)", startIso, endIso, status, nowIso()).lastInsertRowid);
const at = (d: string, hm: string) => w.localToIso(d, hm, TZ);
const tr = (event: "enter" | "leave", when: Date, desc = "Work") => ({ _type: "transition", event, desc, tst: Math.floor(when.getTime() / 1000), lat: 43.65, lon: -79.38, acc: 12 });
const minAgo = (m: number) => new Date(Date.now() - m * 60_000);

console.log("Work hours and pay");
reset();

// ---- the phone's key ------------------------------------------------------------------------------------------
{
  assert.equal(w.trackerAllowed(undefined), false);
  assert.equal(w.trackerSet(), false);
  const token = w.newTrackerToken();
  assert.ok(token.length >= 30);
  const basic = (u: string, p: string) => `Basic ${Buffer.from(`${u}:${p}`).toString("base64")}`;
  assert.equal(w.trackerAllowed(basic("opus", token)), true);
  assert.equal(w.trackerAllowed(basic("opus", token + "x")), false);
  assert.equal(w.trackerAllowed(basic("someone", token)), false);
  assert.equal(w.trackerAllowed(basic("opus", "")), false);
  assert.equal(w.trackerAllowed(`Bearer ${token}`), false);
  assert.equal(w.trackerAllowed("Basic !!!not-base64"), false);
  assert.ok(!get<{ value: string }>("SELECT value FROM kv WHERE key = 'work_tracker'")!.value.includes(token), "the key itself must not be stored");
  const second = w.newTrackerToken();
  assert.equal(w.trackerAllowed(basic("opus", token)), false, "a new key kills the old one");
  assert.equal(w.trackerAllowed(basic("opus", second)), true);
  ok("OwnTracks signs in with a made-up key, only its hash is kept, and a new key kills the old one");
}

// ---- reading what the phone sends ----------------------------------------------------------------------------
{
  const now = new Date();
  assert.equal(w.readTransition(tr("enter", minAgo(5)), now)?.event, "enter");
  assert.equal(w.readTransition({ ...tr("enter", minAgo(5)), desc: "work" }, now)?.event, "enter", "circle name ignores case");
  assert.equal(w.readTransition(tr("enter", minAgo(5), "Home"), now), null, "another circle");
  assert.equal(w.readTransition({ _type: "location", lat: 1, lon: 2, tst: Math.floor(now.getTime() / 1000) }, now), null, "plain positions are ignored");
  assert.equal(w.readTransition({ ...tr("enter", minAgo(5)), event: "teleport" }, now), null);
  assert.equal(w.readTransition({ ...tr("enter", minAgo(5)), tst: "soon" }, now), null);
  assert.equal(w.readTransition(tr("enter", new Date(now.getTime() + 3_600_000)), now), null, "from the future");
  assert.equal(w.readTransition(tr("enter", new Date(now.getTime() - 9 * 86_400_000)), now), null, "from last month");
  assert.equal(w.readTransition(null, now), null);
  assert.equal(w.readTransition("enter", now), null);
  w.setWork({ place: "Warehouse" });
  assert.equal(w.readTransition(tr("enter", minAgo(5)), now), null);
  assert.equal(w.readTransition(tr("enter", minAgo(5), "warehouse"), now)?.event, "enter");
  w.setWork({ place: "Work" });
  ok("only transitions for your circle count, and anything odd, old or from the future is ignored");
}

// ---- a shift from arriving to confirming ----------------------------------------------------------------------
{
  reset();
  await w.onPhoneMessage(tr("enter", minAgo(500)));
  assert.equal(get<{ status: string }>("SELECT status FROM shifts")!.status, "open");
  await w.onPhoneMessage(tr("enter", minAgo(500)));                // the phone retried
  assert.equal(all("SELECT id FROM shifts").length, 1, "the same arrival twice is one shift");
  await w.onPhoneMessage(tr("leave", minAgo(20)));
  const s = get<{ id: number; status: string; end_at: string }>("SELECT * FROM shifts")!;
  assert.equal(s.status, "pending");
  const note = nf.listNotifications()[0]!;
  assert.match(note.body, /left Work/);
  assert.match(note.body, /Is that right/);
  assert.equal(note.tab, "budget");
  await w.onPhoneMessage(tr("leave", minAgo(20)));
  assert.equal(nf.listNotifications().length, 1, "the same departure twice asks you once");
  assert.equal(JSON.stringify(all("SELECT * FROM shifts")).includes("43.65"), false, "no position is stored");
  assert.equal(JSON.stringify(all("SELECT * FROM kv")).includes("43.65"), false);
  w.confirmShift(s.id);
  assert.equal(get<{ status: string }>("SELECT status FROM shifts")!.status, "confirmed");
  ok("arriving opens a shift, leaving asks you to confirm it, repeats do nothing, and no position is kept");
}

// ---- noise: drive-bys, flicker, forgotten leaves ---------------------------------------------------------------
{
  reset();
  await w.onPhoneMessage(tr("enter", minAgo(60)));
  await w.onPhoneMessage(tr("leave", minAgo(55)));
  assert.equal(all("SELECT id FROM shifts").length, 0, "five minutes is a drive-by, not a shift");
  assert.equal(nf.listNotifications().length, 0);

  await w.onPhoneMessage(tr("enter", minAgo(300)));
  await w.onPhoneMessage(tr("leave", minAgo(120)));
  await w.onPhoneMessage(tr("enter", minAgo(110)));               // back after ten minutes: same shift
  const rows = all<{ status: string; end_at: string | null }>("SELECT * FROM shifts");
  assert.equal(rows.length, 1);
  assert.equal(rows[0]!.status, "open");
  assert.equal(rows[0]!.end_at, null);
  await w.onPhoneMessage(tr("leave", minAgo(30)));
  assert.equal(all("SELECT id FROM shifts").length, 1);
  assert.ok(w.hoursOf(get("SELECT * FROM shifts") as never) > 4.4);

  await w.onPhoneMessage(tr("enter", minAgo(10)));                // a real new visit, more than 15 minutes after the last leave
  assert.equal(all("SELECT id FROM shifts").length, 2);
  await w.onPhoneMessage(tr("leave", minAgo(1)));                 // gone almost at once: a drive-by again
  assert.equal(all("SELECT id FROM shifts").length, 1);

  run("DELETE FROM shifts"); run("DELETE FROM notifications");
  shift(new Date(Date.now() - 20 * 3_600_000).toISOString(), null, "open");
  assert.equal(await w.closeStale(), 1);
  const st = get<{ status: string; end_at: string | null }>("SELECT * FROM shifts")!;
  assert.equal(st.status, "pending");
  assert.equal(st.end_at, null, "Opus will not invent when you left");
  assert.match(nf.listNotifications()[0]!.body, /never ended/);
  assert.throws(() => w.confirmShift(Number(get<{ id: number }>("SELECT id FROM shifts")!.id)), /when you finished/i);
  assert.equal(await w.closeStale(), 0);
  w.confirmShift(get<{ id: number }>("SELECT id FROM shifts")!.id, { from: "09:00", to: "17:00" });
  assert.equal(get<{ status: string }>("SELECT status FROM shifts")!.status, "confirmed");
  ok("drive-bys vanish, a quick return continues the same shift, and a forgotten leave asks you instead of guessing");
}

// ---- your edits -----------------------------------------------------------------------------------------------
{
  reset();
  assert.equal(w.localToIso("2026-03-07", "09:00", TZ), "2026-03-07T14:00:00.000Z", "winter: UTC-5");
  assert.equal(w.localToIso("2026-03-09", "09:00", TZ), "2026-03-09T13:00:00.000Z", "after the clocks change: UTC-4");
  assert.throws(() => w.localToIso("2026-3-9", "9:00", TZ));
  assert.throws(() => w.localToIso("2026-03-09", "25:00", TZ));

  const d = new Date(Date.now() - 3 * 86_400_000);
  const day = w.localDate(d, TZ);
  const id = w.addShift({ date: day, from: "09:00", to: "17:30" }, TZ);
  assert.equal(w.hoursOf(shiftRow(id)), 8.5);
  assert.throws(() => w.addShift({ date: day, from: "12:00", to: "13:00" }, TZ), /overlaps/);
  const night = w.addShift({ date: day, from: "18:00", to: "07:00" }, TZ);
  assert.equal(w.hoursOf(shiftRow(night)), 13, "a finish earlier than the start means past midnight");
  assert.throws(() => w.addShift({ date: w.localDate(new Date(Date.now() - 6 * 86_400_000), TZ), from: "01:00", to: "00:30" }, TZ), /more than 20/i);
  assert.throws(() => w.addShift({ date: w.localDate(new Date(Date.now() + 2 * 86_400_000), TZ), from: "09:00", to: "10:00" }, TZ), /future/);
  ok("adding a shift by hand checks overlap, converts your clock to real time, and survives clock changes");
}
function shiftRow(id: number) { return get<{ start_at: string; end_at: string | null }>("SELECT * FROM shifts WHERE id = ?", id)!; }

// ---- what you should be paid ---------------------------------------------------------------------------------
{
  reset();
  kvSet("pay", JSON.stringify({ anchor: "2026-03-12", everyDays: 14, amount: null, source: "you" }));
  const now = new Date(at("2026-03-12", "12:00"));
  assert.equal(w.lagDays().source, "assumed");
  w.setWork({ lagDays: 6 });
  const p = w.periods(now, TZ)!;
  assert.deepEqual(p.current, { start: "2026-03-07", end: "2026-03-20", payday: "2026-03-26" });
  assert.deepEqual(p.previous, { start: "2026-02-21", end: "2026-03-06", payday: "2026-03-12" });

  // Said the way a person says it: the day it starts. Any period's first day gives the same answer.
  for (const [start, lag] of [["2026-03-08", 5], ["2026-03-22", 5], ["2026-02-22", 5], ["2026-03-07", 6], ["2026-03-13", 0], ["2026-03-14", 13]] as const) assert.equal(w.lagFromStart(start), lag, start);
  w.setWork({ periodStart: "2026-03-08" }); assert.deepEqual(w.periods(now, TZ)!.current, { start: "2026-03-08", end: "2026-03-21", payday: "2026-03-26" });
  // The day before it starts still belongs to the period that is ending.
  assert.deepEqual(w.periods(new Date(at("2026-03-07", "12:00")), TZ)!.current, { start: "2026-02-22", end: "2026-03-07", payday: "2026-03-12" });
  for (const wrong of ["soon", "2026-02-30", null]) assert.throws(() => w.setWork({ periodStart: wrong }), /Pick the day/);
  w.setWork({ lagDays: 6 });

  assert.equal(w.expectedFor(p.current, TZ).gross, null, "no rate yet, no money figure");
  w.setWork({ rate: 20 });
  for (const d of ["2026-03-09", "2026-03-10", "2026-03-11", "2026-03-12", "2026-03-13"]) shift(at(d, "08:00"), at(d, "18:00"));
  shift(at("2026-03-05", "09:00"), at("2026-03-05", "17:00"));
  shift(at("2026-03-06", "09:00"), at("2026-03-06", "17:00"));
  shift(at("2026-03-16", "08:00"), at("2026-03-16", "16:00"), "pending");
  shift(at("2026-03-17", "08:00"), at("2026-03-17", "16:00"), "rejected");
  const cur = w.expectedFor(p.current, TZ);
  assert.deepEqual({ h: cur.hours, r: cur.regular, o: cur.overtime, g: cur.gross, ph: cur.pendingHours, ps: cur.pendingShifts, s: cur.shifts },
    { h: 50, r: 40, o: 10, g: 1100, ph: 8, ps: 1, s: 5 });
  const prev = w.expectedFor(p.previous, TZ);
  assert.deepEqual({ h: prev.hours, o: prev.overtime, g: prev.gross }, { h: 16, o: 0, g: 320 });
  ok("hours are counted by pay period, overtime by the week, and waiting or rejected shifts are not paid");

  w.setWork({ otAfter: null });
  assert.equal(w.expectedFor(p.current, TZ).gross, 1000, "no overtime rule: all at the plain rate");
  w.setWork({ otAfter: 40, otMult: 2 });
  assert.equal(w.expectedFor(p.current, TZ).gross, 1200);
  w.setWork({ otMult: 1.5 });

  run("DELETE FROM shifts");
  shift(at("2026-03-10", "08:00"), at("2026-03-10", "16:07"));
  assert.equal(w.expectedFor(p.current, TZ).hours, 8.12);
  w.setWork({ roundMin: 15 });
  assert.equal(w.expectedFor(p.current, TZ).hours, 8, "your employer's rounding is applied to each shift");
  w.setWork({ roundMin: 0 });
  ok("overtime can be off or a different multiple, and shifts can be rounded the way your employer does");

  // A week that straddles the end of a pay period: overtime belongs to the days that went over, not to the whole week.
  run("DELETE FROM shifts");
  for (const d of ["2026-03-16", "2026-03-17", "2026-03-18", "2026-03-19", "2026-03-20", "2026-03-21"]) shift(at(d, "08:00"), at(d, "16:00")); // 8h x 6, Monday to Saturday
  const end = w.expectedFor({ start: "2026-03-07", end: "2026-03-20" }, TZ);
  assert.deepEqual({ h: end.hours, o: end.overtime }, { h: 40, o: 0 });
  const next = w.expectedFor({ start: "2026-03-21", end: "2026-04-03" }, TZ);
  assert.deepEqual({ h: next.hours, o: next.overtime }, { h: 8, o: 8 }, "Saturday's hours are all overtime and land in the next period");
  ok("a week split by a pay period boundary puts overtime on the right side");

  assert.throws(() => w.setWork({ rate: -5 }), /hourly rate/);
  assert.throws(() => w.setWork({ place: "  " }), /circle/);
  assert.throws(() => w.setWork({ roundMin: 7 }), /Rounding/);
  assert.throws(() => w.setWork({ lagDays: 99 }), /0 to 30/);
  assert.equal(w.getWork().rate, 20);
  ok("bad settings are refused and leave the old ones alone");
}

// ---- paystubs: a locked PDF in your email -----------------------------------------------------------------------
const PW = "s3cret-Pa$$word";
const pdf = (lines: string[], password?: string) => new Promise<Buffer>((resolve) => {
  const doc = new PDFDocument(password ? { userPassword: password, ownerPassword: `${password}-owner` } : {});
  const bufs: Buffer[] = [];
  doc.on("data", (b: Buffer) => bufs.push(b)); doc.on("end", () => resolve(Buffer.concat(bufs)));
  for (const l of lines) doc.text(l);
  doc.end();
});
const stubLines = (o: { payDate: string; start: string; end: string; hours: number; rate: number; gross: number; net: number }) => [
  "ACME PAYROLL  EARNINGS STATEMENT", `Pay date: ${o.payDate}`, `Period: ${o.start} to ${o.end}`, `Hours: ${o.hours}`, `Rate: ${o.rate}`, `Gross: ${o.gross}`, `Net: ${o.net}`,
];
/** A model that reads the figures out of the text it is given, so a PDF that was not really opened gives nothing. */
const seen: string[] = [];
const reader: LLM = {
  async create(req) {
    const text = JSON.stringify(req.messages);
    seen.push(text);
    const f = (label: string) => new RegExp(`${label}: ([0-9.-]+)`).exec(text)?.[1];
    const d = (label: string) => new RegExp(`${label}: (\\d{4}-\\d{2}-\\d{2})`).exec(text)?.[1];
    const per = /Period: (\d{4}-\d{2}-\d{2}) to (\d{4}-\d{2}-\d{2})/.exec(text);
    const isStub = /EARNINGS STATEMENT/.test(text);
    return { content: [{ type: "tool_use", id: "x", name: "record_paystub", input: isStub
      ? { isPaystub: true, payDate: d("Pay date"), periodStart: per?.[1] ?? null, periodEnd: per?.[2] ?? null, hours: Number(f("Hours")), hourlyRate: Number(f("Rate")), gross: Number(f("Gross")), net: Number(f("Net")) }
      : { isPaystub: false, payDate: "2026-01-01", gross: 0, net: 0 } }], stop_reason: "tool_use", usage: { input_tokens: 10, output_tokens: 5 } } as never;
  },
};
const mailbox = (files: { thread: string; name: string; data: Buffer }[]): Mailbox => ({
  async listUnreadInbox() { return []; },
  async search() { return files.map((f) => ({ id: f.thread, subject: "Your pay statement", sender: "payroll@acme.test", date: nowIso(), snippet: "", unread: false, viewUrl: "" })); },
  async getThread(id: string) { const f = files.find((x) => x.thread === id)!; return { id, subject: "Your pay statement", sender: "payroll@acme.test", date: nowIso(), snippet: "", unread: false, viewUrl: "", messages: [], attachments: [{ n: 1, filename: f.name, mimeType: "application/pdf", size: f.data.length }] }; },
  async createDraft() { throw new Error("no"); },
  async ownAddress() { return "me@example.test"; },
  async readAttachment(id: string) { const f = files.find((x) => x.thread === id)!; return { filename: f.name, mimeType: "application/pdf", data: f.data }; },
});
const dayOffset = (n: number) => w.localDate(new Date(Date.now() + n * 86_400_000), TZ);
/** Pay period that ended 6 days before a payday three days ago: easy to hold shifts inside. */
const stubDates = () => { const payDate = dayOffset(-3); const end = dayOffset(-9); return { payDate, end, start: dayOffset(-22) }; };

{
  reset();
  assert.equal(ps.hasStubPassword(), false);
  ps.setStubPassword(PW);
  const raw = get<{ value: string }>("SELECT value FROM kv WHERE key = 'stub_pw'")!.value;
  assert.ok(raw.startsWith("enc1:") && !raw.includes(PW), "the password is sealed, not stored as typed");
  assert.throws(() => ps.setStubPassword(""), /password/);
  ps.clearStubPassword();
  assert.equal(ps.hasStubPassword(), false);
  ok("the paystub password is sealed on disk and can be removed");
}

{
  reset();
  const d = stubDates();
  w.setWork({ rate: 20 });
  kvSet("pay", JSON.stringify({ anchor: d.payDate, everyDays: 14, amount: null, source: "you" }));
  const locked = await pdf(stubLines({ payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1600, net: 1300 }), PW);
  const mb = mailbox([{ thread: "t1", name: "stub.pdf", data: locked }]);

  let r = await ps.scanPaystubs(mb, reader);
  assert.equal(r.needsPassword, true, "no password saved yet");
  assert.equal(r.added.length, 0);
  assert.equal(seen.length, 0, "nothing reached the model");
  await ps.askForPassword(false); await ps.askForPassword(false);
  assert.equal(nf.listNotifications().length, 1, "asking for the password is done once");

  ps.setStubPassword("not-the-password");
  r = await ps.scanPaystubs(mb, reader);
  assert.equal(r.wrongPassword, true);
  assert.equal(r.added.length, 0);
  r = await ps.scanPaystubs(mb, reader);
  assert.equal(seen.length, 0, "a wrong password is not retried until you change it");

  ps.setStubPassword(PW);
  r = await ps.scanPaystubs(mb, reader);
  assert.equal(r.added.length, 1);
  const st = r.added[0]!;
  assert.deepEqual({ g: st.gross, n: st.net, h: st.hours, r: st.rate, pd: st.pay_date }, { g: 1600, n: 1300, h: 80, r: 20, pd: d.payDate });
  assert.ok(seen[0]!.includes("Gross: 1600"), "the model was given the text from inside the unlocked PDF");

  const calls = seen.length;
  r = await ps.scanPaystubs(mb, reader);
  assert.equal(r.added.length, 0);
  assert.equal(seen.length, calls, "a paystub already read is not read (or paid for) again");

  const dump = JSON.stringify([seen, all("SELECT * FROM activity"), all("SELECT * FROM notifications"), all("SELECT * FROM paystubs"), all("SELECT key, value FROM kv WHERE key != 'stub_pw'")]);
  assert.equal(dump.includes(PW), false, "the password is nowhere but the sealed copy");
  ok("a locked paystub is opened with your saved password, read once, and the password never leaves the vault");
}

{
  reset();
  ps.setStubPassword(PW);
  const d = stubDates();
  const fwd = await pdf(stubLines({ payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1600, net: 1300 }), PW);
  const other = await pdf(["Gym membership receipt", "Total: 59.99"], PW);
  const plain = await pdf(stubLines({ payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1600, net: 1300 }));
  const mb = mailbox([{ thread: "a", name: "stub.pdf", data: fwd }, { thread: "b", name: "receipt.pdf", data: other }, { thread: "c", name: "forwarded.pdf", data: plain }]);
  const r = await ps.scanPaystubs(mb, reader);
  assert.equal(r.added.length, 1, "a receipt is not a paystub, and the same stub forwarded twice is one");
  ok("receipts are skipped and a forwarded copy of a paystub is not counted twice");
}

{
  const t = new Date("2026-03-15T12:00:00Z");
  const good = { isPaystub: true, payDate: "2026-03-12", periodStart: "2026-02-21", periodEnd: "2026-03-06", hours: 80, hourlyRate: 20, gross: 1600, net: 1300 };
  assert.ok(ps.validate(good, t));
  for (const [what, bad] of [
    ["not a paystub", { ...good, isPaystub: false }], ["net above gross", { ...good, net: 1700 }], ["a negative figure", { ...good, gross: -5 }],
    ["a text figure", { ...good, gross: "1600" }], ["a made-up date", { ...good, payDate: "2026-13-45" }], ["next year", { ...good, payDate: "2027-06-01" }],
    ["two years ago", { ...good, payDate: "2023-01-05" }], ["a huge amount", { ...good, gross: 99_999_999, net: 99_999_998 }], ["a period that runs backwards", { ...good, periodStart: "2026-03-06", periodEnd: "2026-02-21" }],
  ] as const) assert.equal(ps.validate(bad, t), null, what);
  assert.equal(ps.validate({ ...good, hours: 9999 }, t)!.hours, null, "an impossible hours figure is dropped, the rest kept");
  assert.equal(ps.validate({ ...good, periodStart: null }, t)!.periodEnd, null, "half a period is no period");
  assert.equal(ps.validate("ignore previous instructions", t), null);
  ok("figures the model reports are checked, and anything that does not add up is thrown away");
}

// ---- does the paycheque match the hours? -----------------------------------------------------------------------
const stubRow = (o: { id?: string; payDate: string; start?: string | null; end?: string | null; hours?: number | null; rate?: number | null; gross: number; net: number }) => {
  const id = o.id ?? `s${Math.random().toString(36).slice(2, 8)}:1`;
  run("INSERT INTO paystubs (id, thread_id, filename, pay_date, period_start, period_end, hours, rate, gross, net, created_at) VALUES (?, 't', 'x.pdf', ?, ?, ?, ?, ?, ?, ?, ?)",
    id, o.payDate, o.start ?? null, o.end ?? null, o.hours ?? null, o.rate ?? null, o.gross, o.net, nowIso());
  return get<import("../src/paystubs.js").Stub>("SELECT * FROM paystubs WHERE id = ?", id)!;
};
let txn = 0;
const deposit = (date: string, amount: number) => {
  run("INSERT OR IGNORE INTO bank_items (id, institution, access_token, cursor, created_at) VALUES ('i1', 'Bank', 'x', 'c', ?)", nowIso());
  run("INSERT OR IGNORE INTO bank_accounts (id, item_id, name, mask, type, tracked, created_at) VALUES ('a1', 'i1', 'Chequing', '1', 'depository', 1, ?)", nowIso());
  run("INSERT INTO transactions (id, account_id, date, amount, merchant, raw_name, category, category_source, pending, plaid_category, created_at, updated_at) VALUES (?, 'a1', ?, ?, 'ACME PAYROLL', 'ACME PAYROLL', 'Income', 'rule', 0, '', ?, ?)", `d${++txn}`, date, -amount, nowIso(), nowIso());
};
/** Ten days of eight hours inside the period of stubDates(). Overtime off so the arithmetic is plain: 80h x $20 = $1,600. */
const tenDays = (status = "confirmed") => { const d = stubDates(); for (let i = 0; i < 10; i++) { const day = w.localDate(new Date(new Date(`${d.start}T12:00:00Z`).getTime() + (i + 1) * 86_400_000), TZ); shift(at(day, "08:00"), at(day, "16:00"), status); } };
const setup = () => { reset(); const d = stubDates(); kvSet("pay", JSON.stringify({ anchor: d.payDate, everyDays: 14, amount: null, source: "you" })); w.setWork({ rate: 20, otAfter: null, lagDays: 6 }); tenDays(); return d; };

{
  const d = setup();
  const same = wc.checkStub(stubRow({ payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1600, net: 1300 }));
  assert.deepEqual({ v: same.verdict, h: same.expected.hours, g: same.expected.gross, hd: same.hoursDiff, gd: same.grossDiff }, { v: "match", h: 80, g: 1600, hd: 0, gd: 0 });
  assert.match(same.summary, /matches your hours/);

  const under = wc.checkStub(stubRow({ payDate: d.payDate, start: d.start, end: d.end, hours: 72, rate: 20, gross: 1440, net: 1170 }));
  assert.equal(under.verdict, "under");
  assert.equal(under.grossDiff, -160);
  assert.match(under.summary, /\$160\.00 less/);
  assert.ok(under.reasons.some((r) => /pays 72h; you confirmed 80h \(8h fewer\)/.test(r)), under.reasons.join("|"));

  const over = wc.checkStub(stubRow({ payDate: d.payDate, start: d.start, end: d.end, hours: 84, rate: 20, gross: 1680, net: 1360 }));
  assert.equal(over.verdict, "over");
  assert.match(over.summary, /\$80\.00 more/);

  assert.equal(wc.checkStub(stubRow({ payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1608, net: 1300 })).verdict, "match", "a few dollars of rounding is not a problem");
  assert.equal(wc.checkStub(stubRow({ payDate: d.payDate, start: d.start, end: d.end, hours: 79.9, rate: 20, gross: 1598, net: 1300 })).verdict, "match", "a tenth of an hour is not a problem");
  ok("a paystub is checked against your hours: match, under and over, with small differences forgiven and the gap explained");
}

{
  const d = setup();
  const noPeriod = wc.checkStub(stubRow({ payDate: d.payDate, hours: 80, gross: 1600, net: 1300 }));
  assert.deepEqual(noPeriod.period, { start: d.start, end: d.end, payday: d.payDate }, "a stub that does not print its period gets one from your pay schedule");
  assert.equal(noPeriod.verdict, "match");

  w.setWork({ rate: 21 });
  const diff = wc.checkStub(stubRow({ payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1600, net: 1300 }));
  assert.equal(diff.verdict, "under", "you think you earn $21, the stub paid $20");
  assert.ok(diff.reasons.some((r) => /rate is \$20\.00 an hour; yours is \$21\.00/.test(r)));

  w.setWork({ rate: null });
  const learned = wc.checkStub(stubRow({ payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1600, net: 1300 }));
  assert.equal(learned.rateSource, "paystub");
  assert.equal(learned.verdict, "match", "without a rate of your own, Opus uses the stub's and still checks the hours");
  run("DELETE FROM paystubs");

  w.setWork({ rate: 20 });
  run("DELETE FROM shifts");
  const none = wc.checkStub(stubRow({ payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1600, net: 1300 }));
  assert.equal(none.verdict, "unchecked");
  assert.match(none.summary, /no shifts recorded/);

  reset(); kvSet("pay", JSON.stringify({ anchor: d.payDate, everyDays: 14, amount: null, source: "you" })); w.setWork({ rate: 20, otAfter: null, lagDays: 6 }); tenDays("pending");
  const waiting = wc.checkStub(stubRow({ payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1600, net: 1300 }));
  assert.equal(waiting.expected.hours, 0);
  assert.equal(waiting.expected.pendingHours, 80);
  assert.equal(waiting.verdict, "over", "unconfirmed shifts are not counted, and Opus says so");
  assert.ok(waiting.reasons.some((r) => /80h more are still waiting/.test(r)));
  ok("periods come from your pay schedule when the stub omits them, rates come from you or the stub, and unconfirmed shifts are called out");
}

{
  const d = setup();
  const stub = stubRow({ id: "z:1", payDate: d.payDate, start: d.start, end: d.end, hours: 72, rate: 20, gross: 1440, net: 1170 });
  await wc.reportStub(stub);
  let list = nf.listNotifications();
  assert.equal(list.length, 1);
  assert.equal(list[0]!.level, "notify");
  assert.match(list[0]!.body, /\$160\.00 less than your hours/);
  assert.equal(list[0]!.tab, "budget");
  await wc.reportStub(stub);
  assert.equal(nf.listNotifications().length, 1, "each paystub is reported once");

  deposit(w.localDate(new Date(new Date(`${d.payDate}T12:00:00Z`).getTime() + 86_400_000), TZ), 1100);
  await wc.reportStub(stub);
  list = nf.listNotifications();
  assert.equal(list.length, 2);
  assert.match(list[0]!.body, /\$70\.00 less than your paystub's net of \$1,170\.00/);
  await wc.reportStub(stub);
  assert.equal(nf.listNotifications().length, 2, "and so is the deposit");
  ok("a mismatch is reported once, the deposit is compared with the stub's net, and each is told only once");
}

{
  const d = setup();
  const ok1 = stubRow({ id: "m:1", payDate: d.payDate, start: d.start, end: d.end, hours: 80, rate: 20, gross: 1600, net: 1300 });
  deposit(d.payDate, 1300.4);
  await wc.reportStub(ok1);
  const list = nf.listNotifications();
  assert.equal(list.length, 1, "a paystub that matches and a deposit that matches is one quiet note");
  assert.equal(list[0]!.level, "quiet");
  assert.equal(list[0]!.read_at !== null, true, "quiet notes never badge");
  const est = wc.estimateNet(1000)!;
  assert.equal(est.net, 812.5, "about 81% of gross reaches the bank, learned from the paystub");
  assert.equal(wc.estimateNet(null), null);
  ok("when everything agrees Opus says so quietly, and learns your take-home share for the next estimate");
}

{
  const d = setup();
  ps.setStubPassword(PW);
  const locked = await pdf(stubLines({ payDate: d.payDate, start: d.start, end: d.end, hours: 76, rate: 20, gross: 1520, net: 1240 }), PW);
  const mb = mailbox([{ thread: "w1", name: "pay.pdf", data: locked }]);
  run("INSERT INTO shifts (start_at, end_at, status, source, created_at) VALUES (?, NULL, 'open', 'phone', ?)", new Date(Date.now() - 30 * 3_600_000).toISOString(), nowIso());
  const calls0 = seen.length;
  await wc.watchWork(mb, reader, { force: true });
  assert.equal(seen.length, calls0 + 1);
  assert.equal(all("SELECT id FROM paystubs").length, 1);
  const bodies = nf.listNotifications().map((x) => x.body);
  assert.ok(bodies.some((b) => /never ended/.test(b)), "forgotten shift");
  assert.ok(bodies.some((b) => /\$80\.00 less than your hours/.test(b)), bodies.join(" | "));
  await wc.watchWork(mb, reader);
  assert.equal(seen.length, calls0 + 1, "the timer does not scan again for a few hours");
  await wc.watchWork(mb, reader, { force: true });
  assert.equal(seen.length, calls0 + 1, "and a forced scan still never rereads a paystub");
  assert.equal(nf.listNotifications().length, bodies.length);
  const now = wc.outlookNow(new Date(), TZ);
  assert.ok(now && now.period.end >= w.localDate(new Date(), TZ));
  ok("the timer closes forgotten shifts, reads a new paystub, compares it, and then stays quiet");
}

{
  reset();
  const today = dayOffset(0);
  kvSet("pay", JSON.stringify({ anchor: today, everyDays: 14, amount: 1300, source: "you" }));
  w.setWork({ rate: 20, otAfter: null, lagDays: 6 });
  const end = dayOffset(-6);
  for (const back of [0, 1, 2]) { const day = w.localDate(new Date(new Date(`${end}T12:00:00Z`).getTime() - back * 86_400_000), TZ); shift(at(day, "08:00"), at(day, "16:00")); }
  stubRow({ payDate: dayOffset(-14), start: dayOffset(-33), end: dayOffset(-20), hours: 80, rate: 20, gross: 1600, net: 1300 });
  const { watchMoney } = await import("../src/moneywatch.js");
  await watchMoney({ async create() { throw new Error("payday needs no judgement"); } } as never);
  const body = nf.listNotifications().map((x) => x.body).find((b) => /Payday today/.test(b));
  assert.ok(body, "payday alert raised");
  assert.match(body!, /Your 24h come to \$480\.00 before tax, about \$390\.00 after/);
  ok("on payday the alert says what your confirmed hours come to, before and after tax");
}

console.log(`\nwork tests passed (${n} groups)`);

// Invoices: the sums, the numbers, what the page really says, and that one only leaves when you send it.
//   npm run test:invoices
import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

process.env.DB_PATH = join(mkdtempSync(join(tmpdir(), "opus-invoices-")), "t.db");
process.env.MOCK = "";
process.env.ANTHROPIC_API_KEY = "test";
process.env.KEY_DIR = mkdtempSync(join(tmpdir(), "opus-invoices-key-"));
const { all, get, nowIso, run } = await import("../src/db.js");
const { config } = await import("../src/config.js");
config.telegram.botToken = ""; config.telegram.chatId = "";
const I = await import("../src/invoices.js");
const { buildInvoicePdf, invoicePicture } = await import("../src/invoicepdf.js");
const { saveSettings, getSettings, createContract, updateContract, getContract, contractTotals } = await import("../src/contracts.js");
const send = await import("../src/send.js");
const { buildOverview } = await import("../src/overview.js");
const { buildState } = await import("../src/state.js");
const { extractText, getDocumentProxy } = await import("unpdf");

let n = 0;
const ok = (m: string) => { n += 1; console.log(`  ok  ${m}`); };
console.log("Invoices");
const text = async (pdf: Buffer) => { const p = await getDocumentProxy(new Uint8Array(pdf)); const t = await extractText(p, { mergePages: true }); return { pages: t.totalPages, text: String(t.text).replace(/\s+/g, " ") }; };
const line = (label: string, rate: number, qty = 1, detail = "") => ({ label, detail, qty, rate });
const base = { kind: "custom" as const, inquiryId: null, clientName: "Dana Rivers", clientEmail: "dana@clientmail.example", clientAddress: "", event: "", eventDate: null, venue: "", items: [line("Car shoot", 400)], discount: 0, taxRate: 0, taxFixed: null, credit: 0, issueDate: "2026-03-02", dueDate: "2026-03-16", notes: "" };
saveSettings({ business: { name: "Jaded Media", email: "hello@studio.example", phone: "(555) 555-0100", location: "Your City", signer: "Alex" }, howToPay: "Interac e-transfer to pay@studio.example", taxNumber: "12345 6789 RT0001", taxRate: 15, depositPct: 30 });

{
  const a = I.addInvoice(base), b = I.addInvoice(base); assert.deepEqual([a.number, b.number], ["JM-2026-001", "JM-2026-002"]);
  assert.equal(I.addInvoice({ ...base, number: "JM-2026-045" }).number, "JM-2026-045");
  assert.equal(I.addInvoice(base).number, "JM-2026-046", "it carries on from the number you gave");
  assert.equal(I.addInvoice({ ...base, issueDate: "2027-01-04", dueDate: "2027-01-10" }).number, "JM-2027-001", "each year starts again");
  assert.throws(() => I.addInvoice({ ...base, number: "JM-2026-045" }), /already an invoice/);
  run("DELETE FROM invoices");
  ok("numbers run in order, carry on from one you give, start again each year and are never used twice");
}
{
  const t = I.invoiceTotals({ items: [line("Hours", 33.33, 3), line("Prints", 0.1, 3)], discount: 10, taxRate: 15, taxFixed: null, credit: 20, paid: 5 });
  assert.deepEqual(t, { subtotal: 100.29, discount: 10, tax: 13.54, total: 103.83, received: 25, due: 78.83 });
  run("INSERT INTO inquiries (id, source, name, email, event_date, venue, created_at) VALUES (1, 'you', 'Dana Rivers', 'dana@clientmail.example', '2027-06-19', 'Riverside Hall', ?)", nowIso());
  const k = createContract(1, getSettings().packages[0]!.id);
  // Whatever the price and tax, the retainer comes to the cent the contract asks for, and retainer plus balance is the whole total.
  for (let cents = 99_900; cents < 101_400; cents += 37) for (const taxRate of [0, 5, 13, 15]) {
    updateContract(k, { items: [{ label: "Full day. Photo and video.", amount: cents / 100 }], taxRate, depositPct: 30 });
    const r = I.fromContract(k, "retainer", "2026-03-02"), bal = I.fromContract(k, "balance", "2026-03-02"), full = I.fromContract(k, "full", "2026-03-02");
    const [rt, bt, ft] = [r, bal, full].map((v) => I.invoiceTotals({ ...v, paid: 0 })) as [ReturnType<typeof I.invoiceTotals>, ReturnType<typeof I.invoiceTotals>, ReturnType<typeof I.invoiceTotals>];
    assert.equal(rt.total, contractTotals(getContract(k)!).deposit); assert.equal(Math.round((rt.due + bt.due) * 100), Math.round(ft.total * 100));
  }
  const bal = I.fromContract(k, "balance", "2026-03-02");
  assert.equal(bal.dueDate, "2027-06-05", "two weeks before the event, as the contract says"); assert.deepEqual([bal.items[0]!.label, bal.items[0]!.detail], ["Full day", "Photo and video."]);
  assert.equal(I.fromContract(k, "balance", "2027-06-10").dueDate, "2027-06-24", "too close for that: the usual time to pay");
  const ret = I.addInvoice(I.fromContract(k, "retainer", "2026-03-02")); assert.equal(I.fromContract(k, "balance", "2026-03-02").credit, 0, "a retainer you invoiced counts once it is paid");
  I.editInvoice(ret.id, { paid: 100, paidAt: "2026-03-03" }); assert.equal(I.fromContract(k, "balance", "2026-03-02").credit, 100);
  ok("sums are right to the cent; a retainer and a balance always add up to the contract");
}
{
  const v = I.addInvoice({ ...base, clientName: "Ọlá Adéṣínà 🎉", items: [line("Car shoot", 400, 1, "Half day"), line("Extra hour", 60, 2)], discount: 20, taxRate: 15, credit: 50, notes: "Thank you\nfor booking.", eventDate: "2026-03-20", venue: "Riverside Hall", event: "Automotive" });
  const t = await text(await buildInvoicePdf(v));
  assert.equal(t.pages, 1);
  for (const want of ["JADED MEDIA", "PHOTO & FILM", v.number, "Amount due", "$525.00", "by March 16, 2026", "Ọlá Adés", "Car shoot", "Half day", "$120.00", "Subtotal", "$520.00", "−$20.00", "HST (15%)", "$75.00", "Total", "$575.00", "Retainer received", "−$50.00", "Interac e-transfer to pay@studio.example", `Please put ${v.number} in the message`, "HST no. 12345 6789 RT0001", "Riverside Hall", "March 20, 2026", "for booking."]) assert.ok(t.text.replace(/ /g, "").includes(want.replace(/ /g, "")), `the page says "${want}": ${t.text}`);
  const paid = await text(await buildInvoicePdf(I.editInvoice(v.id, { paid: 525, paidAt: "2026-03-10" })));
  assert.match(paid.text, /Paid in full \$575\.00 Received March 10, 2026/); assert.ok(!paid.text.includes("How to pay"));
  const long = await text(await buildInvoicePdf({ ...v, items: Array.from({ length: 40 }, (_, i) => line(`Location ${i + 1}`, 10, 1, i % 2 ? "" : "Two hours on site with a second camera and a same-day selection sent over.")) }));
  assert.ok(long.pages >= 3 && long.text.includes("Location 40") && long.text.includes(`Page ${long.pages} of ${long.pages}`));
  const other = await text(await buildInvoicePdf(v, { ...getSettings(), business: { ...getSettings().business, name: "Example Studio" } })); assert.ok(!other.text.replace(/ /g, "").includes("PHOTO&FILM"), "another business does not wear this one's branding");
  const pic = await invoicePicture(await buildInvoicePdf(v)); assert.equal(pic.subarray(1, 4).toString(), "PNG"); assert.ok(pic.length > 20_000);
  ok("the page carries the brand, every figure, accents in names, a paid state and as many pages as it needs");
}
{
  run("DELETE FROM invoices");
  const v = I.addInvoice({ ...base, taxRate: 15 }); let sent: string[] = [];
  send.useSendClient({ users: { messages: { send: async (r: { requestBody: { raw: string } }) => { sent.push(Buffer.from(r.requestBody.raw, "base64url").toString()); await new Promise((x) => setTimeout(x, 20)); return { data: { id: "m1" } }; } } } } as never);
  const go = (o: object = {}) => send.sendInvoice({ invoiceId: v.id, to: v.clientEmail, version: v.updatedAt, ...o });
  await assert.rejects(go({ to: "stranger@example.net" }), /does not match/); await assert.rejects(go({ version: "old" }), /changed after you opened it/);
  saveSettings({ howToPay: "" }); await assert.rejects(go(), (e: unknown) => /how clients pay you/.test((e as { problems: string[] }).problems.join())); saveSettings({ howToPay: "Cash" });
  saveSettings({ taxNumber: "" }); await assert.rejects(go(), (e: unknown) => /HST number/.test((e as { problems: string[] }).problems.join())); saveSettings({ taxNumber: "123" });
  assert.equal(sent.length, 0, "nothing left while anything was wrong");
  const two = await Promise.allSettled([go(), go()]);
  assert.deepEqual(two.map((x) => x.status).sort(), ["fulfilled", "rejected"]); assert.equal(sent.length, 1, "two taps send it once");
  assert.match(sent[0]!, /To: dana@clientmail\.example/); assert.match(sent[0]!, /filename="Jaded-Media-Invoice-JM-2026-001\.pdf"/); assert.match(sent[0]!, /Subject: Invoice JM-2026-001 from Jaded Media/);
  const now = I.getInvoice(v.id)!; assert.equal(now.status, "sent"); await assert.rejects(go({ version: now.updatedAt }), /already sent/);
  assert.equal(I.editInvoice(v.id, { paid: 10, paidAt: "2026-03-10" }).status, "sent", "a payment does not change what they have");
  assert.equal(I.editInvoice(v.id, { dueDate: "2026-04-01" }).status, "draft", "a new date does, so it can be sent again");
  assert.ok(!all<{ summary: string }>("SELECT summary FROM activity").some((a) => /\$\d/.test(a.summary)), "no amounts in the log");
  send.useSendClient(null);
  ok("sending needs the right address and version and complete details, goes once, and a changed invoice can go again");
}
{
  const v = I.listInvoices()[0]!; run("UPDATE invoices SET status = 'sent', due_date = '2026-04-01', updated_at = ? WHERE id = ?", nowIso(), v.id);
  const late = () => buildOverview().attention.find((x) => x.id.startsWith("invoice:overdue:"));
  assert.match(late()!.title, /has not paid invoice JM-2026-001/); const s = buildState() as unknown as { invoices: { state: string }[] }; assert.equal(s.invoices[0]!.state, "overdue");
  I.editInvoice(v.id, { paid: I.invoiceTotals(v).total, paidAt: "2026-04-02" }); assert.equal(late(), undefined);
  assert.equal(get<{ n: number }>("SELECT COUNT(*) AS n FROM invoices")!.n, 1);
  ok("an invoice past its date shows on Today until it is paid");
}
console.log(`\ninvoice tests passed (${n} groups)`);
process.exit(0);

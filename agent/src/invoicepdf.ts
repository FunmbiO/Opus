import { readFileSync } from "node:fs";
import { getSettings, longDate, money, type Settings } from "./contracts.js";
import { invoiceTotals, lineTotal, type Invoice } from "./invoices.js";

/**
 * Draws an invoice. One idea carries the brand: the slant of the JM mark, used once as a short gold bar under the header.
 * The amount due is the only large thing on the page. Everything else is quiet, and white paper so it prints cheaply.
 * Colours, type and mark are the ones on the Jaded Media website. Another business name gets the same page without the mark.
 */

const INK = "#0d0d0b", MUTED = "#5f5a4f", GOLD = "#b6904c", GOLD_TEXT = "#8a6a2e", HAIR = "#e4d9c4";
/** The JM mark, traced from the logo file. 3332 by 1637. */
const MARK = ["M1961 0L1541 195L544 1396L243 1396L546 1025L303 1025L0 1396L0 1637L642 1637L1965 6Z", "M1820 429L3332 429L2550 1396L2246 1396L2853 648L2549 648L2244 1025L1942 1025L2247 648L1945 648L1340 1396L1038 1396Z"];
const MARK_W = 3332;
const isJaded = (name: string) => /^\s*jaded\s*media\b/i.test(name);

type Doc = PDFKit.PDFDocument;
const asset = (f: string) => readFileSync(new URL(`../assets/jaded/${f}`, import.meta.url));

/** Names come from anywhere. A letter the font does not have becomes its plain form (ṣ to s), never an empty box. */
function fit(s: string, has: (cp: number) => boolean): string {
  return [...s.normalize("NFC").replace(/\r/g, "").replace(/\t/g, " ")].map((ch) => {
    if (ch === "\n" || has(ch.codePointAt(0)!)) return ch;
    return [...ch.normalize("NFD")].filter((c) => has(c.codePointAt(0)!)).join("");
  }).join("");
}

export async function buildInvoicePdf(v: Invoice, s: Settings = getSettings()): Promise<Buffer> {
  const { default: PDFDocument } = await import("pdfkit");
  const doc: Doc = new PDFDocument({
    size: "LETTER", margins: { top: 0, bottom: 0, left: 0, right: 0 }, bufferPages: true, lang: "en-CA", displayTitle: true,
    info: { Title: `Invoice ${v.number}`, Author: s.business.name, Subject: v.clientName },
  });
  const chunks: Buffer[] = [];
  doc.on("data", (d: Buffer) => chunks.push(d));
  const finished = new Promise<Buffer>((resolve, reject) => { doc.on("end", () => resolve(Buffer.concat(chunks))); doc.on("error", reject); });

  for (const [name, file] of [["text", "manrope-400.ttf"], ["semi", "manrope-600.ttf"], ["bold", "manrope-700.ttf"], ["show", "yeseva-one.ttf"]] as const) doc.registerFont(name, asset(file));
  type Face = "text" | "semi" | "bold" | "show";
  const covers = new Map<Face, (cp: number) => boolean>();
  const face = (f: Face, size: number, colour = INK) => {
    doc.font(f).fontSize(size).fillColor(colour);
    if (!covers.has(f)) { const inner = (doc as unknown as { _font: { font: { hasGlyphForCodePoint(cp: number): boolean } } })._font.font; covers.set(f, (cp) => inner.hasGlyphForCodePoint(cp)); }
    return covers.get(f)!;
  };
  const L = 54, W = doc.page.width - L * 2, R = L + W, BOTTOM = doc.page.height - 84;
  // Four columns. Everything that is not a line item starts on one of them.
  const GAP = 16, COL = (W - GAP * 3) / 4, col = (n: number) => L + n * (COL + GAP), HALF = COL * 2 + GAP;
  /** Writes text and gives back the y just under it. */
  const put = (str: string, x: number, y: number, o: { f?: Face; size?: number; colour?: string; w?: number; right?: boolean; gap?: number; track?: number; figures?: boolean } = {}) => {
    const t = fit(str, face(o.f ?? "text", o.size ?? 10, o.colour));
    if (!t) return y;
    const opt = { width: o.w ?? W, align: o.right ? ("right" as const) : ("left" as const), lineGap: o.gap ?? 2.5, characterSpacing: o.track ?? 0, ...(o.figures ? { features: ["tnum", "kern"] as PDFKit.Mixins.OpenTypeFeatures[] } : {}) };
    const h = doc.heightOfString(t, opt);
    doc.text(t, x, y, opt);
    return y + h;
  };
  const tall = (str: string, f: Face, size: number, w: number, gap = 2.5) => { const t = fit(str, face(f, size)); return t ? doc.heightOfString(t, { width: w, lineGap: gap }) : 0; };
  const hair = (x1: number, x2: number, y: number, colour = HAIR, weight = 0.75) => doc.moveTo(x1, y).lineTo(x2, y).lineWidth(weight).strokeColor(colour).stroke();

  const t = invoiceTotals(v), paid = t.total > 0 && t.due === 0;

  // ---- header
  const jaded = isJaded(s.business.name);
  let nameX = L;
  if (jaded) {
    const k = 62 / MARK_W;
    doc.save().translate(L, 48).scale(k);
    for (const p of MARK) doc.path(p).fill(INK);
    doc.restore();
    nameX = L + 78;
  }
  put(s.business.name.toUpperCase(), nameX, 51, { f: "bold", size: 11, track: 0.7, w: 260 });
  if (jaded) put("PHOTO & FILM", nameX, 67, { size: 7.4, colour: GOLD_TEXT, track: 1.7, w: 260 });
  put("Invoice", R - 200, 45, { f: "show", size: 21, w: 200, right: true });
  put(v.number, R - 200, 71, { size: 9.5, colour: MUTED, w: 200, right: true, figures: true });
  // The slant of the mark: across 0.81 for each one up.
  const by = 104, bh = 4, lean = bh * 0.81;
  doc.polygon([L + lean, by], [L + 62 + lean, by], [L + 62, by + bh], [L, by + bh]).fill(GOLD);
  hair(L + 72, R, by + bh / 2);

  // ---- how much, and who
  let y = 138;
  const half = col(2), colW = HALF;
  put(paid ? "Paid in full" : "Amount due", L, y, { size: 10, colour: MUTED });
  const big = money(paid ? t.total : t.due);
  face("show", 42);
  const size = Math.min(42, (42 * (HALF - 6)) / doc.widthOfString(big));
  put(big, L - 1, y + 17 + (42 - size) * 0.8, { f: "show", size, w: HALF + 20 });
  const when = paid ? (v.paidAt ? `Received ${longDate(v.paidAt)}. Thank you.` : "Thank you.") : `by ${longDate(v.dueDate)}`;
  const leftEnd = put(when, L, y + 70, { f: "semi", size: 11, w: HALF });
  let ry = put("Billed to", half, y, { size: 10, colour: MUTED, w: colW });
  ry = put(v.clientName || "Client", half, ry + 3, { f: "semi", size: 12, w: colW });
  if (v.clientAddress.trim()) ry = put(v.clientAddress.trim(), half, ry + 1, { size: 9.5, colour: MUTED, w: colW });
  if (v.clientEmail.trim()) ry = put(v.clientEmail.trim(), half, ry + 1, { size: 9.5, colour: MUTED, w: colW });
  y = Math.max(leftEnd, ry) + 26;

  // ---- the facts, in one row
  const facts = [["Issued", longDate(v.issueDate)], ...(v.event ? [["For", v.event]] : []), ...(v.eventDate ? [[v.event ? "Event date" : "Date", longDate(v.eventDate)]] : []), ...(v.venue ? [["Venue", v.venue]] : [])] as [string, string][];
  if (facts.length) {
    let end = y;
    facts.forEach(([k, val], i) => { const ky = put(k, col(i), y, { size: 8.5, colour: MUTED, w: COL }); end = Math.max(end, put(val, col(i), ky + 1, { size: 9.5, w: i === facts.length - 1 ? R - col(i) : COL, gap: 1.5 })); });
    y = end + 26;
  }

  // ---- lines
  const counted = v.items.some((l) => l.qty !== 1), amountW = 86, rateW = 78, qtyW = 44;
  const textW = W - amountW - (counted ? rateW + qtyW : 0) - 16;
  const tableHead = () => {
    put("Description", L, y, { size: 8.5, colour: MUTED, w: textW });
    if (counted) { put("Qty", R - amountW - rateW - qtyW, y, { size: 8.5, colour: MUTED, w: qtyW, right: true }); put("Rate", R - amountW - rateW, y, { size: 8.5, colour: MUTED, w: rateW, right: true }); }
    put("Amount", R - amountW, y, { size: 8.5, colour: MUTED, w: amountW, right: true });
    y += 16; hair(L, R, y, INK, 0.75); y += 11;
  };
  const turn = () => {
    doc.addPage();
    put(s.business.name.toUpperCase(), L, 50, { f: "bold", size: 9, track: 0.6 });
    put(`Invoice ${v.number}`, L, 50, { size: 9, colour: MUTED, right: true, figures: true });
    hair(L, R, 70); y = 94;
  };
  tableHead();
  v.items.forEach((l, i) => {
    const h = tall(l.label, "semi", 10.5, textW) + (l.detail ? tall(l.detail, "text", 9, textW) + 2 : 0);
    if (y + h > BOTTOM && y > 200) { turn(); tableHead(); }
    const top = y;
    let end = put(l.label, L, top, { f: "semi", size: 10.5, w: textW });
    if (l.detail) end = put(l.detail, L, end + 2, { size: 9, colour: MUTED, w: textW });
    if (counted) {
      put(String(l.qty), R - amountW - rateW - qtyW, top, { size: 10.5, w: qtyW, right: true, figures: true });
      put(money(l.rate), R - amountW - rateW, top, { size: 10.5, w: rateW, right: true, figures: true });
    }
    put(money(lineTotal(l)), R - amountW, top, { size: 10.5, w: amountW, right: true, figures: true });
    y = end + 10;
    if (i < v.items.length - 1) { hair(L, R, y); y += 11; }
  });
  hair(L, R, y, INK, 0.75); y += 14;

  // ---- sums on the right, how to pay on the left, kept together
  const rows: [string, string][] = [];
  if (t.discount > 0 || t.tax > 0) rows.push(["Subtotal", money(t.subtotal)]);
  if (t.discount > 0) rows.push(["Discount", `\u2212${money(t.discount)}`]);
  if (t.tax > 0) rows.push([`${s.taxLabel} (${v.taxRate}%)`, money(t.tax)]);
  if (rows.length || t.received > 0) rows.push(["Total", money(t.total)]);
  if (v.credit > 0) rows.push(["Retainer received", `\u2212${money(v.credit)}`]);
  if (v.paid > 0) rows.push([v.paidAt ? `Paid ${longDate(v.paidAt)}` : "Paid", `\u2212${money(v.paid)}`]);
  const sumX = col(2), sumW = HALF, payW = HALF - 8;
  const howToPay = paid ? "" : s.howToPay.trim();
  const payH = howToPay ? 34 + tall(howToPay, "text", 10, payW) + 16 : 0, sumH = rows.length * 19 + 40;
  const notesH = v.notes.trim() ? 40 + tall(v.notes.trim(), "text", 9.5, W) : 0;
  if (y + Math.max(payH, sumH) > BOTTOM) turn();
  const band = y;
  for (const [k, val] of rows) { put(k, sumX, y, { size: 10, colour: MUTED, w: sumW - 90 }); put(val, R - 90, y, { size: 10, w: 90, right: true, figures: true }); y += 19; }
  if (rows.length) { y += 2; hair(sumX, R, y, GOLD, 1); y += 10; }
  put(paid ? "Balance" : "Amount due", sumX, y, { f: "bold", size: 11.5, w: sumW - 110 });
  put(money(t.due), R - 110, y, { f: "bold", size: 11.5, w: 110, right: true, figures: true });
  y += 22;
  let payEnd = band;
  if (howToPay) {
    payEnd = put("How to pay", L, band, { f: "semi", size: 10.5, w: payW });
    payEnd = put(howToPay, L, payEnd + 3, { size: 10, w: payW, gap: 3 });
    payEnd = put(`Please put ${v.number} in the message.`, L, payEnd + 4, { size: 9, colour: MUTED, w: payW });
  }
  y = Math.max(y, payEnd) + 24;
  if (notesH) {
    if (y + notesH > BOTTOM) turn();
    y = put("Notes", L, y, { f: "semi", size: 10.5 });
    put(v.notes.trim(), L, y + 3, { size: 9.5, colour: MUTED, gap: 3 });
  }

  // ---- foot of every page
  const range = doc.bufferedPageRange(), fy = doc.page.height - 50;
  const contact = [s.business.email, s.business.phone, s.business.location].filter(Boolean).join("   ·   ");
  const tail = [t.tax > 0 && s.taxNumber ? `${s.taxLabel} no. ${s.taxNumber}` : "", range.count > 1 ? "page" : ""];
  for (let i = range.start; i < range.start + range.count; i++) {
    doc.switchToPage(i);
    hair(L, R, fy - 12);
    put(contact, L, fy, { size: 8.5, colour: MUTED, w: W - 170 });
    put([tail[0], tail[1] && `Page ${i + 1} of ${range.count}`].filter(Boolean).join("   ·   "), R - 200, fy, { size: 8.5, colour: MUTED, w: 200, right: true });
  }
  doc.end();
  return finished;
}

/** The first page as a picture, so it can be seen in the chat before anything is opened. */
export async function invoicePicture(pdf: Buffer): Promise<Buffer> {
  const { renderPageAsImage } = await import("unpdf");
  return Buffer.from(await renderPageAsImage(new Uint8Array(pdf), 1, { canvasImport: () => import("@napi-rs/canvas"), scale: 1.9 }));
}

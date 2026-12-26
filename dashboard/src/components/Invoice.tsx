import { useEffect, useState } from "react";
import type { Invoice, State } from "../types";
import { invoiceFile } from "../api";
import { gmailApp as iPhone } from "../gmail";
import { longDate, money } from "../format";
import { Icon } from "./Icons";

const SAYS: Record<Invoice["state"], string> = { draft: "Not sent", sent: "Sent", overdue: "Overdue", paid: "Paid" };
export const InvoiceState = ({ v }: { v: Invoice }) => <span className={`pill inv-${v.state}`}>{SAYS[v.state]}</span>;
/** What the amount means right now, in a few words. */
export const invoiceLine = (v: Invoice) => (v.state === "paid" ? `Paid${v.paidAt ? ` ${longDate(v.paidAt)}` : ""}` : `Due ${longDate(v.dueDate)}`);

/** The page prints your business details too, so a change to those has to redraw it. */
const revision = (v: Invoice, s: State) => JSON.stringify([v.id, v.updatedAt, s.jaded.business, s.jaded.howToPay, s.jaded.taxNumber, s.jaded.taxLabel]);

/**
 * The invoice as the client will see it, and one button to download it. An iPhone saves a file through its
 * share sheet, which only opens straight from a tap, so the PDF is fetched before the button is pressed.
 */
export function InvoicePage({ v, s, main, children }: { v: Invoice; s: State; main?: boolean; children?: React.ReactNode }) {
  const demo = s.mode === "demo", rev = revision(v, s);
  const [pic, setPic] = useState("");
  const [pdf, setPdf] = useState<File | null>(null);
  const [failed, setFailed] = useState(false);
  const [big, setBig] = useState(false);
  useEffect(() => {
    if (demo) return;
    let live = true, url = "";
    setFailed(false); setPdf(null);
    invoiceFile(v.id, "picture").then((b) => { if (live) { url = URL.createObjectURL(b); setPic(url); } }).catch(() => live && setFailed(true));
    invoiceFile(v.id, "pdf").then((b) => live && setPdf(new File([b], `Invoice-${v.number}.pdf`, { type: "application/pdf" }))).catch(() => live && setFailed(true));
    return () => { live = false; if (url) URL.revokeObjectURL(url); };
  }, [demo, rev]); // eslint-disable-line
  const canShare = iPhone() && !!pdf && !!navigator.canShare?.({ files: [pdf] });
  const download = async () => {
    if (!pdf) return;
    if (canShare) {
      try { await navigator.share({ files: [pdf] }); return; }
      catch (e) { if (e instanceof Error && e.name === "AbortError") return; } // closed the sheet: that is an answer
    }
    const url = URL.createObjectURL(pdf), a = document.createElement("a");
    a.href = url; a.download = pdf.name; document.body.appendChild(a); a.click(); a.remove();
    setTimeout(() => URL.revokeObjectURL(url), 10_000);
  };
  return (
    <>
      {demo ? <p className="hint">The finished page is drawn on your own server, so this demo shows only the figures.</p>
        : pic ? (
          <button className={big ? "inv-page big" : "inv-page"} onClick={() => setBig(!big)} aria-label={big ? "Show the whole page" : "Make it larger"}>
            <img src={pic} alt={`Invoice ${v.number} for ${v.clientName}: ${v.items.join(", ")}. ${money(v.totals.due)} due by ${longDate(v.dueDate)}.`} />
          </button>
        ) : <div className="inv-page blank" role="status">{failed ? "The page could not be drawn. Close it and open it again." : "Drawing it…"}</div>}
      <div className="sub-actions inv-actions">
        {!demo && <button className={main ? "btn primary inv-main" : "btn"} disabled={!pdf} onClick={() => void download()}>Download PDF</button>}
        {children}
      </div>
    </>
  );
}

/** Under an answer in Ask: the invoice itself, not a description of it. */
export function InvoiceCard({ v, s, open }: { v: Invoice; s: State; open: (id: number) => void }) {
  return (
    <section className="inv-card" aria-label={`Invoice ${v.number}`}>
      <InvoicePage v={v} s={s} main><button className="btn ghost" onClick={() => open(v.id)}>{v.sent ? "Open invoice" : "Email it from Opus"}</button></InvoicePage>
    </section>
  );
}

export interface InvoiceActions {
  send: (v: Invoice) => Promise<boolean>;
  paid: (v: Invoice, paid: boolean) => void;
  remove: (v: Invoice) => Promise<boolean>;
  /** Puts words in the Ask box for you to finish. */
  say: (words: string) => void;
  busy: string | null;
}

export function InvoiceRows({ list, open }: { list: Invoice[]; open: (id: number) => void }) {
  return (
    <div className="rows">
      {list.map((v) => (
        <button key={v.id} className="cl-row" onClick={() => open(v.id)}>
          <span className="cl-main"><strong>{v.clientName}</strong><span className="cl-sub">{v.number} · {invoiceLine(v)}</span></span>
          <span className="cl-meta"><span className="cl-amt">{money(v.state === "paid" ? v.totals.total : v.totals.due)}</span><InvoiceState v={v} /></span>
        </button>
      ))}
    </div>
  );
}

export function InvoiceView({ v, s, a, back, settings }: { v: Invoice; s: State; a: InvoiceActions; back: () => void; settings: () => void }) {
  const [confirm, setConfirm] = useState(false);
  const [remove, setRemove] = useState(false);
  useEffect(() => setConfirm(false), [v.updatedAt]);
  const first = v.clientName.split(" ")[0] || "the client", t = v.totals, part = t.received > 0 && t.due > 0;
  return (
    <div className="view inv-view">
      <button className="textbtn back" onClick={back}>← Back</button>
      <header className="hero slim">
        <div>
          <div className="eyebrow">Invoice {v.number} · {v.clientName}</div>
          <h1>{money(v.state === "paid" ? t.total : t.due)}</h1>
          <p className="lede inv-lede"><InvoiceState v={v} /> {invoiceLine(v)}{part ? ` · ${money(t.received)} received` : ""}</p>
        </div>
      </header>

      <InvoicePage v={v} s={s}>
        <button className="btn" onClick={() => a.say(`Change invoice ${v.number}: `)}>Change it</button>
        {v.state !== "paid" && <button className="btn" disabled={a.busy === `inv${v.id}`} onClick={() => a.paid(v, true)}>Mark as paid</button>}
        {v.state === "paid" && <button className="btn ghost" disabled={a.busy === `inv${v.id}`} onClick={() => a.paid(v, false)}>Not paid after all</button>}
      </InvoicePage>

      {v.sent ? <div className="cl-sent"><Icon name="shield" /> Sent to {v.sentTo} on {longDate(v.sentAt?.slice(0, 10) ?? null)}.</div> : (
        <section className="panel cl-send">
          <div className="panel-head"><h2>Send to {first}</h2></div>
          {v.problems.length > 0 ? (
            <>
              <div className="cl-todo"><strong>Before this can be sent:</strong><ul>{v.problems.map((p) => <li key={p}>{p}</li>)}</ul></div>
              <div className="sub-actions"><button className="btn" onClick={settings}>Open pricing and terms</button></div>
            </>
          ) : (
            <>
              <details className="cl-msg"><summary>The email it goes with</summary><p><b>{v.cover.subject}</b></p><pre>{v.cover.body}</pre></details>
              {!confirm ? <button className="btn primary" onClick={() => setConfirm(true)}><Icon name="send" size={16} /> Send…</button> : (
                <div className="sub-actions">
                  <button className="btn primary" disabled={a.busy === `inv${v.id}`} onClick={() => void a.send(v)}>{a.busy === `inv${v.id}` ? "Sending…" : `Yes, send it to ${v.clientEmail}`}</button>
                  <button className="btn" onClick={() => setConfirm(false)}>Cancel</button>
                </div>
              )}
            </>
          )}
        </section>
      )}

      <div className="cl-danger">
        {!remove ? <button className="btn ghost danger" onClick={() => setRemove(true)}>Delete this invoice…</button> : (
          <>
            <p>Delete invoice <b>{v.number}</b> from Opus?{v.sent ? ` ${first} still has the copy you sent.` : ""} This can't be undone.</p>
            <div className="sub-actions">
              <button className="btn danger-solid" disabled={a.busy === `inv${v.id}`} onClick={async () => { if (await a.remove(v)) back(); }}>Yes, delete</button>
              <button className="btn" onClick={() => setRemove(false)}>Keep</button>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

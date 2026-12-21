import { useState } from "react";
import type { OutlookData, OutlookFlow, OutlookSettings, Simulation, State } from "../types";
import { ago } from "../format";
import { Icon } from "./Icons";

/**
 * The financial outlook: one card that says how things look, what is free to spend, what is due and from which account,
 * and when a bigger purchase fits. Every figure comes from the agent's calculation (outlook.ts); this file only shows it.
 * Details, settings and the purchase test open on demand so the card stays short.
 */

export interface OutlookActions {
  simulate: (b: { amount: number; date: string; accountId: string }) => Promise<Simulation | null>;
  saveSettings: (b: Record<string, unknown>) => Promise<boolean>;
}

const cents = (c: number, whole = false) => {
  const v = Math.abs(c) / 100;
  return `${c < 0 ? "-" : ""}$${(whole ? Math.floor(v) : v).toLocaleString("en-CA", { minimumFractionDigits: whole ? 0 : 2, maximumFractionDigits: whole ? 0 : 2 })}`;
};
const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" });
const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" });

/** "Charged to Visa •••• 4821", "From Chequing •••• 0377", "Account unknown". */
export function accountLine(f: Pick<OutlookFlow, "kind" | "accountLabel" | "basis">): string {
  if (!f.accountLabel) return "Account unknown";
  const credit = /^(Visa|Mastercard|Amex|Credit card)\b/.test(f.accountLabel);
  const verb = f.kind === "card-payment" ? "From" : f.kind === "income" ? "Into" : credit ? "Charged to" : "From";
  const sure = f.basis === "predicted" ? " · predicted" : f.basis === "assumed" ? " · estimate" : f.basis === "historical" ? " · last time" : "";
  return `${verb} ${f.accountLabel}${sure}`;
}

export function FinancialOutlook({ s, a, compact, onOpen }: { s: State; a: OutlookActions; compact?: boolean; onOpen?: () => void }) {
  const o = s.outlook;
  const [open, setOpen] = useState<"" | "details" | "test" | "settings">("");
  if (!o) return null;
  if (!o.available) {
    if (compact) return null;
    return (
      <section className="panel outlook" aria-label="Financial outlook">
        <div className="panel-head"><h2>Financial outlook</h2></div>
        <p className="hint">{o.reason}</p>
      </section>
    );
  }
  const demo = s.mode === "demo";
  const soon = o.obligations.filter((f) => f.kind !== "savings" && f.date <= plusDays(o.today, 13)).slice(0, compact ? 4 : 6);
  const toggle = (k: typeof open) => setOpen(open === k ? "" : k);

  return (
    <section className={`panel outlook st-${o.status}`} aria-label="Financial outlook">
      <div className="panel-head">
        <h2>Financial outlook</h2>
        <span className="ohead-right">
          {demo && <span className="sample">Sample</span>}
          <span className={`opill st-${o.status}`}>{o.label}</span>
        </span>
      </div>
      <p className="olead">{o.headline}</p>
      {o.impact && <p className="oimpact"><Icon name="alert" size={16} /> <span>{o.impact}</span></p>}

      <div className="mstats ostats">
        <div className="mstat"><span>Free to spend today</span><b>{cents(o.safeToday, true)}</b><small>{o.minBalanceSet ? `keeps ${cents(o.minBalance, true)} in chequing` : "keeps chequing above $0"}</small></div>
        <div className="mstat"><span>After next pay</span><b>{o.nextPay ? cents(o.nextPay.capacityAfter, true) : "—"}</b><small>{o.nextPay ? `free from ${short(o.nextPay.date)}` : "pay not known yet"}</small></div>
        <div className={`mstat${o.low.belowMin ? " over" : ""}`}><span>Lowest ahead</span><b>{cents(o.low.balance, true)}</b><small>{day(o.low.date)}</small></div>
      </div>

      {/* When things are calm and a better window exists, the window line says it all: no second sentence repeating it. */}
      {!((o.status === "comfortable" || o.status === "stable") && o.window && !o.window.now) && <p className="orec">{o.recommendation}</p>}
      {o.window && !o.window.now && <p className="owin"><b>Best window for bigger purchases:</b> {short(o.window.start)} to {short(o.window.end)}, about {cents(o.window.capacity, true)} of room.</p>}

      {soon.length > 0 && (
        <div className="rows tight obl" aria-label="Due in the next two weeks">
          <div className="olabel">Due in the next two weeks{o.beforeNextPay > 0 && o.nextPay ? ` · ${cents(o.beforeNextPay)} before payday` : ""}</div>
          {soon.map((f, k) => (
            <div className="brow" key={`${f.date}${f.name}${k}`}>
              <span className="bname">{f.name}<small className="soft"> {short(f.date)} · {accountLine(f)}</small></span>
              <span className="bamt">{cents(f.amount)}</span>
            </div>
          ))}
        </div>
      )}

      <div className="ofoot">
        <small className="soft">Updated {o.lastSync ? ago(o.lastSync, s.now) : "never"} · {o.confidence} confidence</small>
        <span className="ofoot-btns">
          <button className="btn small" aria-expanded={open === "test"} onClick={() => toggle("test")}>Test a purchase</button>
          <button className="textbtn" aria-expanded={open === "details"} onClick={() => toggle("details")}>{open === "details" ? "Hide details" : "Details"}</button>
          {compact && onOpen && <button className="textbtn" onClick={onOpen}>Open Budget</button>}
        </span>
      </div>

      {open === "test" && <Simulator s={s} o={o} a={a} />}
      {open === "details" && <Details s={s} o={o} a={a} />}
    </section>
  );
}

function plusDays(d: string, n: number) {
  const t = new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

function Details({ s, o, a }: { s: State; o: OutlookData; a: OutlookActions }) {
  const [settings, setSettings] = useState(false);
  return (
    <div className="odetails">
      <div>
        <div className="olabel">Why</div>
        <ul className="oreasons">{o.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      </div>
      <div className="otable" role="table" aria-label="Horizons">
        <div role="row" className="orow ohead"><span role="columnheader">Period</span><span role="columnheader">Payments</span><span role="columnheader">Lowest</span></div>
        {o.horizons.map((h) => (
          <div role="row" className="orow" key={h.key}>
            <span role="cell">{h.label}</span>
            <span role="cell">{cents(h.obligations, true)}</span>
            <span role="cell" className={h.lowest < o.minBalance ? "bad" : undefined}>{cents(h.lowest, true)} <small className="soft">{short(h.lowestDate)}</small></span>
          </div>
        ))}
      </div>
      <div>
        <div className="olabel">Accounts</div>
        {o.accounts.map((x) => (
          <div className="brow" key={x.id}>
            <span className="bname">{x.label}<small className="soft"> {x.kind === "credit" ? `owed${x.availableCredit !== null ? ` · ${cents(x.availableCredit, true)} credit left (not spending money)` : ""}` : x.kind === "savings" ? "savings · set aside" : x.projectedLow !== null && x.projectedLow < 0 ? `would reach ${cents(x.projectedLow)} on ${short(x.projectedLowDate!)}` : "spending money"}</small></span>
            <span className="bamt">{x.balance === null ? "—" : cents(x.balance)}</span>
          </div>
        ))}
      </div>
      <p className="hint">
        Confidence is {o.confidence}{o.confidenceWhy.length ? `: ${o.confidenceWhy.join(" ")}` : "."} Opus counts card purchases when they happen and card balances when they are due, so nothing is counted twice. It assumes your usual everyday spending of about {cents(o.dailySpend * 7, true)} a week. It never moves money.
      </p>
      <button className="textbtn" aria-expanded={settings} onClick={() => setSettings(!settings)}>{settings ? "Close settings" : "Minimum balance and card settings"}</button>
      {settings && <Settings s={s} o={o} a={a} />}
    </div>
  );
}

function Settings({ s, o, a }: { s: State; o: OutlookData; a: OutlookActions }) {
  const cfg: OutlookSettings = s.outlookSettings ?? { minBalance: null, cards: {} };
  const [min, setMin] = useState(cfg.minBalance === null ? "" : String(cfg.minBalance));
  const cards = o.accounts.filter((x) => x.kind === "credit");
  const cash = o.accounts.filter((x) => x.kind === "chequing");
  return (
    <div className="osettings">
      <label className="field">
        <span>Keep at least this much in chequing</span>
        <span className="inline">
          <input className="inp" inputMode="decimal" placeholder="e.g. 300" value={min} onChange={(e) => setMin(e.target.value)} aria-label="Minimum chequing balance" />
          <button className="btn small" onClick={() => void a.saveSettings({ minBalance: min.trim() === "" ? null : Number(min.replace(/[$,\s]/g, "")) })}>Save</button>
        </span>
      </label>
      {cards.map((c) => <CardSettings key={c.id} card={c} cash={cash} cur={cfg.cards[c.id]} a={a} />)}
    </div>
  );
}

function CardSettings({ card, cash, cur, a }: { card: OutlookData["accounts"][number]; cash: OutlookData["accounts"]; cur?: OutlookSettings["cards"][string]; a: OutlookActions }) {
  const [due, setDue] = useState(cur?.dueDay ? String(cur.dueDay) : "");
  const [from, setFrom] = useState(cur?.payFrom ?? "");
  const [amt, setAmt] = useState(cur?.amount != null ? String(cur.amount) : "");
  return (
    <fieldset className="cardset">
      <legend>{card.label}</legend>
      <p className="hint">Opus cannot see your statement, so it assumes the full balance is paid on the due date. Set the day if you know it.</p>
      <div className="cardset-grid">
        <label className="field"><span>Due day</span><input className="inp" inputMode="numeric" placeholder="1 to 31" value={due} onChange={(e) => setDue(e.target.value)} /></label>
        <label className="field"><span>Paid from</span>
          <select className="inp" value={from} onChange={(e) => setFrom(e.target.value)}>
            <option value="">Work it out</option>
            {cash.map((c) => <option key={c.id} value={c.id}>{c.label}</option>)}
          </select>
        </label>
        <label className="field"><span>Usual payment</span><input className="inp" inputMode="decimal" placeholder="Full balance" value={amt} onChange={(e) => setAmt(e.target.value)} /></label>
      </div>
      <button className="btn small" onClick={() => void a.saveSettings({ card: { accountId: card.id, dueDay: due.trim() ? Number(due) : null, payFrom: from || null, amount: amt.trim() ? Number(amt.replace(/[$,\s]/g, "")) : null } })}>Save {card.label}</button>
    </fieldset>
  );
}

function Simulator({ s, o, a }: { s: State; o: OutlookData; a: OutlookActions }) {
  const usable = o.accounts.filter((x) => x.kind === "chequing" || x.kind === "credit");
  const [amount, setAmount] = useState("");
  const [account, setAccount] = useState(usable.find((x) => x.kind === "chequing")?.id ?? usable[0]?.id ?? "");
  const [date, setDate] = useState(o.today);
  const [res, setRes] = useState<Simulation | null>(null);
  const [busy, setBusy] = useState(false);
  const run = async () => {
    const n = Number(amount.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return;
    setBusy(true);
    setRes(await a.simulate({ amount: n, date, accountId: account }));
    setBusy(false);
  };
  return (
    <form className="osim" onSubmit={(e) => { e.preventDefault(); void run(); }}>
      <div className="olabel">Test a purchase{s.mode === "demo" ? " (sample figures)" : ""}</div>
      <div className="osim-grid">
        <label className="field"><span>Amount</span><input className="inp" inputMode="decimal" placeholder="$0" value={amount} onChange={(e) => { setAmount(e.target.value); setRes(null); }} aria-label="Purchase amount" /></label>
        <label className="field"><span>Account</span>
          <select className="inp" value={account} onChange={(e) => { setAccount(e.target.value); setRes(null); }}>
            {usable.map((x) => <option key={x.id} value={x.id}>{x.label}</option>)}
          </select>
        </label>
        <label className="field"><span>When</span><input className="inp" type="date" value={date} min={o.today} onChange={(e) => { setDate(e.target.value); setRes(null); }} /></label>
      </div>
      <button className="btn" type="submit" disabled={busy || !amount.trim()}>{busy ? "Checking…" : "Check"}</button>
      {res && (
        <div className={`osim-res${res.staysAboveMin ? " good" : " warn"}`} role="status">
          <p>{res.verdict}</p>
          {res.creditNote && <p className="soft">{res.creditNote}</p>}
          <p className="soft">Lowest point {cents(res.before.low)} → {cents(res.after.low)}. {res.caveat}</p>
        </div>
      )}
    </form>
  );
}

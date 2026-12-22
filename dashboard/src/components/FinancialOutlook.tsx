import { useEffect, useState, type CSSProperties } from "react";
import type { LatePay, OutlookData, OutlookFlow, OutlookSettings, Simulation, State } from "../types";
import { ago, cents } from "../format";
import { code } from "./Code";
import { BlockChart, ProjectionChart, YearChart } from "./OutlookChart";

/**
 * The financial outlook: how things look, what is free to spend, the shape of the months ahead, and what a purchase or a
 * late pay would do to it. Every figure comes from the agent's calculation (outlook.ts); this file only shows it.
 */

export interface OutlookActions {
  simulate: (b: { amount: number; date: string; accountId: string }) => Promise<Simulation | null>;
  simulateLate: (days: number) => Promise<LatePay | null>;
  saveSettings: (b: Record<string, unknown>) => Promise<boolean>;
}

const STATUS: Record<OutlookData["status"], string> = { comfortable: "Comfortable", stable: "Stable", tightening: "Tightening", tight: "Tight", at_risk: "At risk" };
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

type Range = "90" | "year";
export function FinancialOutlook({ s, a, amount }: { s: State; a: OutlookActions; /** Opens the purchase test with this filled in. */ amount?: string }) {
  const o = s.outlook, t = s.trajectory;
  const [range, setRange] = useState<Range>("90");
  const [buy, setBuy] = useState(0);
  const [sim, setSim] = useState<Simulation | null>(null);
  if (!o) return null;
  if (!o.available) return (
    <section className="panel" aria-label="Financial outlook">
      <div className="panel-head"><h2>Outlook</h2></div>
      <p className="hint">{o.reason}</p>
    </section>
  );
  const calm = o.status === "comfortable" || o.status === "stable";
  // Two quick taps can answer out of order, so only the answer for the price that is picked counts.
  const test = sim && Math.round(sim.amount) === buy * 100 ? sim : null;
  const low = range === "year" ? null : o.series.slice(0, 90).reduce((m, p) => (p.expected < m.expected ? p : m));
  // Money going out in the next two weeks, and the pay coming in.
  const until = plusDays(o.today, 13);
  const soon = [
    ...o.obligations.filter((f) => f.kind !== "savings" && f.kind !== "income" && f.date <= until).slice(0, 8).map((f) => ({ date: f.date, name: f.name, amount: f.amount, line: accountLine(f), pay: false })),
    ...(o.paydays ?? []).filter((p) => p.date <= until && p.amount !== null).map((p) => ({ date: p.date, name: "Pay", amount: p.amount!, line: p.accountLabel ? `Into ${p.accountLabel}` : "", pay: true })),
  ].sort((x, y) => x.date.localeCompare(y.date));

  // A tested purchase answers in the same place as the figure: what would be left, or the day it fits.
  const figure = !test || test.staysAboveMin ? cents(test ? test.after.safe : o.safeToday, true) : test.betterDate ? short(test.betterDate) : "Not yet";
  const under = !test ? "free to spend today" : test.staysAboveMin ? "still free after that" : test.betterDate ? "the day you can buy it" : "no day in the next six weeks fits it";
  const close = test?.staysAboveMin && test.after.safe < 10_000; // it fits, with less than $100 to spare
  const tone = !test ? o.status : !test.staysAboveMin ? "at_risk" : close ? "tightening" : test.after.status;
  const pick = async (n: number) => {
    setBuy(n); setSim(null);
    const from = o.accounts.find((x) => x.kind === "chequing");
    if (n > 0 && from) setSim(await a.simulate({ amount: n, date: o.today, accountId: from.id }));
  };

  return (
    <div className={`outlook st-${o.status}`}>
      <section className="ol-top" aria-label="Financial outlook">
        <div className="ol-lead" aria-live="polite">
          <span className={`state st-${tone}`}>{!test ? o.label : !test.staysAboveMin ? "Not today" : close ? "Close to your minimum" : STATUS[test.after.status]}</span>
          <h1 style={{ "--n": figure.length } as CSSProperties}>{figure}</h1>
          <p className="remark">{under}</p>
        </div>
        <BlockChart o={o} less={test ? Math.round(test.amount) : 0} />
        {!calm && <p className="lede">{o.impact ?? o.headline} {o.recommendation}</p>}
      </section>

      <div className="ol-pair">
        <WhatIf s={s} o={o} a={a} amount={amount} buy={buy} pick={pick} sim={test} />
        <section className="panel" aria-label="Coming up">
          <div className="panel-head"><h2>Coming up</h2>{o.beforeNextPay > 0 && o.nextPay && <span className="code">{code(`${cents(o.beforeNextPay)} before payday`)}</span>}</div>
          {soon.length === 0 && <p className="empty">Nothing due in the next two weeks.</p>}
          <div className="due">
            {soon.map((f, k) => (
              <div className="due-row" key={`${f.date}${f.name}${k}`}>
                <span><b>{f.name}</b> <span className="code k-str">{short(f.date)}</span>{f.line && <small>{f.line}</small>}</span>
                <strong className={f.pay ? "in" : undefined}>{f.pay ? "+" : ""}{cents(f.amount)}</strong>
              </div>
            ))}
          </div>
        </section>
      </div>

      <section className="panel" aria-label="Projection">
        <div className="sec-head">
          <h2>Further ahead</h2>
          <div className="seg" role="group" aria-label="How far ahead">
            {(["90", ...(t ? ["year"] : [])] as Range[]).map((r) => <button key={r} aria-pressed={range === r} className={range === r ? "on" : ""} onClick={() => setRange(r)}>{r === "year" ? "1 year" : `${r} days`}</button>)}
          </div>
        </div>
        <dl className="facts">
          <div><dt>After next pay</dt><dd>{o.nextPay ? cents(o.nextPay.capacityAfter, true) : "—"}<small>{o.nextPay ? `from ${short(o.nextPay.date)}` : "pay not known yet"}</small></dd></div>
          <div className={o.low.belowMin ? "bad" : undefined}><dt>Lowest in 30 days</dt><dd>{cents(o.low.balance, true)}<small>{day(o.low.date)}</small></dd></div>
          <div><dt>Best time for a bigger buy</dt><dd>{!o.window ? "—" : o.window.now ? "Now" : `${short(o.window.start)} to ${short(o.window.end)}`}<small>{o.window ? `about ${cents(o.window.capacity, true)} of room` : "no clear window"}</small></dd></div>
        </dl>
        {range === "year" && t ? (
          <>
            <YearChart t={t} start={o.cashNow} today={o.today} />
            <table className="paths">
              <thead><tr><th>In</th><th>Careful</th><th>Expected</th><th>Hopeful</th><th>Set aside</th></tr></thead>
              <tbody>{t.marks.map((m) => <tr key={m.months}><th>{m.months} months</th><td>{cents(m.careful, true)}</td><td><b>{cents(m.expected, true)}</b></td><td>{cents(m.hopeful, true)}</td><td>{cents(m.saved, true)}</td></tr>)}</tbody>
            </table>
            <p className="hint">{t.basis}</p>
          </>
        ) : (
          <>
            <ProjectionChart o={o} days={90} />
            <p className="chart-key"><span><i className="ck-line" />Projected balance</span>{(o.paydays?.length ?? 0) > 0 && <span><i className="ck-pay" />Payday</span>}<span>Lowest {cents(low!.expected, true)} on {short(low!.date)}</span></p>
          </>
        )}
        <details className="more">
          <summary>How Opus worked this out</summary>
          <Details o={o} />
        </details>
      </section>

      <section className="panel" aria-label="Accounts">
        <div className="panel-head"><h2>Accounts</h2><small className="soft">Updated {o.lastSync ? ago(o.lastSync, s.now) : "never"}</small></div>
        <div className="rows tight">
          {o.accounts.map((x) => (
            <div className="brow" key={x.id}>
              <span className="bname">{x.label}<small className="soft"> {x.kind === "credit" ? `owed${x.availableCredit !== null ? ` · ${cents(x.availableCredit, true)} credit left (not spending money)` : ""}` : x.kind === "savings" ? "savings · set aside" : x.projectedLow !== null && x.projectedLow < 0 ? `would reach ${cents(x.projectedLow)} on ${short(x.projectedLowDate!)}` : "spending money"}</small></span>
              <span className="bamt">{x.balance === null ? "—" : cents(x.balance)}</span>
            </div>
          ))}
        </div>
        <details className="more"><summary>Minimum balance and card settings</summary><Settings s={s} o={o} a={a} /></details>
      </section>
    </div>
  );
}

function plusDays(d: string, n: number) {
  const t = new Date(`${d}T00:00:00Z`).getTime() + n * 86_400_000;
  return new Date(t).toISOString().slice(0, 10);
}

function Details({ o }: { o: OutlookData }) {
  return (
    <div className="odetails">
      <ul className="oreasons">{o.reasons.map((r) => <li key={r}>{r}</li>)}</ul>
      <table className="paths">
        <thead><tr><th>Period</th><th>Coming in</th><th>Payments</th><th>Lowest</th></tr></thead>
        <tbody>{o.horizons.map((h) => <tr key={h.key}><th>{h.label}</th><td>{cents(h.income, true)}</td><td>{cents(h.obligations, true)}</td><td className={h.lowest < o.minBalance ? "bad" : undefined}>{cents(h.lowest, true)} <small>{short(h.lowestDate)}</small></td></tr>)}</tbody>
      </table>
      <p className="hint">
        Confidence is {o.confidence}{o.confidenceWhy.length ? `: ${o.confidenceWhy.join(" ")}` : "."} Opus counts card purchases when they happen and card balances when they are due, so nothing is counted twice. It assumes your usual everyday spending of about {cents(o.dailySpend * 7, true)} a week. It never moves money.
      </p>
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

/** Three prices to try, sized to what is free: $250, $500 and $750 when about $500 is. */
export function quickBuys(safe: number): number[] {
  const step = [2500, 1000, 500, 250, 100, 50].find((n) => n * 200 <= safe) ?? 25;
  return [step, step * 2, step * 3];
}

/** Can I buy this, and what if my pay is late? Both are answered from the same projection, and nothing is saved. */
function WhatIf({ s, o, a, amount, buy, pick, sim }: { s: State; o: OutlookData; a: OutlookActions; amount?: string; buy: number; pick: (n: number) => void; sim: Simulation | null }) {
  const least = o.minBalanceSet ? cents(o.minBalance, true) : "$0";
  return (
    <section className="panel" id="what-if" aria-label="What if">
      <h2>What if I buy something?</h2>
      {o.accounts.some((x) => x.kind === "chequing") && (
        <>
          <div className="seg wide" role="group" aria-label="Price">
            {[0, ...quickBuys(o.safeToday)].map((n) => <button key={n} aria-pressed={buy === n} className={buy === n ? "on" : ""} onClick={() => pick(n)}>{n ? `$${n.toLocaleString("en-CA")}` : "Nothing"}</button>)}
          </div>
          <p className="said" role="status">&gt; {buy === 0 ? `lowest ${cents(o.low.balance, true)} on ${short(o.low.date)}` : `buy $${buy.toLocaleString("en-CA")}, lowest ${sim ? cents(sim.after.low, true) : "…"}`} {(buy === 0 || sim) && (sim ? sim.staysAboveMin : !o.low.belowMin) ? <b className="good">ok</b> : (buy === 0 || sim) && <b className="bad">under {least}</b>}</p>
        </>
      )}
      <details className="more" open={amount !== undefined}><summary>Another amount, card or day</summary><Simulator s={s} o={o} a={a} start={amount} /></details>
      {o.nextPay?.amount != null && <details className="more" id="late"><summary>What if my pay is late?</summary><Late o={o} a={a} /></details>}
    </section>
  );
}

function Late({ o, a }: { o: OutlookData; a: OutlookActions }) {
  const [days, setDays] = useState(7);
  const [res, setRes] = useState<LatePay | null>(null);
  const [busy, setBusy] = useState(false);
  const ask = async (n: number) => { setDays(n); setBusy(true); setRes(await a.simulateLate(n)); setBusy(false); };
  return (
    <div className="osim">
      <p className="hint">Your next pay is expected {day(o.nextPay!.date)}. How late?</p>
      <div className="choices">{[2, 7, 14].map((n) => <button key={n} className="btn small" aria-pressed={res !== null && days === n} disabled={busy} onClick={() => void ask(n)}>{n === 7 ? "A week" : n === 14 ? "Two weeks" : `${n} days`}</button>)}</div>
      {res && (
        <div className={`osim-res${res.staysAboveMin ? " good" : " warn"}`} role="status">
          <p>{res.verdict}</p>
          {res.atRisk.length > 0 && <p className="soft">Due while you wait: {res.atRisk.map((x) => `${x.name} ${cents(x.amount)} (${short(x.date)})`).join(", ")}.</p>}
        </div>
      )}
    </div>
  );
}

function Simulator({ s, o, a, start }: { s: State; o: OutlookData; a: OutlookActions; start?: string }) {
  const usable = o.accounts.filter((x) => x.kind === "chequing" || x.kind === "credit");
  const [amount, setAmount] = useState(start ?? "");
  const [account, setAccount] = useState(usable.find((x) => x.kind === "chequing")?.id ?? usable[0]?.id ?? "");
  const [date, setDate] = useState(o.today);
  const [res, setRes] = useState<Simulation | null>(null);
  const [busy, setBusy] = useState(false);
  // Arriving with an amount ("test a $250 purchase" from search) answers straight away.
  useEffect(() => { if (start) void run(); }, []); // eslint-disable-line react-hooks/exhaustive-deps
  const run = async () => {
    const n = Number(amount.replace(/[$,\s]/g, ""));
    if (!Number.isFinite(n) || n <= 0) return;
    setBusy(true);
    setRes(await a.simulate({ amount: n, date, accountId: account }));
    setBusy(false);
  };
  return (
    <form className="osim" onSubmit={(e) => { e.preventDefault(); void run(); }}>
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
          {res.goalNote && <p className="soft">{res.goalNote}</p>}
          {res.betterDate && <button type="button" className="textbtn" onClick={() => { setDate(res.betterDate!); setRes(null); }}>Try {short(res.betterDate)} instead</button>}
          <p className="soft">Lowest point {cents(res.before.low)} → {cents(res.after.low)}. {res.caveat}</p>
        </div>
      )}
    </form>
  );
}

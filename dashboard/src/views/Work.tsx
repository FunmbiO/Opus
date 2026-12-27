import { useEffect, useState } from "react";
import type { State, StubVerdict, Work, WorkShift } from "../types";
import { money } from "../format";

export interface WorkActions {
  busy: string | null;
  saveSettings: (b: Record<string, unknown>) => Promise<boolean>;
  makeKey: () => Promise<string | null>;
  addShift: (b: { date: string; from: string; to: string }) => Promise<boolean>;
  confirm: (id: number, b?: { date: string; from: string; to: string }) => Promise<boolean>;
  reject: (id: number) => Promise<boolean>;
  /** Puts a day back to the usual rate. */
  normalPay: (date: string) => Promise<boolean>;
  setStubPassword: (password: string) => Promise<boolean>;
  clearStubPassword: () => Promise<boolean>;
  scan: () => Promise<boolean>;
}

const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" });
const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" });
const hm = (h: number) => { const m = Math.round(h * 60); return `${Math.floor(m / 60)}h ${String(m % 60).padStart(2, "0")}m`; };
const clock = (t: string) => { const [h, m] = t.split(":").map(Number); return `${((h! + 11) % 12) + 1}:${String(m).padStart(2, "0")}${h! < 12 ? "am" : "pm"}`; };
const ago = (iso: string, now: string) => {
  const m = Math.max(0, Math.round((Date.parse(now) - Date.parse(iso)) / 60_000));
  return m < 2 ? "just now" : m < 90 ? `${m} minutes ago` : m < 2880 ? `${Math.round(m / 60)} hours ago` : `${Math.round(m / 1440)} days ago`;
};
const VERDICT: Record<StubVerdict, { label: string; cls: string }> = {
  match: { label: "Matches", cls: "g-ok" }, under: { label: "Paid less", cls: "g-bad" }, over: { label: "Paid more", cls: "g-warn" }, unchecked: { label: "Not checked", cls: "" },
};

/** Hours at work from your phone, what that should pay, and whether your paystubs and deposits agree. */
export function WorkCard({ s, a }: { s: State; a: WorkActions }) {
  const w = s.work;
  const demo = s.mode === "demo";
  const [setup, setSetup] = useState(!w.tracker.set);
  const [settings, setSettings] = useState(false);
  const [key, setKey] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const origin = typeof location !== "undefined" ? location.origin : "";

  const makeKey = async () => { const k = await a.makeKey(); if (k) { setKey(k); setCopied(false); } };
  const copy = async () => { try { await navigator.clipboard.writeText(key ?? ""); setCopied(true); } catch { /* the key is on screen to copy by hand */ } };

  const cur = w.current;
  const e = cur?.expected;
  return (
    <section className="panel workcard" id="work">
      <div className="panel-head">
        <h2>Hours and pay{demo ? <span className="sample">sample</span> : null}</h2>
        <span className="workbtns">
          <button className="textbtn" onClick={() => setSetup(!setup)}>{setup ? "Hide phone setup" : "Phone setup"}</button>
          <button className="textbtn" onClick={() => setSettings(!settings)}>{settings ? "Close" : "Settings"}</button>
        </span>
      </div>

      <p className="soft workline">
        {w.open ? <>You are at {w.place} since {clock(w.open.from)}.</>
          : w.tracker.lastEventAt ? <>Last heard from your phone {ago(w.tracker.lastEventAt, s.now)}.</>
          : w.tracker.set ? <>Waiting to hear from your phone. Arrive at {w.place} once to test it.</>
          : <>Your phone is not connected yet.</>}
      </p>

      {setup && <PhoneSetup w={w} a={a} origin={origin} keyShown={key} copied={copied} makeKey={makeKey} copy={copy} />}

      {w.pending.length > 0 && (
        <div className="workpending" aria-label="Shifts to confirm">
          <h3 className="sect">Is this right? <small>{w.pending.length} to confirm</small></h3>
          {w.pending.map((p) => <PendingShift key={p.id} p={p} a={a} />)}
        </div>
      )}

      {cur && e ? (
        <div className="mstats">
          <div className="mstat"><span>This pay period</span><b>{hm(e.hours)}</b><small>{short(cur.period.start)} to {short(cur.period.end)}{e.overtime > 0 ? ` · ${hm(e.overtime)} overtime` : ""}</small></div>
          <div className="mstat"><span>Should be paid</span><b>{e.gross !== null ? money(e.gross, 2) : "—"}</b><small>{e.gross !== null ? `before tax${cur.estimatedNet !== null ? ` · about ${money(cur.estimatedNet, 0)} after` : ""}` : "Set your hourly rate"}</small></div>
          <div className="mstat"><span>Payday</span><b>{short(cur.period.payday)}</b><small>{e.pendingHours > 0 ? `${hm(e.pendingHours)} still to confirm` : `${e.shifts} shift${e.shifts === 1 ? "" : "s"} counted`}</small></div>
        </div>
      ) : <p className="soft">Set your payday above and Opus will work out each pay period.</p>}

      {cur && w.lagSource === "assumed" && !settings && (
        <p className="soft workguess">These dates are a guess until a paystub shows them. <button className="textbtn" onClick={() => setSettings(true)}>Set when it starts</button></p>
      )}

      {(w.days?.length ?? 0) > 0 && (
        <ul className="paydays" aria-label="Days that pay differently">
          {w.days!.map((d) => (
            <li key={d.date}>
              <span><b>{day(d.date)}</b> {d.pays}{d.note && <small> {d.note}</small>}</span>
              <button className="textbtn" disabled={a.busy === `pay${d.date}`} aria-label={`Put ${day(d.date)} back to normal pay`} onClick={() => void a.normalPay(d.date)}>Back to normal</button>
            </li>
          ))}
        </ul>
      )}
      {(w.days?.length ?? 0) === 0 && w.rate !== null && <p className="soft">Holiday or double time? Just say so in Ask: “change my pay for today to double time”.</p>}

      {w.stubs.length > 0 && (
        <div className="workstubs">
          <h3 className="sect">Your paystubs</h3>
          {w.stubs.map((p) => {
            const v = VERDICT[p.verdict];
            return (
              <div className="workstub" key={p.id}>
                <div className="workstub-head"><strong>Paid {day(p.payDate)}</strong><span className={`pill ${v.cls}`}>{v.label}</span></div>
                <p>{p.summary}</p>
                {p.verdict !== "match" && p.reasons.length > 0 && <ul>{p.reasons.map((r) => <li key={r}>{r}</li>)}</ul>}
                {p.deposit && (p.depositDiff !== null && Math.abs(p.depositDiff) > 1
                  ? <p className="neg">The bank received {money(p.deposit.amount, 2)} on {short(p.deposit.date)}, which is {money(Math.abs(p.depositDiff), 2)} {p.depositDiff < 0 ? "less" : "more"} than the paystub's net of {money(p.net, 2)}.</p>
                  : <p className="soft">The bank received {money(p.deposit.amount, 2)} on {short(p.deposit.date)}, as the paystub says.</p>)}
              </div>
            );
          })}
        </div>
      )}
      {w.stubs.length === 0 && (
        <p className="soft">{w.stubPassword ? "No paystub read yet. Opus looks in your email every few hours." : "Save your paystub password under Settings so Opus can read your paystubs and check them against your hours."}</p>
      )}

      {w.recent.length > 0 && (
        <details className="workrecent">
          <summary>Recent shifts ({w.recent.length})</summary>
          <ul>{w.recent.map((r) => (
            <li key={r.id}><span>{day(r.date)}</span><span>{clock(r.from)} to {r.to ? clock(r.to) : "…"}</span><b>{hm(r.hours)}</b>{r.edited && <small className="soft">edited</small>}</li>
          ))}</ul>
        </details>
      )}

      {settings && <WorkSettings w={w} a={a} demo={demo} />}
    </section>
  );
}

function PendingShift({ p, a }: { p: WorkShift & { forgotten: boolean }; a: WorkActions }) {
  const [edit, setEdit] = useState(p.forgotten);
  const [from, setFrom] = useState(p.from);
  const [to, setTo] = useState(p.to ?? "");
  const [date, setDate] = useState(p.date);
  const busy = a.busy === `shift${p.id}`;
  const confirm = () => void (edit || p.forgotten ? a.confirm(p.id, { date, from, to }) : a.confirm(p.id));
  return (
    <div className="workshift">
      <div className="workshift-main">
        <strong>{day(p.date)}</strong>
        <span>{p.forgotten ? <>Started {clock(p.from)}. Opus did not hear you leave.</> : <>{clock(p.from)} to {clock(p.to!)} · {hm(p.hours)}</>}</span>
      </div>
      {edit && (
        <div className="workedit">
          <label>Day<input type="date" value={date} onChange={(e) => setDate(e.target.value)} /></label>
          <label>Started<input type="time" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
          <label>Finished<input type="time" value={to} onChange={(e) => setTo(e.target.value)} /></label>
        </div>
      )}
      <div className="workshift-actions">
        <button className="btn primary small" disabled={busy || (edit && (!from || !to))} onClick={confirm}>{edit ? "Save and confirm" : "Yes, that is right"}</button>
        {!p.forgotten && <button className="btn small" disabled={busy} onClick={() => setEdit(!edit)}>{edit ? "Cancel edit" : "Change times"}</button>}
        <button className="btn small" disabled={busy} onClick={() => void a.reject(p.id)}>Not work</button>
      </div>
    </div>
  );
}

function PhoneSetup({ w, a, origin, keyShown, copied, makeKey, copy }: { w: Work; a: WorkActions; origin: string; keyShown: string | null; copied: boolean; makeKey: () => void; copy: () => void }) {
  return (
    <div className="worksetup">
      <h3 className="sect">Connect your phone</h3>
      <p className="soft">Opus never sees where you are. OwnTracks has a circle around {w.place} and only tells Opus when you arrive and when you leave.</p>
      <ol>
        <li>Install <b>OwnTracks</b> on your phone and allow location <b>Always</b>.</li>
        <li>In OwnTracks, open Settings, Connection, and set Mode to <b>HTTP</b>. Turn on Authentication.</li>
        <li>URL: <code>{origin}/api/owntracks</code><br />Username: <code>{w.tracker.user}</code><br />Password: the key below.</li>
        <li>Open Regions and add one named exactly <b>{w.place}</b>, centred on your workplace, about 100 to 150 metres wide.</li>
        <li>Keep Tailscale on, so your phone can reach Opus. OwnTracks saves messages and sends them when it can.</li>
      </ol>
      {keyShown ? (
        <div className="workkey">
          <p className="soft">Copy this key into OwnTracks now. It is shown once and Opus keeps only a fingerprint of it.</p>
          <code className="keybox">{keyShown}</code>
          <button className="btn small" onClick={copy}>{copied ? "Copied" : "Copy"}</button>
        </div>
      ) : (
        <button className="btn small" disabled={a.busy === "workkey"} onClick={makeKey}>{w.tracker.set ? "Make a new key (the old one stops working)" : "Make my key"}</button>
      )}
    </div>
  );
}

function WorkSettings({ w, a, demo }: { w: Work; a: WorkActions; demo: boolean }) {
  const [place, setPlace] = useState(w.place);
  const [rate, setRate] = useState(w.rate !== null && w.rateSource === "you" ? String(w.rate) : "");
  const [ot, setOt] = useState(w.otAfter === null ? "" : String(w.otAfter));
  const [mult, setMult] = useState(String(w.otMult));
  const began = w.current?.period.start ?? "";
  const [start, setStart] = useState(began);
  useEffect(() => setStart(began), [began]);
  const [round, setRound] = useState(String(w.roundMin));
  const [from, setFrom] = useState(w.stubFrom);
  const [pw, setPw] = useState("");
  const [d, setD] = useState(""); const [f, setF] = useState(""); const [t, setT] = useState("");
  const save = () => void a.saveSettings({ place, rate: rate.trim() === "" ? null : Number(rate), otAfter: ot.trim() === "" ? null : Number(ot), otMult: Number(mult), ...(start && start !== began ? { periodStart: start } : {}), roundMin: Number(round), stubFrom: from });
  return (
    <div className="worksettings">
      <h3 className="sect">Your work</h3>
      <div className="payform">
        <label>Circle name in OwnTracks<input value={place} onChange={(e) => setPlace(e.target.value)} /></label>
        <label>Hourly rate before tax{w.rateSource === "paystub" && !rate ? " (using your paystub's)" : ""}<input inputMode="decimal" placeholder={w.rate !== null ? String(w.rate) : "22.50"} value={rate} onChange={(e) => setRate(e.target.value)} /></label>
        <label>Overtime after (hours a week)<input inputMode="decimal" placeholder="none" value={ot} onChange={(e) => setOt(e.target.value)} /></label>
        <label>Overtime pays<input inputMode="decimal" value={mult} onChange={(e) => setMult(e.target.value)} /></label>
        {began && <label>A pay period starts on{w.lagSource === "paystub" ? " (learned from a paystub)" : w.lagSource === "assumed" ? " (a guess, so check it)" : ""}<input type="date" value={start} onChange={(e) => setStart(e.target.value)} /></label>}
        <label>Round each shift to<select value={round} onChange={(e) => setRound(e.target.value)}><option value="0">the minute</option><option value="5">5 minutes</option><option value="6">6 minutes</option><option value="10">10 minutes</option><option value="15">15 minutes</option></select></label>
        <label>Paystub emails come from (optional)<input placeholder="part of the sender, like payroll" value={from} onChange={(e) => setFrom(e.target.value)} /></label>
        <button className="btn primary" disabled={a.busy === "worksave"} onClick={save}>Save</button>
      </div>

      <h3 className="sect">Paystubs in your email</h3>
      <p className="soft">Your paystub PDF is locked with a password. Save it here once and Opus opens each new paystub, reads the figures and checks them against your hours. The password is stored sealed on your server, only used to open those PDFs, and never shown to the AI, the logs or this page again.</p>
      <div className="payform">
        <label>Paystub password{w.stubPassword ? " (saved)" : ""}<input type="password" autoComplete="off" value={pw} placeholder={w.stubPassword ? "enter a new one to replace it" : ""} onChange={(e) => setPw(e.target.value)} /></label>
        <button className="btn primary" disabled={!pw || a.busy === "workpw"} onClick={() => void a.setStubPassword(pw).then((ok) => ok && setPw(""))}>Save password</button>
        {w.stubPassword && <button className="btn" onClick={() => void a.clearStubPassword()}>Remove it</button>}
        <button className="btn" disabled={demo || !w.stubPassword || a.busy === "workscan"} onClick={() => void a.scan()}>Look for paystubs now</button>
      </div>

      <h3 className="sect">Add a shift by hand</h3>
      <p className="soft">For a day your phone missed.</p>
      <div className="payform">
        <label>Day<input type="date" value={d} onChange={(e) => setD(e.target.value)} /></label>
        <label>Started<input type="time" value={f} onChange={(e) => setF(e.target.value)} /></label>
        <label>Finished<input type="time" value={t} onChange={(e) => setT(e.target.value)} /></label>
        <button className="btn primary" disabled={!d || !f || !t || a.busy === "workadd"} onClick={() => void a.addShift({ date: d, from: f, to: t }).then((ok) => { if (ok) { setD(""); setF(""); setT(""); } })}>Add shift</button>
      </div>
    </div>
  );
}

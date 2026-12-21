import { useState } from "react";
import type { State } from "../types";
import { ago } from "../format";
import { makeCaptureKey, req } from "../api";

const AUTO: { k: keyof State["autoApply"]; label: string; hint: string }[] = [
  { k: "reminder", label: "Reminders", hint: "Set when you ask. Undo cancels it." },
  { k: "calendar_event", label: "Calendar events", hint: "Added to Google Calendar when you ask. Undo removes it." },
  { k: "budget_move", label: "Moving money between budget lines", hint: "Changes your plan, so it asks first unless you turn this on." },
  { k: "budget_set", label: "Changing a budget line", hint: "Changes your plan, so it asks first unless you turn this on." },
  { k: "budget_add", label: "Adding a budget line", hint: "Changes your plan, so it asks first unless you turn this on." },
];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** Briefs, the calendar feed and quick capture from the phone. Lives on the Activity page next to Security. */
export function Connections({ s, onState }: { s: State; onState: (st: State) => void }) {
  const [url, setUrl] = useState("");
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [key, setKey] = useState("");
  const [setup, setSetup] = useState(false);
  const p = s.briefPrefs;
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const live = s.mode === "live";

  const go = async (name: string, fn: () => Promise<void>) => {
    setBusy(name); setErr("");
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "That didn't work. Try again."); }
    setBusy("");
  };
  const savePrefs = (next: State["briefPrefs"]) => go("prefs", async () => onState(await req("PUT", "briefs/prefs", next)));

  return (
    <section className="panel connections" aria-label="Briefs, calendar and capture">
      <div className="panel-head"><h2>Briefs, calendar and quick capture</h2>{!live && <span className="sample">Needs the live agent</span>}</div>

      <div className="conn-block integrations" aria-label="Integrations">
        <strong>Integrations</strong>
        {s.integrations && (
          <div className="int-row">
            <span className={`int-dot ${s.integrations.google.status === "connected" ? "ok" : s.integrations.google.status === "unavailable" ? "warn" : "bad"}`} aria-hidden="true" />
            <span><b>Google (Gmail and Calendar)</b><small className="soft"> {s.integrations.google.label}{s.integrations.google.lastOk ? ` · last worked ${ago(s.integrations.google.lastOk, s.now)}` : ""}</small>
              {s.integrations.google.detail && <small className="int-detail">{s.integrations.google.detail}</small>}
            </span>
          </div>
        )}
        {s.money.items.map((it) => (
          <div className="int-row" key={it.id}>
            <span className={`int-dot ${it.error ? "bad" : "ok"}`} aria-hidden="true" />
            <span><b>{it.institution}</b><small className="soft"> {it.error ? "Needs you to sign in again" : "Connected"}{it.lastSync ? ` · synced ${ago(it.lastSync, s.now)}` : ""}</small></span>
          </div>
        ))}
      </div>

      <div className="conn-block">
        <strong>Do it straight away</strong>
        <p className="hint">When you ask Opus for something in your own words, these happen at once and show an Undo button. Anything else waits in Approvals. If Opus read an email, a file, the web, your shop names or your calendar while answering, everything waits for your tap, whatever you pick here. Opus can never send email, pay or delete.</p>
        {AUTO.map((a) => (
          <label className="conn-row switchrow" key={a.k}>
            <input type="checkbox" checked={s.autoApply[a.k]} disabled={!live || busy === "auto"} onChange={(e) => go("auto", async () => onState(await req("PUT", "auto-apply", { ...s.autoApply, [a.k]: e.target.checked })))} />
            <span><b>{a.label}</b><small className="soft"> {a.hint}</small></span>
          </label>
        ))}
      </div>

      <div className="conn-block">
        <strong>Briefs</strong>
        <p className="hint">Written by Opus from your own numbers at the time you pick. Plain code, no model, so they cost nothing and cannot make things up.</p>
        <label className="conn-row">
          <input type="checkbox" checked={p.morning.on} disabled={!live || busy === "prefs"} onChange={(e) => savePrefs({ ...p, morning: { ...p.morning, on: e.target.checked } })} />
          <span>Morning brief at</span>
          <input type="time" value={p.morning.time} disabled={!live} onChange={(e) => e.target.value && savePrefs({ ...p, morning: { ...p.morning, time: e.target.value } })} />
        </label>
        <label className="conn-row">
          <input type="checkbox" checked={p.weekly.on} disabled={!live || busy === "prefs"} onChange={(e) => savePrefs({ ...p, weekly: { ...p.weekly, on: e.target.checked } })} />
          <span>Weekly money review on</span>
          <select value={p.weekly.day} disabled={!live} onChange={(e) => savePrefs({ ...p, weekly: { ...p.weekly, day: Number(e.target.value) } })}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>
          <span>at</span>
          <input type="time" value={p.weekly.time} disabled={!live} onChange={(e) => e.target.value && savePrefs({ ...p, weekly: { ...p.weekly, time: e.target.value } })} />
        </label>
        <div className="conn-row">
          <button className="btn small" disabled={!live || busy === "mk-morning"} onClick={() => go("mk-morning", async () => onState(await req("POST", "briefs/make", { kind: "morning" })))}>Write today's brief now</button>
          <button className="btn small" disabled={!live || busy === "mk-weekly"} onClick={() => go("mk-weekly", async () => onState(await req("POST", "briefs/make", { kind: "weekly" })))}>Write the money review now</button>
        </div>
      </div>

      <div className="conn-block">
        <strong>Calendar</strong>
        {s.calendar.connected ? (
          <>
            <p className="hint">
              Connected to {s.calendar.host}. {s.calendar.synced ? `Last read ${ago(s.calendar.synced, s.now)}.` : "Not read yet."} Opus can only read it, never change it.
              {s.calendar.error && <span className="neg"> The last try failed: {s.calendar.error}</span>}
            </p>
            <div className="conn-row">
              <button className="btn small" disabled={!live || busy === "cal"} onClick={() => go("cal", async () => onState(await req("POST", "calendar/refresh")))}>Read it again</button>
              <button className="btn small" disabled={!live || busy === "cal"} onClick={() => go("cal", async () => onState(await req("POST", "calendar/clear")))}>Disconnect</button>
            </div>
          </>
        ) : (
          <form className="conn-row stack" onSubmit={(e) => { e.preventDefault(); go("cal", async () => { onState(await req("PUT", "calendar", { url })); setUrl(""); }); }}>
            <p className="hint">Paste the private subscribe address from your calendar app (in Google Calendar: Settings, your calendar, "Secret address in iCal format"). Anyone with that address can read your calendar, so Opus keeps it locked and only fetches public https addresses.</p>
            <input type="url" placeholder="https://… .ics" value={url} onChange={(e) => setUrl(e.target.value)} autoComplete="off" spellCheck={false} disabled={!live} aria-label="Calendar address" />
            <button className="btn small primary" disabled={!live || !url.trim() || busy === "cal"}>{busy === "cal" ? "Reading…" : "Connect"}</button>
          </form>
        )}
      </div>

      <div className="conn-block">
        <strong>Quick capture from your iPhone</strong>
        <p className="hint">Say or share something to Opus without opening it: "remind me to call the dentist Friday at 2", or share a receipt photo. Reminders are set straight away; anything that changes your budget waits in Approvals.{s.capture.lastAt ? ` Last capture ${ago(s.capture.lastAt, s.now)}.` : ""}</p>
        {key && (
          <div className="keybox" role="status">
            <p className="soft">Copy this key into the Shortcut now. It is shown once and Opus keeps only a fingerprint of it.</p>
            <code className="key">{key}</code>
          </div>
        )}
        <div className="conn-row">
          <button className="btn small" disabled={!live || busy === "capkey"} onClick={() => go("capkey", async () => { const r = await makeCaptureKey(); onState(r.state); setKey(r.key); setSetup(true); })}>{s.capture.set ? "Make a new key (the old one stops working)" : "Make my key"}</button>
          <button className="btn small" onClick={() => setSetup((v) => !v)}>{setup ? "Hide the steps" : "Show the steps"}</button>
        </div>
        {setup && (
          <ol className="steps">
            <li>Open <b>Shortcuts</b> on your iPhone and make a new shortcut called <b>Tell Opus</b>.</li>
            <li>Add <b>Dictate Text</b>. Then add <b>Get Contents of URL</b> and set it to <code>{origin}/api/capture</code>, Method <b>POST</b>.</li>
            <li>Headers: <code>Authorization</code> = <code>Bearer</code> then a space then your key. <code>Content-Type</code> = <code>application/json</code>.</li>
            <li>Request Body: JSON, with one field <code>text</code> set to <b>Dictated Text</b>.</li>
            <li>Add <b>Get Dictionary Value</b> for <code>reply</code>, then <b>Show Notification</b>. Add the shortcut to your Home Screen, or say "Hey Siri, Tell Opus".</li>
            <li>To share a file or photo: turn on <b>Show in Share Sheet</b>, add <b>Base64 Encode</b> on the input, and send <code>file</code> as <code>name</code> (the file name) and <code>data</code> (the encoded text) next to <code>text</code>. PDF, photos, text, Word and Excel up to 6 MB.</li>
            <li>Keep Tailscale on, so your phone can reach Opus.</li>
          </ol>
        )}
      </div>
      {err && <p className="lock-err" role="alert">{err}</p>}
    </section>
  );
}

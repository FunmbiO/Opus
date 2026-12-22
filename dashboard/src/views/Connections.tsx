import { useState } from "react";
import type { State } from "../types";
import { ago } from "../format";
import { makeCaptureKey, req } from "../api";

/** What Opus is connected to, the calendar feed, and quick capture from the phone. */
export function Connections({ s, onState }: { s: State; onState: (st: State) => void }) {
  const [url, setUrl] = useState("");
  const [key, setKey] = useState("");
  const [setup, setSetup] = useState(false);
  const origin = typeof window === "undefined" ? "" : window.location.origin;
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const live = s.mode === "live";
  const go = async (name: string, fn: () => Promise<void>) => {
    setBusy(name); setErr("");
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "That didn't work. Try again."); }
    setBusy("");
  };

  return (
    <section className="panel connections" aria-label="Connections">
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
            <input className="inp" type="url" placeholder="https://… .ics" value={url} onChange={(e) => setUrl(e.target.value)} autoComplete="off" spellCheck={false} disabled={!live} aria-label="Calendar address" />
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

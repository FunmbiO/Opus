import { useEffect, useState } from "react";
import type { State, SystemHealth } from "../types";
import { ago } from "../format";
import { SubNav } from "../components/SubNav";
import { WeekChart, Legend } from "../components/WeekChart";
import { Automations } from "./Automations";
import { Connections } from "./Connections";
import { Senders } from "./Senders";
import { Models } from "./Models";
import { changePassword, req, signOut, signOutOthers, systemHealth } from "../api";

export type SettingsView = "automations" | "connections" | "system" | "log";
type Theme = "system" | "light" | "dark";
const VIEWS: { id: SettingsView; label: string }[] = [{ id: "automations", label: "Automations" }, { id: "connections", label: "Connections" }, { id: "system", label: "System" }, { id: "log", label: "Activity log" }];

export function Settings({ s, onState, onSignedOut, view, setView, theme, setTheme }: { s: State; onState: (st: State) => void; onSignedOut: () => void; view: SettingsView; setView: (v: SettingsView) => void; theme: Theme; setTheme: (t: Theme) => void }) {
  return (
    <div className="view">
      <SubNav label="Settings" items={VIEWS} at={view} go={setView} />
      {view === "automations" && <Automations s={s} onState={onState} />}
      {view === "connections" && <><Connections s={s} onState={onState} /><Senders s={s} onState={onState} /></>}
      {view === "system" && (
        <>
          <section className="panel row-panel" aria-label="Appearance"><div><h2>Appearance</h2></div>
            <div className="seg" role="group" aria-label="Theme">{(["dark", "light", "system"] as Theme[]).map((t) => <button key={t} aria-pressed={theme === t} className={theme === t ? "on" : ""} onClick={() => setTheme(t)}>{t === "system" ? "Match device" : t === "dark" ? "Dark" : "Light"}</button>)}</div>
          </section>
          <Health live={s.mode === "live"} />
          <Safety s={s} onState={onState} onSignedOut={onSignedOut} />
          <Models s={s} onState={onState} />
        </>
      )}
      {view === "log" && <Log s={s} />}
    </div>
  );
}

/** What Opus did, and how much mail it sorted. */
function Log({ s }: { s: State }) {
  return (
    <>
      <section className="panel" aria-label="Mail this week"><div className="panel-head"><h2>Mail sorted this week</h2></div><WeekChart week={s.week} /><Legend /></section>
      <ol className="timeline">
        {s.activity.map((a) => (
          <li key={a.id}>
            <span className={`node k-${a.kind}`} />
            <div>
              <div className="t-sum">{a.summary}</div>
              <div className="t-meta">{a.job} · {ago(a.ts, s.now)}</div>
            </div>
          </li>
        ))}
        {s.activity.length === 0 && <p className="empty">No activity yet.</p>}
      </ol>
    </>
  );
}

const dur = (sec: number) => (sec < 3600 ? `${Math.round(sec / 60)} min` : sec < 172_800 ? `${Math.round(sec / 3600)} hours` : `${Math.round(sec / 86_400)} days`);
const gb = (mb: number) => (mb >= 1024 ? `${(mb / 1024).toFixed(1)} GB` : `${Math.round(mb)} MB`);
/** How the server is doing right now. Asked for when this page opens and every 30 seconds while it stays open. */
function Health({ live }: { live: boolean }) {
  const [h, setH] = useState<SystemHealth | null>(null);
  const [err, setErr] = useState("");
  useEffect(() => {
    if (!live) return;
    const get = () => { if (document.visibilityState === "visible") systemHealth().then((x) => { setH(x); setErr(""); }).catch(() => setErr("Opus did not answer.")); };
    get();
    const t = setInterval(get, 30_000);
    return () => clearInterval(t);
  }, [live]);
  if (!live) return <section className="panel" aria-label="Server"><div className="panel-head"><h2>Server</h2></div><p className="empty">Shows memory, speed, disk and background jobs when Opus is running on your server.</p></section>;
  if (!h) return <section className="panel" aria-label="Server"><div className="panel-head"><h2>Server</h2></div><p className="empty">{err || "Checking…"}</p></section>;
  const failing = h.jobs.filter((j) => j.failing > 0);
  const freeLow = h.memory.serverFreeMb < 200, diskLow = h.disk.freeMb !== null && h.disk.freeMb < 2048;
  const facts: [string, string, boolean?][] = [
    ["Running for", dur(h.uptimeSec)], ["Opus is using", gb(h.memory.opusMb)], ["Memory free", `${gb(h.memory.serverFreeMb)} of ${gb(h.memory.serverTotalMb)}`, freeLow],
    ["Answers in", h.api.medianMs === null ? "—" : `${h.api.medianMs} ms, slowest ${h.api.slowMs} ms`], ["Database", gb(h.disk.databaseMb)], ["Disk free", h.disk.freeMb === null ? "—" : gb(h.disk.freeMb), diskLow],
  ];
  return (
    <section className="panel" aria-label="Server">
      <div className="panel-head"><h2>Server</h2><small className={failing.length || freeLow || diskLow ? "neg" : "soft"}>{failing.length ? `${failing.length} job${failing.length === 1 ? "" : "s"} failing` : freeLow ? "Low on memory" : diskLow ? "Low on disk" : "All well"}</small></div>
      <dl className="facts">{facts.map(([k, v, bad]) => <div key={k} className={bad ? "bad" : undefined}><dt>{k}</dt><dd>{v}</dd></div>)}</dl>
      {failing.map((j) => <p className="lock-err" key={j.name}>{j.label}: failed {j.failing} time{j.failing === 1 ? "" : "s"} in a row. {j.lastError}</p>)}
      <details className="more"><summary>Background jobs ({h.jobs.length})</summary>
        <table className="paths jobs"><thead><tr><th>Job</th><th>Every</th><th>Last worked</th><th>Took</th></tr></thead>
          <tbody>{h.jobs.map((j) => <tr key={j.name}><th>{j.label}{j.running && <small> running</small>}</th><td>{j.everyMin >= 60 ? `${Math.round(j.everyMin / 60)} h` : `${j.everyMin} min`}</td><td className={j.failing ? "bad" : undefined}>{j.lastOk ? ago(j.lastOk, h.at) : "not yet"}</td><td>{j.lastMs === null ? "—" : j.lastMs < 1000 ? `${j.lastMs} ms` : `${(j.lastMs / 1000).toFixed(1)} s`}</td></tr>)}</tbody></table>
      </details>
    </section>
  );
}

/** Backups, devices and the password. */
function Safety({ s, onState, onSignedOut }: { s: State; onState: (st: State) => void; onSignedOut: () => void }) {
  const [pw, setPw] = useState(false);
  const [sErr, setSErr] = useState("");
  const [sMsg, setSMsg] = useState("");
  const sec = s.security;
  const [busy, setBusy] = useState(false);
  const [err, setErr] = useState("");
  const b = s.backup;
  const stale = b.lastAt ? Date.now() - new Date(b.lastAt).getTime() > 48 * 3_600_000 : true;
  const backup = async () => {
    setBusy(true); setErr("");
    try { onState(await req("POST", "backup")); } catch (e) { setErr(e instanceof Error ? e.message : "Backup failed."); }
    setBusy(false);
  };
  const guard = async (fn: () => Promise<void>) => { setSErr(""); setSMsg(""); try { await fn(); } catch (e) { setSErr(e instanceof Error ? e.message : "That didn't work."); } };
  const submitPw = (e: React.FormEvent<HTMLFormElement>) => {
    e.preventDefault();
    const f = new FormData(e.currentTarget);
    guard(async () => { onState(await changePassword(String(f.get("cur") ?? ""), String(f.get("next") ?? ""))); setPw(false); setSMsg("Password changed. Your other devices were signed out."); });
  };
  return (
    <>
      {s.mode === "live" && (
        <section className="panel backup">
          <div>
            <strong>Backups</strong>
            <p className={stale ? "hint neg" : "hint"}>
              {b.lastAt ? `Last backup ${ago(b.lastAt, s.now)}.` : "No backup yet."} {b.count} cop{b.count === 1 ? "y" : "ies"} kept (newest 14, one a day) in <code>{b.folder}</code>. They hold your clients, contracts, budget, notes and activity, and stay on this computer.
            </p>
            {err && <p className="lock-err" role="alert">{err}</p>}
          </div>
          <button className="btn small" onClick={backup} disabled={busy}>{busy ? "Backing up…" : "Back up now"}</button>
        </section>
      )}
      {s.mode === "live" && sec.passwordSet && (
        <section className="panel secure">
          <div className="sec-top">
            <div>
              <strong>Security</strong>
              <p className="hint">
                Signed in on {sec.sessions} device{sec.sessions === 1 ? "" : "s"}{sec.lastLoginAt ? `, last sign-in ${ago(sec.lastLoginAt, s.now)}` : ""}. Sessions end after 30 days, or 14 days unused.
                {" "}Saved files and backups are encrypted{sec.encryption === "windows-dpapi" ? " with a key locked to your Windows login." : " with a key file kept outside the Opus folder."}
              </p>
            </div>
            <div className="sec-btns">
              <button className="btn small" onClick={() => setPw((v) => !v)}>Change password</button>
              <button className="btn small" disabled={sec.sessions < 2} onClick={() => guard(async () => { onState(await signOutOthers()); setSMsg("Every other device is signed out."); })}>Sign out other devices</button>
              <button className="btn small" onClick={async () => { await signOut(); onSignedOut(); }}>Sign out</button>
            </div>
          </div>
          {pw && (
            <form className="pwform" onSubmit={submitPw}>
              <input name="cur" type="password" autoComplete="current-password" placeholder="Current password" required />
              <input name="next" type="password" autoComplete="new-password" placeholder="New password (12+ characters)" minLength={12} required />
              <button className="btn small primary">Save</button>
            </form>
          )}
          {sErr && <p className="lock-err" role="alert">{sErr}</p>}
          {sMsg && <p className="hint" role="status">{sMsg}</p>}
        </section>
      )}
    </>
  );
}

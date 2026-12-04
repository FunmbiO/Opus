import { useEffect, useState } from "react";
import type { NoteKind, NotifyPrefs, State } from "../types";
import { ago } from "../format";
import { Icon } from "./Icons";
import { permission, support, thisDeviceEndpoint } from "../push";

export interface NoteActions {
  read: (ids?: number[]) => void;
  clear: () => void;
  savePrefs: (p: NotifyPrefs) => void;
  enable: () => void;
  disable: () => void;
  test: () => void;
  busy: string | null;
}

const KIND: Record<NoteKind, { label: string; icon: string; hint: string }> = {
  approval: { label: "Needs your decision", icon: "approve", hint: "Drafts to review and items in your approval queue" },
  client: { label: "Clients", icon: "clients", hint: "New inquiries and contracts" },
  money: { label: "Money", icon: "wallet", hint: "Big card charges and spending warnings" },
  security: { label: "Security", icon: "shield", hint: "Someone guessing your password. Always on." },
  system: { label: "Opus itself", icon: "alert", hint: "Expired Google login and similar problems" },
};
const ORDER: NoteKind[] = ["approval", "client", "money", "security", "system"];

function Switch({ on, onChange, label, hint, locked }: { on: boolean; onChange: (v: boolean) => void; label: string; hint?: string; locked?: boolean }) {
  return (
    <label className={locked ? "nswitch locked" : "nswitch"}>
      <span><b>{label}</b>{hint && <small>{hint}</small>}</span>
      <input type="checkbox" role="switch" checked={on} disabled={locked} onChange={(e) => onChange(e.target.checked)} />
      <i aria-hidden="true" />
    </label>
  );
}

/** The bell: every alert Opus has raised, plus the settings for which ones reach your phone. */
export function NotificationCentre({ s, a, go, onClose }: { s: State; a: NoteActions; go: (tab: string) => void; onClose: () => void }) {
  const n = s.notifications;
  const live = s.mode === "live";
  const [here, setHere] = useState<string | null>(null);
  const sup = support(), perm = permission();
  useEffect(() => { void thisDeviceEndpoint().then(setHere); }, [n.devices]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [onClose]);

  const on = !!here && perm === "granted" && n.devices > 0;
  const set = (patch: Partial<NotifyPrefs>) => a.savePrefs({ ...n.prefs, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || n.prefs.tz, ...patch });
  const status = !live ? "Phone alerts need your own Opus running. This preview only shows how the inbox looks."
    : sup === "needs-install" ? "On iPhone, add Opus to your Home Screen first (Share, then Add to Home Screen) and open it from there. Then come back here."
    : sup === "insecure" ? "Alerts need a secure address. Open Opus through your Tailscale https address."
    : sup === "unsupported" ? "This browser can't receive push alerts."
    : perm === "denied" ? "Notifications are blocked for Opus. Turn them on in your phone's Settings, then press the button again."
    : on ? "Alerts are on for this device."
    : "Alerts are off for this device.";

  return (
    <div className="scrim right" onMouseDown={onClose}>
      <aside className="drawer notes" role="dialog" aria-label="Notifications" onMouseDown={(e) => e.stopPropagation()}>
        <div className="drawer-top">
          <h2 className="drawer-title">Notifications{n.unread > 0 && <b className="badge inline">{n.unread}</b>}</h2>
          <button className="icon-btn" onClick={onClose} aria-label="Close"><Icon name="x" /></button>
        </div>

        <div className="note-tools">
          <button className="btn small" disabled={n.unread === 0} onClick={() => a.read()}>Mark all read</button>
          <button className="btn small" disabled={n.items.length === 0} onClick={a.clear}>Clear all</button>
        </div>

        {n.items.length === 0
          ? <p className="hint">Nothing yet. When Opus needs you, it shows up here.</p>
          : (
            <ul className="note-list">
              {n.items.map((i) => (
                <li key={i.id}>
                  <button className={i.read ? "note" : "note unread"} onClick={() => { if (!i.read) a.read([i.id]); if (i.tab) { go(i.tab); onClose(); } }}>
                    <span className={`note-ic k-${i.kind}`}><Icon name={KIND[i.kind].icon} size={18} /></span>
                    <span className="note-txt"><b>{i.body}</b><small>{KIND[i.kind].label} · {ago(i.ts, s.now)}</small></span>
                    {!i.read && <i className="dot" aria-label="Unread" />}
                  </button>
                </li>
              ))}
            </ul>
          )}

        <section className="note-settings">
          <h3>Phone alerts</h3>
          <p className="hint" role="status">{status}</p>
          <div className="note-tools">
            {on
              ? <button className="btn small" disabled={a.busy === "push"} onClick={a.disable}>Turn off for this device</button>
              : <button className="btn small primary" disabled={!live || a.busy === "push" || sup === "needs-install" || sup === "insecure" || sup === "unsupported"} onClick={a.enable}>Turn on for this device</button>}
            <button className="btn small" disabled={!live || n.devices === 0 || a.busy === "test"} onClick={a.test}>Send a test</button>
          </div>
          {live && <p className="hint">{n.devices === 0 ? "No device is set up yet." : `${n.devices} device${n.devices === 1 ? "" : "s"} will get alerts.`}{n.telegram ? " Telegram is the backup if none can be reached." : ""}</p>}

          <h3>What to alert me about</h3>
          {ORDER.map((k) => (
            <Switch key={k} label={KIND[k].label} hint={KIND[k].hint} on={n.prefs.kinds[k]} locked={k === "security" || !live}
              onChange={(v) => set({ kinds: { ...n.prefs.kinds, [k]: v } })} />
          ))}

          <h3>Quiet hours</h3>
          <Switch label="Hold alerts overnight" hint="They still land here. Urgent ones (new clients, security) come through anyway." on={n.prefs.quiet.on} locked={!live}
            onChange={(v) => set({ quiet: { ...n.prefs.quiet, on: v } })} />
          {n.prefs.quiet.on && (
            <div className="quiet-times">
              <label>From <input type="time" value={n.prefs.quiet.from} disabled={!live} onChange={(e) => e.target.value && set({ quiet: { ...n.prefs.quiet, from: e.target.value } })} /></label>
              <label>Until <input type="time" value={n.prefs.quiet.to} disabled={!live} onChange={(e) => e.target.value && set({ quiet: { ...n.prefs.quiet, to: e.target.value } })} /></label>
            </div>
          )}

          <h3>Privacy</h3>
          <Switch label="Hide details on the lock screen" hint="Alerts say &ldquo;Client update&rdquo; instead of names, shops and amounts. Open Opus to read them." on={n.prefs.hideDetails} locked={!live}
            onChange={(v) => set({ hideDetails: v })} />
        </section>
      </aside>
    </div>
  );
}

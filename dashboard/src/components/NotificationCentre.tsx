import { useEffect, useState } from "react";
import type { MoneyPrefs, NoteKind, NotificationItem, NotifyPrefs, State } from "../types";
import { ago } from "../format";
import { Icon } from "./Icons";
import { permission, support, thisDeviceEndpoint } from "../push";
import { useScrollLock } from "../scrollLock";

export interface NoteActions {
  read: (ids?: number[]) => void;
  clear: () => void;
  savePrefs: (p: NotifyPrefs) => void;
  enable: () => void;
  disable: () => void;
  test: () => void;
  shopRule: (id: number, rule: "never" | "always" | "clear") => void;
  removeRule: (key: string) => void;
  busy: string | null;
}

const KIND: Record<NoteKind, { label: string; icon: string; hint: string }> = {
  approval: { label: "Needs your decision", icon: "approve", hint: "Drafts to review and items in your approval queue" },
  client: { label: "Clients", icon: "clients", hint: "New inquiries and contracts" },
  money: { label: "Money", icon: "wallet", hint: "Purchases, pay, bills and your budget. Fine-tune below." },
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
  useScrollLock();
  const n = s.notifications;
  const live = s.mode === "live";
  const [here, setHere] = useState<string | null>(null);
  const [tune, setTune] = useState<number | null>(null);
  const sup = support(), perm = permission();
  useEffect(() => { void thisDeviceEndpoint().then(setHere); }, [n.devices]);
  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, [onClose]);

  const rules = new Map(n.rules.map((r) => [r.key, r.level]));
  const on = !!here && perm === "granted" && n.devices > 0;
  const set = (patch: Partial<NotifyPrefs>) => a.savePrefs({ ...n.prefs, tz: Intl.DateTimeFormat().resolvedOptions().timeZone || n.prefs.tz, ...patch });
  const setMoney = (patch: Partial<MoneyPrefs>) => set({ money: { ...n.prefs.money, ...patch } });
  const status = !live ? "Phone alerts need your own Opus running. This preview only shows how the inbox looks."
    : sup === "needs-install" ? "On iPhone, add Opus to your Home Screen first (Share, then Add to Home Screen) and open it from there. Then come back here."
    : sup === "insecure" ? "Alerts need a secure address. Open Opus through your Tailscale https address."
    : sup === "unsupported" ? "This browser can't receive push alerts."
    : perm === "denied" ? "Notifications are blocked for Opus. Turn them on in your phone's Settings, then press the button again."
    : on ? "Alerts are on for this device."
    : "Alerts are off for this device.";

  const item = (i: NotificationItem) => (
    <li key={i.id} className={i.resolved ? "quietnote resolved" : i.level === "quiet" ? "quietnote" : undefined}>
      <button className={i.read ? "note" : "note unread"} onClick={() => { if (!i.read) a.read([i.id]); if (i.tab) { go(i.tab); onClose(); } }}>
        <span className={`note-ic k-${i.kind}`}><Icon name={KIND[i.kind].icon} size={18} /></span>
        <span className="note-txt">
          <b>{i.body}</b>
          {i.why && <em className="why">{i.why}</em>}
          <small>{KIND[i.kind].label}{i.resolved ? " · resolved" : i.level === "urgent" ? " · urgent" : i.level === "quiet" ? " · quiet" : ""} · {ago(i.ts, s.now)}</small>
        </span>
        {!i.read && <i className="dot" aria-label="Unread" />}
      </button>
      {i.shop && (
        <div className="tune">
          <button className="textbtn" aria-expanded={tune === i.id} onClick={() => setTune(tune === i.id ? null : i.id)}>{tune === i.id ? "Close" : "Adjust"}</button>
          {tune === i.id && (
            <span className="tune-row">
              {rules.get(i.shop.key) === "never" || rules.get(i.shop.key) === "always"
                ? <button className="btn small" onClick={() => { a.shopRule(i.id, "clear"); setTune(null); }}>Let Opus decide for {i.shop.label}</button>
                : <>
                    <button className="btn small" onClick={() => { a.shopRule(i.id, "never"); setTune(null); }}>Never alert for {i.shop.label}</button>
                    <button className="btn small" onClick={() => { a.shopRule(i.id, "always"); setTune(null); }}>Always alert for {i.shop.label}</button>
                  </>}
            </span>
          )}
        </div>
      )}
    </li>
  );
  const open = n.items.filter((i) => !i.resolved);
  const done = n.items.filter((i) => i.resolved);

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
            <>
              <ul className="note-list">{open.map(item)}</ul>
              {done.length > 0 && (
                <details className="note-resolved">
                  <summary>Resolved ({done.length})</summary>
                  <ul className="note-list">{done.map(item)}</ul>
                </details>
              )}
            </>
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

          <h3>Money alerts</h3>
          <p className="hint">Every purchase, deposit, bill and budget change is saved here. This decides which of them buzz your phone.</p>
          <div className="chips mode-chips" role="radiogroup" aria-label="Money alerts">
            {([["smart", "Let Opus decide"], ["all", "Everything"], ["big", "Only big ones"]] as const).map(([v, label]) => (
              <button key={v} role="radio" aria-checked={n.prefs.money.mode === v} className={n.prefs.money.mode === v ? "chip on" : "chip"} disabled={!live} onClick={() => setMoney({ mode: v })}>{label}</button>
            ))}
          </div>
          <p className="hint">{n.prefs.money.mode === "smart"
            ? "Opus buzzes you for the unusual: a first visit, a spike, a possible double charge, a fee, your pay, a bill or a budget line running out. Routine purchases stay quiet in this list, each with its reason."
            : n.prefs.money.mode === "all" ? "Every transaction buzzes. Opus still flags the risky ones as urgent." : "Only charges at or above your line buzz you. Possible double charges and fees still do."}</p>
          <label className="amount-row">Big means ${" "}<input type="number" inputMode="numeric" min={0} step={10} value={n.prefs.money.bigOver} disabled={!live}
            onChange={(e) => e.target.value !== "" && setMoney({ bigOver: Number(e.target.value) })} /> or more</label>
          {([["spending", "Spending", "Card purchases and money you send"], ["income", "Money coming in", "Pay, deposits and refunds"], ["bills", "Bills and renewals", "What is due soon, price changes, a bank that needs you"], ["budget", "Budget", "Lines filling up, goals, your month"]] as const).map(([k, label, hint]) => (
            <Switch key={k} label={label} hint={hint} on={n.prefs.money.types[k]} locked={!live || !n.prefs.kinds.money}
              onChange={(v) => setMoney({ types: { ...n.prefs.money.types, [k]: v } })} />
          ))}
          {n.rules.length > 0 && (
            <div className="rules">
              <b>Shops you told Opus about</b>
              {n.rules.map((r) => (
                <div key={r.key} className="rule-row"><span>{r.level === "never" ? "Never alert" : "Always alert"}: {r.label}</span><button className="textbtn" onClick={() => a.removeRule(r.key)}>Remove</button></div>
              ))}
            </div>
          )}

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

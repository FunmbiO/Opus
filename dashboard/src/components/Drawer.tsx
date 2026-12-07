import { useEffect, useRef, useState } from "react";
import type { Draft, State } from "../types";
import { CAT, ago } from "../format";
import { Icon } from "./Icons";
import { useScrollLock } from "../scrollLock";
import { ApiError, req } from "../api";

const EMAIL = /^[^\s@<>,;"]+@[^\s@<>,;"]+\.[^\s@<>,;"]+$/;

/** What would make sending a mistake, worked out as you type. The agent checks the same things again before it sends. */
function problemsOf(to: string, subject: string, body: string): string[] {
  const out: string[] = [];
  const t = to.trim();
  if (!t) out.push("Add who it is going to.");
  else if (!t.split(",").every((x) => EMAIL.test(x.trim().replace(/^.*<(.+)>$/, "$1")))) out.push("That address does not look right.");
  if (!subject.trim()) out.push("Add a subject.");
  if (!body.trim()) out.push("The message is empty.");
  if (/\[CONFIRM:/i.test(body) || /\[CONFIRM:/i.test(subject)) out.push("There is still a [CONFIRM: …] note in it. Replace it with the real detail, or take it out.");
  return out;
}

interface Props {
  draft: Draft; now: string; demo: boolean;
  onClose: () => void; onState: (s: State) => void; refresh: () => void;
}

/** Read, edit and send an email Opus wrote. Sending starts a 10 second countdown you can cancel. */
export function DraftDrawer({ draft, now, demo, onClose, onState, refresh }: Props) {
  useScrollLock();
  const [to, setTo] = useState(draft.to);
  const [subject, setSubject] = useState(draft.subject);
  const [body, setBody] = useState(draft.body);
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [saved, setSaved] = useState(false);
  const [menu, setMenu] = useState(false);
  const [left, setLeft] = useState(0);
  const version = useRef(draft.version);
  const sending = draft.status === "sending";
  const dirty = to !== draft.to || subject !== draft.subject || body !== draft.body;
  const problems = problemsOf(to, subject, body);

  // When someone else changes the draft (another device), take their version unless you are in the middle of typing.
  useEffect(() => {
    if (draft.version !== version.current && !dirty) { setTo(draft.to); setSubject(draft.subject); setBody(draft.body); }
    version.current = draft.version;
  }, [draft.version]); // eslint-disable-line react-hooks/exhaustive-deps

  // The countdown. When it reaches zero, ask for the new state a couple of times: the draft leaves the list once it has gone.
  useEffect(() => {
    if (!sending || !draft.sendAt) return;
    const end = Date.parse(draft.sendAt);
    const tick = () => setLeft(Math.max(0, Math.ceil((end - Date.now()) / 1000)));
    tick();
    const t = setInterval(tick, 250);
    const r1 = setTimeout(refresh, Math.max(0, end - Date.now()) + 1800);
    const r2 = setTimeout(refresh, Math.max(0, end - Date.now()) + 4500);
    return () => { clearInterval(t); clearTimeout(r1); clearTimeout(r2); };
  }, [sending, draft.sendAt]); // eslint-disable-line react-hooks/exhaustive-deps

  const call = async (name: string, fn: () => Promise<State>, then?: () => void) => {
    setBusy(name); setErr("");
    try { onState(await fn()); then?.(); }
    catch (e) { setErr(e instanceof ApiError && e.problems?.length ? `${e.message} ${e.problems.join(" ")}` : e instanceof Error ? e.message : "That didn't work. Try again."); }
    setBusy("");
  };
  const save = () => call("save", () => req("PUT", `drafts/${draft.id}`, { to, subject, body }), () => { setSaved(true); setTimeout(() => setSaved(false), 1800); });
  const send = () => demo ? setErr("Sending is switched off in the demo.") : call("send", () => req("POST", `drafts/${draft.id}/send`, { approved: true, to, subject, body, version: draft.version }));
  const unsend = () => call("unsend", () => req("POST", `drafts/${draft.id}/unsend`));
  const dismiss = (never: boolean) => call("dismiss", () => req("POST", `drafts/${draft.id}/dismiss`, { never }), onClose);
  // Closing keeps what you typed, so nothing is lost by swiping the panel away.
  const close = () => { if (dirty && !sending && !demo) req("PUT", `drafts/${draft.id}`, { to, subject, body }).then(onState).catch(() => undefined); onClose(); };

  useEffect(() => {
    const f = (e: KeyboardEvent) => e.key === "Escape" && close();
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  });

  const reply = draft.kind === "reply";
  const name = draft.sender.replace(/<.*>/, "").trim();
  return (
    <div className="scrim right" onMouseDown={close}>
      <aside className="drawer draft-editor" role="dialog" aria-label="Review and send" onMouseDown={(e) => e.stopPropagation()}>
        <div className="drawer-top">
          <span className="chip-cat"><i style={{ background: CAT[draft.category].color }} />{reply ? "Reply" : "New email"}</span>
          <button className="icon-btn" onClick={close} aria-label="Close"><Icon name="x" /></button>
        </div>

        <div className="from">{reply && name ? `Reply to ${name} · ` : ""}written {ago(draft.createdAt, now)}</div>

        {draft.tainted && <p className="warn-note" role="note">Opus read other mail or the web while writing this. Check who it is going to and every line before you send.</p>}

        <label className="field">To
          <input type="email" inputMode="email" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value)} disabled={sending} placeholder="name@example.com" />
        </label>
        <label className="field">Subject
          <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} disabled={sending} />
        </label>
        <label className="field grow">Message
          <textarea value={body} onChange={(e) => setBody(e.target.value)} disabled={sending} rows={12} />
        </label>

        {!sending && problems.length > 0 && <ul className="problems" role="status">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        {err && <p className="lock-err" role="alert">{err}</p>}

        <div className="draft-actions">
          {sending ? (
            <div className="countdown" role="status">
              <span>Sending in {left}s…</span>
              <button className="btn primary" onClick={unsend} disabled={busy === "unsend"}>Undo</button>
            </div>
          ) : (
            <>
              <button className="btn primary" onClick={send} disabled={busy !== "" || problems.length > 0}><Icon name="send" size={16} /> Send</button>
              <button className="btn" onClick={save} disabled={busy !== "" || !dirty}>{saved ? "Saved" : "Save"}</button>
              <button className="btn" onClick={() => setMenu((v) => !v)} aria-expanded={menu}>Dismiss</button>
            </>
          )}
        </div>
        {menu && !sending && (
          <div className="dismiss-menu">
            <button className="btn" onClick={() => dismiss(false)} disabled={busy !== ""}>No reply needed</button>
            {reply && <button className="btn" onClick={() => dismiss(true)} disabled={busy !== ""}>No reply needed, and never draft one for {name || "this sender"}</button>}
          </div>
        )}
        {draft.viewUrl && <a className="link" href={draft.viewUrl} target="_blank" rel="noreferrer">Open in Gmail <Icon name="external" size={14} /></a>}
        <p className="drawer-note">Nothing is sent until you press Send. After that you have 10 seconds to undo.</p>
      </aside>
    </div>
  );
}

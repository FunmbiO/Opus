import { useEffect, useRef, useState } from "react";
import type { Draft, State } from "../types";
import { ago } from "../format";
import { dateAsked, fill, missingIn, phrase, question, type Missing } from "../confirm";
import { Cursor } from "./Code";
import { Icon } from "./Icons";
import { useScrollLock } from "../scrollLock";
import { ApiError, req } from "../api";
import { composeLink, draftLink, follow, gmailApp, tookToGmail } from "../gmail";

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
  draft: Draft; now: string; demo: boolean; say: (m: string) => void;
  onClose: () => void; onState: (s: State) => void; refresh: () => void;
}

const COUNT = ["no", "one", "two", "three", "four", "five", "six"];

/**
 * Finish and send an email Opus wrote. Each thing Opus did not know is a question at the top, and your answer appears in
 * the message as you give it. Sending starts a 10 second countdown you can cancel.
 */
export function DraftDrawer({ draft, now, demo, say, onClose, onState, refresh }: Props) {
  useScrollLock();
  const [to, setTo] = useState(draft.to);
  const [subject, setSubject] = useState(draft.subject);
  /** The message with its notes still in it. What is shown, saved and sent is `body`: the same text with your answers in. */
  const [text, setText] = useState(draft.body);
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const [editing, setEditing] = useState(false);
  const body = fill(text, answers);
  const setBody = (v: string) => { setText(v); setAnswers({}); };
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const [menu, setMenu] = useState(false);
  const [left, setLeft] = useState(0);
  /** The draft as it was when these fields were filled in, to tell your typing apart from a change made somewhere else. */
  const base = useRef(draft);
  const sending = draft.status === "sending";
  const dirty = to !== draft.to || subject !== draft.subject || body !== draft.body;
  const problems = problemsOf(to, subject, body);

  // When the draft changes somewhere else (in Gmail, or on another device), take that version unless you are in the middle of typing.
  useEffect(() => {
    const b = base.current, typed = to !== b.to || subject !== b.subject || body !== b.body;
    if (draft.version !== b.version && !typed) { setTo(draft.to); setSubject(draft.subject); setBody(draft.body); }
    base.current = draft;
  }, [draft.version]); // eslint-disable-line react-hooks/exhaustive-deps

  // Gmail may hold a newer version, or you may have sent it from there. Ask once, each time this opens.
  useEffect(() => {
    if (demo || sending) return;
    req("POST", `drafts/${draft.id}/check`).then((s) => { onState(s); if (!s.drafts.some((d) => d.id === draft.id)) say("You already sent this one from Gmail."); }).catch(() => undefined);
  }, [draft.id]); // eslint-disable-line react-hooks/exhaustive-deps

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
    catch (e) { setErr(e instanceof ApiError && e.problems?.length ? `${e.message} ${e.problems.join(" ")}` : e instanceof Error ? e.message : "That didn't work. Try again."); refresh(); }
    setBusy("");
  };
  // "Later" keeps what you typed and says so if it could not, unlike the X, which never keeps you waiting.
  const later = () => { if (dirty && !demo) void call("save", () => req("PUT", `drafts/${draft.id}`, { to, subject, body }), onClose); else onClose(); };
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

  const [opened, setOpened] = useState(false);
  const app = gmailApp(), extra = (draft.gmail?.files ?? 0) > 0;
  /** Saves what is on the screen to the Gmail draft, then goes there. When nothing needs saving it is a plain link, which opens at once. */
  const ready = !dirty && draft.gmail?.saved ? draftLink(draft, { to, subject, body }) : null;
  const leave = () => { tookToGmail(draft.id); setOpened(true); };
  const toGmail = async () => {
    if (demo) { setErr("Opening Gmail is switched off in the demo."); return; }
    const tab = app ? null : window.open("", "_blank"); // a browser only allows a new tab during the tap itself
    setBusy("gmail"); setErr("");
    try {
      const s = await req("POST", `drafts/${draft.id}/gmail`, { to, subject, body }), d = s.drafts.find((x) => x.id === draft.id);
      const href = d && draftLink(d, d);
      if (href) { leave(); follow(href, tab); } else tab?.close();
      onState(s);
    } catch (e) { tab?.close(); setErr(e instanceof Error ? e.message : "That didn't work. Try again."); refresh(); }
    setBusy("");
  };

  const reply = draft.kind === "reply";
  const name = draft.sender.replace(/<.*>/, "").trim(), first = name.split(/\s+/)[0] ?? "";
  const who = reply && first && !first.includes("@") ? first : "";
  const notes = missingIn(text), open = missingIn(body).length;
  const other = problems.filter((p) => !p.includes("[CONFIRM"));
  const inSubject = /\[CONFIRM:/i.test(subject);
  const form = editing || other.length > 0 || inSubject;
  // What is being asked of you, in two short lines.
  const [head, tail] = sending ? ["On its way", `in ${left} second${left === 1 ? "" : "s"}.`]
    : open ? [who ? `${who} needs` : "This needs", `${COUNT[open] ?? open} detail${open === 1 ? "" : "s"}.`]
    : problems.length ? ["Almost", "there."]
    : notes.length ? ["That is", "everything."] : ["Ready", "to send."];
  return (
    <div className="scrim right" onMouseDown={close}>
      <aside className="drawer draft-editor" role="dialog" aria-label="Review and send" onMouseDown={(e) => e.stopPropagation()}>
        <div className="drawer-top">
          <span className="code"><span className="k-word">{reply ? "reply" : "email"}</span>{name && <> <span className="k-str">"{who || name}"</span></>}</span>
          <button className="icon-btn" onClick={close} aria-label="Close"><Icon name="x" /></button>
        </div>

        <h1 aria-live={sending ? "off" : "polite"}>{head} <span>{tail}<Cursor /></span></h1>

        {draft.tainted && <p className="warn-note" role="note">Opus read other mail or the web while writing this. Check who it is going to and every line before you send.</p>}

        {!sending && !form && notes.map((m) => <Ask key={m.token} m={m} value={answers[m.token] ?? ""} set={(v) => setAnswers((x) => ({ ...x, [m.token]: v }))} />)}

        {form ? (
          <>
            <label className="field">To
              <input type="email" inputMode="email" autoCapitalize="off" autoCorrect="off" spellCheck={false} value={to} onChange={(e) => setTo(e.target.value)} disabled={sending} placeholder="name@example.com" />
            </label>
            <label className="field">Subject
              <input type="text" value={subject} onChange={(e) => setSubject(e.target.value)} disabled={sending} />
            </label>
            <label className="field grow">Message
              <textarea value={body} onChange={(e) => setBody(e.target.value)} disabled={sending} rows={12} />
            </label>
            {editing && !other.length && !inSubject && <button className="textbtn" onClick={() => setEditing(false)}>Done editing</button>}
          </>
        ) : (
          <section className="letter" aria-label="The message">
            <p className="letter-to"><span className="k-word">to</span> <span className="k-str">{to}</span><br /><span className="k-word">subject</span> <span className="k-str">{subject}</span></p>
            <Lines text={text} notes={notes} answers={answers} />
            {!sending && <button className="textbtn" onClick={() => { setBody(body); setEditing(true); }}>Edit the message</button>}
          </section>
        )}

        {!sending && other.length + (form && open > 0 ? 1 : 0) + (inSubject ? 1 : 0) > 0 && <ul className="problems" role="status">{problems.map((p) => <li key={p}>{p}</li>)}</ul>}
        {err && <p className="lock-err" role="alert">{err}</p>}

        <div className="draft-actions">
          {sending ? <button className="btn primary big" onClick={unsend} disabled={busy === "unsend"}>Undo</button> : (
            <>
              <button className="btn primary big" onClick={send} disabled={busy !== "" || problems.length > 0 || extra}>{busy === "send" ? "Sending…" : "Send"}</button>
              <button className="btn big" onClick={later} disabled={busy !== ""}>Later</button>
            </>
          )}
        </div>
        {!sending && (
          <div className="to-gmail">
            {ready ? <a className="btn" href={ready} onClick={leave} {...(app ? {} : { target: "_blank", rel: "noreferrer" })}>Open in Gmail <Icon name="external" size={16} /></a>
              : <button className="btn" onClick={() => void toGmail()} disabled={busy !== ""}>{busy === "gmail" ? "Saving to Gmail…" : <>Open in Gmail <Icon name="external" size={16} /></>}</button>}
            {extra ? <p className="drawer-note">You added something in Gmail that Opus cannot send, such as an attachment or a Cc. Send this one from there.</p>
              : opened && app && reply && draft.gmail?.thread ? <p className="drawer-note">Your draft is at the end of the conversation. Gmail opened somewhere else? <a className="link" href={composeLink({ to, subject, body })} onClick={leave}>Open it as a new email</a></p>
              : opened && app ? <p className="drawer-note">Gmail opens a filled-in copy. Once you send it, Opus takes this off your list. The spare stays in your Gmail drafts.</p> : null}
          </div>
        )}
        <p className="drawer-note">Nothing is sent until you press Send. After that you have 10 seconds to undo.</p>
        {!sending && (
          <div className="draft-more">
            <button className="textbtn" onClick={() => setMenu((v) => !v)} aria-expanded={menu}>No reply needed</button>
            <span className="soft">Written {ago(draft.createdAt, now)}</span>
          </div>
        )}
        {menu && !sending && (
          <div className="dismiss-menu">
            <button className="btn" onClick={() => dismiss(false)} disabled={busy !== ""}>Dismiss this draft</button>
            {reply && <button className="btn" onClick={() => dismiss(true)} disabled={busy !== ""}>Dismiss it, and never draft one for {name || "this sender"}</button>}
          </div>
        )}
      </aside>
    </div>
  );
}

/** One thing Opus did not know. Yes and No write the sentence for you, and you can always write your own. */
function Ask({ m, value, set }: { m: Missing; value: string; set: (v: string) => void }) {
  const day = dateAsked(m);
  const yes = `Yes, I am free on ${day}.`, no = `I am already booked on ${day}, but I would love to find another day.`;
  const [own, setOwn] = useState("");
  const pick = (v: string) => { setOwn(""); set(value === v ? "" : v); };
  return (
    <div className="askfor">
      <h2 id={`q-${m.key}-${m.token.length}`}>{question(m)}</h2>
      {day && (
        <div className="askfor-pick" role="group" aria-labelledby={`q-${m.key}-${m.token.length}`}>
          <button className="btn" aria-pressed={value === yes} onClick={() => pick(yes)}>Yes</button>
          <button className="btn" aria-pressed={value === no} onClick={() => pick(no)}>No</button>
        </div>
      )}
      <input className="inp" type="text" value={own} aria-label={question(m)} placeholder={day ? "or in your own words" : m.key === "price" ? "$ or a sentence" : "your answer"}
        onChange={(e) => { setOwn(e.target.value); set(phrase(m, e.target.value)); }} />
    </div>
  );
}

/** The message with line numbers: a line that still needs something is marked "?", and one you have filled in is marked "+". */
function Lines({ text, notes, answers }: { text: string; notes: Missing[]; answers: Record<string, string> }) {
  return (
    <ol className="lines">
      {text.trimEnd().split("\n").map((line, k) => {
        const here = notes.filter((m) => line.includes(m.token)), miss = here.filter((m) => !answers[m.token]?.trim());
        const kind = miss.length ? "miss" : here.length ? "add" : "";
        const shown = miss.reduce((t, m) => t.replaceAll(m.token, `${m.key} = ?`), fill(line, answers));
        return <li key={k} className={kind || undefined}><i aria-hidden="true">{kind === "miss" ? "?" : kind === "add" ? "+" : k + 1}</i><span>{shown || "\u00a0"}</span></li>;
      })}
    </ol>
  );
}

import { useEffect, useRef, useState, type CSSProperties } from "react";
import type { State } from "../types";
import { ask, downloadFile, req, unlockAttachment, uploadFile, type AskChange, type AskReply, type PasswordRequest } from "../api";
import { cents, dayName, ymd } from "../format";
import { code } from "../components/Code";
import { Icon } from "../components/Icons";
import { InvoiceCard } from "../components/Invoice";
import { RichText } from "../components/RichText";

interface Turn { role: "user" | "assistant"; content: string; changes?: AskChange[]; drafts?: AskReply["drafts"]; steps?: string[]; cost?: number; locks?: PasswordRequest[]; docs?: NonNullable<AskReply["documents"]>; files?: { id: number; name: string }[] }
interface Attached { id: number; name: string }
const NOTE = /\n\(Attached files?:[^)]*\)$/;
const kb = (n: number) => (n >= 1_048_576 ? `${(n / 1_048_576).toFixed(1)} MB` : `${Math.max(1, Math.round(n / 1024))} KB`);

/** Things worth asking right now, taken from what is actually on your plate. Never more than five. */
function ideasFor(s: State): string[] {
  const out: string[] = [];
  const first = (n: string) => n.trim().split(/\s+/)[0] ?? "";
  const quiet = s.attention.items.find((i) => i.lane === "waiting" && i.area === "clients");
  const today = ymd(s.now), at = new Date(s.now).toTimeString().slice(0, 5);
  const next = s.timeline.find((m) => m.kind === "event" && m.time && (m.date > today || m.time > at));
  if (s.attention.items.length > 1) out.push("What should I deal with first today?");
  if (next) out.push(`What should I know before ${next.title}${next.date === today ? " today" : ` on ${dayName(next.date, s.now).replace("Tomorrow", "tomorrow").replace(/^on tomorrow/, "tomorrow")}`}?`.replace("on tomorrow", "tomorrow"));
  if (quiet) out.push(`Write a friendly follow-up to ${first(quiet.title)}`);
  if (s.mode === "live" && s.work.rate !== null) out.push("Change my pay for today to double time");
  if (s.outlook?.available) out.push(`Can I afford ${s.outlook.safeToday > 20_000 ? "$250" : "$75"} this week?`);
  const booked = s.clients.find((c) => c.stage === "booked" && c.phase !== "done");
  const owed = s.clients.find((c) => c.stage === "sent" && c.contract && !s.invoices.some((v) => v.clientId === c.id));
  if (owed && s.mode === "live") out.push(`Invoice ${first(owed.name)} for the retainer`);
  if (booked && out.length < 4) out.push(`Make a shoot checklist for ${first(booked.name)} as a Word document`);
  for (const x of ["Which subscriptions renew this week?", "Tell me when a purchase over $200 posts", "Find my latest receipt from Apple"]) if (out.length < 5) out.push(x);
  return out.slice(0, 5);
}

/** The invoices an answer made, changed or named, once each, if they are still there. One you tapped "Do it" for counts too. */
const invoicesIn = (t: Turn, s: State) => {
  if (t.role !== "assistant") return [];
  const made = (t.changes ?? []).filter((c) => /^invoice_(add|edit|paid)$/.test(c.kind)).map((c) => {
    const now = s.approvals.find((a) => a.id === c.id);
    return now ? (now.status === "approved" ? now.result : "") : c.state === "done" ? c.result : "";
  }).join("\n");
  const has = (text: string) => { const said: string[] = text.match(/[\p{L}\d][\p{L}\d-]*/gu) ?? []; return s.invoices.filter((v) => said.includes(v.number)); };
  const changed = has(made), named = has(t.content);
  // An answer that lists many is a list, not a request for each page.
  return changed.length ? changed : named.length <= 2 ? named : [];
};

/**
 * An answer that opens with a plain yes or no: that word, the sentence after it, and the rest. Nothing is reworded; an
 * answer that starts any other way is shown as it came.
 */
export function verdict(text: string): { word: string; why: string; rest: string } | null {
  const m = /^\s*(?:\*\*)?(Yes|No|Not yet)(?:[.!](?:\*\*)?(?:\s+|$)|\*\*[.!]?\s+)/.exec(text);
  if (!m) return null;
  const after = text.slice(m[0].length), end = after.search(/\n|(?<=[.!?])\s/), why = (end < 0 ? after : after.slice(0, end)).trim();
  // Only a short, plain sentence is set large. A list, a table or a long one stays in the text.
  const fits = why.length > 0 && why.length <= 160 && !/^[-*•|#\d]|\*\*|`/.test(why);
  return { word: `${m[1]}.`, why: fits ? why : "", rest: (fits ? (end < 0 ? "" : after.slice(end)) : after).trim() };
}

/** In the demo there is no agent to ask, but a purchase can still be tested on the sample figures. */
async function demoAnswer(q: string, s: State): Promise<Turn> {
  const amount = Number(/\$\s?(\d[\d,]*(?:\.\d{1,2})?)/.exec(q)?.[1]?.replace(/,/g, ""));
  const o = s.outlook, from = o?.available ? o.accounts.find((x) => x.kind === "chequing") : undefined;
  if (!o?.available || !from || !(amount > 0) || !/afford|buy|spend/i.test(q)) return DEMO_REPLY;
  const r = (await import("../demoOutlook")).demoSimulate(o, { amount, date: o.today, accountId: from.id });
  const day = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" });
  return {
    role: "assistant",
    content: r.staysAboveMin ? `Yes. You would still have ${cents(r.after.safe, true)} to spend, and chequing stays above your minimum.\n\nThis is worked out from the sample figures.`
      : `Not yet. Chequing would drop to ${cents(r.after.low, true)} on ${day(r.after.lowDate)}, under your ${cents(o.minBalance, true)} minimum.\n\n${r.betterDate ? `${day(r.betterDate)} is the first day it fits. ` : ""}This is worked out from the sample figures.`,
    steps: [`lowest ${day(r.before.lowDate)}: ${cents(r.before.low, true)}`, `minus the purchase: -${cents(r.amount, true)}`, `minus your minimum: -${cents(o.minBalance, true)}`, `left to spend: ${cents(r.before.low - r.amount - o.minBalance, true)}`],
  };
}

const DEMO_REPLY: Turn = {
  role: "assistant",
  content: `This is the demo, so there is no inbox or calendar behind it. In the real app this box searches your mail, looks things up, writes drafts and documents, checks your money, and changes things in Opus when you tell it to. Try "Can I afford $250 this week?", which works here on the sample figures.`,
};

function Answer({ text, last }: { text: string; last: boolean }) {
  const v = verdict(text);
  if (!v) return <div className="bubble"><RichText text={text} /></div>;
  return (
    <div className={last ? "bubble verdict" : "bubble verdict old"}>
      <h2 style={{ "--n": v.word.length } as CSSProperties}>{v.word}</h2>
      {v.why && <p>{v.why}</p>}
      {v.rest && <RichText text={v.rest} />}
    </div>
  );
}

export function Ask({ s, onState, seed, clearSeed, openDraft, openInvoice }: { s: State; onState: (st: State) => void; seed: string; clearSeed: () => void; openDraft: (id: number) => void; openInvoice: (id: number) => void }) {
  const [turns, setTurns] = useState<Turn[]>([]);
  const [text, setText] = useState("");
  const dictate = useDictation((t) => setText((x) => (x ? `${x} ${t}` : t)));
  const [busy, setBusy] = useState(false);
  const [attached, setAttached] = useState<Attached[]>([]);
  const [uploading, setUploading] = useState(false);
  const [uploadErr, setUploadErr] = useState("");
  const picker = useRef<HTMLInputElement>(null);
  const box = useRef<HTMLTextAreaElement>(null);
  const end = useRef<HTMLDivElement>(null);
  // Follow the conversation, but only when it grows, and never on first open (that used to jump the page to the bottom).
  // When the answer comes, only scroll if its question is still on screen, so reading earlier answers is not interrupted.
  const seen = useRef(0);
  useEffect(() => {
    const grew = turns.length > seen.current;
    seen.current = turns.length;
    if (!grew && !busy) return;
    if (turns.length === 0) return;
    if (busy || turns[turns.length - 1]?.role === "user") { end.current?.scrollIntoView({ block: "end", behavior: "auto" }); return; }
    // An answer can be taller than the screen, so it is read from its question down, not from its last line.
    const asked = [...document.querySelectorAll(".msg.user")].pop();
    const y = asked?.getBoundingClientRect().top ?? -1;
    if (asked && y >= 0 && y < window.innerHeight) asked.scrollIntoView({ block: "start", behavior: "auto" });
  }, [turns, busy]);
  useEffect(() => { if (seed) { clearSeed(); if (seed.endsWith(" ")) { setText(seed); box.current?.focus(); } else void send(seed); } // eslint-disable-line
  }, [seed]);

  const attach = async (list: FileList | null) => {
    if (!list?.length) return;
    if (s.mode === "demo") { setUploadErr("Attaching files needs the live agent (npm run serve)."); return; }
    setUploadErr("");
    setUploading(true);
    for (const f of Array.from(list).slice(0, 5)) {
      try {
        const r = await uploadFile(f);
        setAttached((a) => [...a, { id: r.id, name: r.name }]);
        onState(r.state);
      } catch (e) { setUploadErr(`${f.name}: ${e instanceof Error ? e.message : "could not attach"}`); }
    }
    setUploading(false);
    if (picker.current) picker.current.value = "";
  };

  const send = async (msg: string) => {
    let m = msg.trim();
    if ((!m && attached.length === 0) || busy || uploading) return;
    const files = attached;
    if (!m) m = "Please read the attached file and tell me what it says.";
    if (files.length) m += `\n(Attached file${files.length > 1 ? "s" : ""}: ${files.map((f) => `${f.name} [file id ${f.id}]`).join(", ")})`;
    const history = turns.map((t) => ({ role: t.role, content: t.content }));
    setTurns((t) => [...t, { role: "user", content: m, files }]);
    setAttached([]);
    setText("");
    setBusy(true);
    try {
      if (s.mode === "demo") {
        await new Promise((r) => setTimeout(r, 500));
        const said = await demoAnswer(m, s);
        setTurns((t) => [...t, said]);
      } else {
        const r = await ask(m, history);
        setTurns((t) => [...t, { role: "assistant", content: r.reply, changes: r.changes, drafts: r.drafts, steps: r.steps, cost: r.costUsd, locks: r.passwordRequests, docs: r.documents }]);
        if (r.state) onState(r.state);
      }
    } catch (e) {
      setTurns((t) => [...t, { role: "assistant", content: `That failed: ${e instanceof Error ? e.message : "unknown error"}. Try again.` }]);
    } finally { setBusy(false); }
  };

  return (
    <div className="view ask">
      {turns.length === 0 && (
        <header className="ask-head">
          <h1>What do you need?</h1>
          <p className="lede">Ask anything, or tell Opus to change something: your hours, budget, clients, invoices, calendar or its own settings. It does it, and you can undo it. Nothing is sent until you press Send.</p>
        </header>
      )}

      <div className="thread" aria-live="polite">
        {turns.length === 0 && (
          <div className="ideas">
            {ideasFor(s).map((i) => <button key={i} className="idea" onClick={() => send(i)}>{i}<Icon name="arrow" size={16} /></button>)}
          </div>
        )}
        {turns.map((t, i) => (
          <div key={i} className={`msg ${t.role}`}>
            {t.role === "assistant" ? <Answer text={t.content} last={i === turns.length - 1} /> : <div className="bubble">{t.content.replace(NOTE, "")}</div>}
            {t.steps && t.steps.length > 0 && (
              <div className="worked"><p className="remark">how I worked it out</p><ul>{t.steps.map((x, k) => { const [, what, sum] = /^(.*?):? (-?\$[\d,.]+)$/.exec(x) ?? [null, x, ""]; return <li key={k}><span>{code(what ?? x)}</span>{sum && <b className={sum.startsWith("-") ? "neg" : undefined}>{sum}</b>}</li>; })}</ul></div>
            )}
            {t.files && t.files.length > 0 && <div className="fchips">{t.files.map((f) => <span className="fchip" key={f.id}><Icon name="file" size={13} />{f.name}</span>)}</div>}
            {t.docs?.map((d) => (
              <div className="made doc" key={d.id}>
                <Icon name="file" size={18} />
                <div><strong>{d.name}</strong><small>{d.kind.toUpperCase()} · {kb(d.size)} · saved in Files</small></div>
                <button className="btn small" onClick={() => downloadFile(d.id, d.name).catch(() => undefined)}>Download</button>
              </div>
            ))}
            {invoicesIn(t, s).map((v) => <InvoiceCard key={v.id} v={v} s={s} open={openInvoice} />)}
            {t.changes && t.changes.length > 0 && <ChangeCards changes={t.changes} s={s} onState={onState} />}
            {t.drafts?.map((d, j) => (
              <div className="made change" key={j}>
                <Icon name="draft" size={18} />
                <div><strong>{d.kind === "compose" ? `Email ready${d.to ? ` for ${d.to}` : ""}` : "Reply ready"}{d.subject ? `: ${d.subject}` : ""}</strong><small>Not sent. Read it, change anything, then press Send.</small></div>
                <div className="change-btns">
                  {s.drafts.some((x) => x.id === d.id)
                    ? <button className="btn small primary" onClick={() => openDraft(d.id)}>Review and send</button>
                    : <small className="soft">Already handled.</small>}
                </div>
              </div>
            ))}
            {t.locks?.map((l) => (
              <UnlockCard key={`${l.threadId}:${l.number}`} req={l} disabled={busy}
                onUnlocked={() => send(`I've unlocked "${l.filename}". Please read it now and answer my earlier question.`)} />
            ))}
            {t.cost != null && t.cost > 0 && <div className="cost">${t.cost.toFixed(3)}</div>}
          </div>
        ))}
        {busy && <div className="msg assistant"><div className="bubble working"><span /><span /><span /></div></div>}
        <div ref={end} />
      </div>

      {(attached.length > 0 || uploading || uploadErr) && (
        <div className="fchips tray">
          {attached.map((f) => <span className="fchip" key={f.id}><Icon name="file" size={13} />{f.name}<button type="button" aria-label={`Remove ${f.name}`} onClick={() => setAttached((a) => a.filter((x) => x.id !== f.id))}><Icon name="x" size={12} /></button></span>)}
          {uploading && <span className="fchip soft">Attaching…</span>}
          {uploadErr && <span className="lock-err" role="alert">{uploadErr}</span>}
        </div>
      )}
      {turns.length === 0 && <NotesBox s={s} onState={onState} />}
      <form className="composer" onSubmit={(e) => { e.preventDefault(); send(text); }}>
        <input ref={picker} type="file" hidden multiple accept=".pdf,.docx,.xlsx,.csv,.tsv,.txt,.md,.json,.png,.jpg,.jpeg,.gif,.webp" onChange={(e) => attach(e.target.files)} />
        <button type="button" className="btn icon" aria-label="Attach a file" title="Attach a file (PDF, Word, Excel, CSV, text, image)" disabled={busy || uploading} onClick={() => picker.current?.click()}><Icon name="plus" size={18} /></button>
        {dictate.supported && <button type="button" className={`btn icon${dictate.on ? " listening" : ""}`} aria-label={dictate.on ? "Stop listening" : "Dictate"} aria-pressed={dictate.on} title="Speak instead of typing" disabled={busy} onClick={dictate.toggle}><Icon name="mic" size={18} /></button>}
        <textarea
          ref={box} value={text} rows={1} placeholder="> ask anything" aria-label="Message Opus"
          onChange={(e) => setText(e.target.value)}
          onKeyDown={(e) => { if (e.key === "Enter" && !e.shiftKey) { e.preventDefault(); send(text); } }}
        />
        <button className="btn primary send" aria-label="Send" disabled={busy || uploading || (!text.trim() && attached.length === 0)}><Icon name="send" size={18} /><span className="sr-only">Send</span></button>
      </form>


      {s.files.length > 0 && (
        <details className="filebox">
          <summary>Your files ({s.files.length})</summary>
          <div className="rows tight">
            {s.files.map((f) => (
              <div className="brow" key={f.id}>
                <span className="bname">{f.name}<small className="soft"> {f.source === "opus" ? "made by Opus" : "you attached"} · {kb(f.size)}</small></span>
                <button className="btn small" onClick={() => downloadFile(f.id, f.name).catch(() => undefined)}>Download</button>
                <button className="icon-btn" aria-label={`Delete ${f.name}`} onClick={async () => { if (window.confirm(`Delete "${f.name}" from Opus? This can't be undone.`)) { try { onState(await req("POST", `files/${f.id}/delete`)); } catch { /* ignore */ } } }}><Icon name="x" size={14} /></button>
              </div>
            ))}
          </div>
        </details>
      )}
    </div>
  );
}

/** A private box for a PDF password. It goes to the agent, never into the chat or to the model. */
function UnlockCard({ req, onUnlocked, disabled }: { req: PasswordRequest; onUnlocked: () => void; disabled: boolean }) {
  const [pw, setPw] = useState("");
  const [state, setState] = useState<"idle" | "working" | "done">("idle");
  const [err, setErr] = useState("");
  const [reuse, setReuse] = useState(false);

  const submit = async () => {
    const value = pw;
    if (!value || state !== "idle") return;
    setPw("");
    setErr("");
    setState("working");
    try {
      await unlockAttachment(req.threadId, req.number, value, reuse);
      setState("done");
      onUnlocked();
    } catch (e) {
      setState("idle");
      setErr(e instanceof Error ? e.message : "That didn't work.");
    }
  };

  if (state === "done") return <div className="made"><Icon name="approve" size={18} /><div><strong>Unlocked</strong><small>{req.filename}. Opus is reading it now.</small></div></div>;
  return (
    <form className="lockcard" onSubmit={(e) => { e.preventDefault(); void submit(); }} autoComplete="off">
      <div className="lock-top"><Icon name="lock" size={18} /><div><strong>{req.filename} is password protected</strong><small>{req.subject ? `From the email "${req.subject}". ` : ""}Opus can't see what you type here. It is used once to open the file and is not saved.</small></div></div>
      <div className="lock-row">
        <input type="password" name="attachment-code" autoComplete="off" autoCorrect="off" autoCapitalize="off" spellCheck={false} value={pw} onChange={(e) => setPw(e.target.value)} placeholder="Password" aria-label={`Password for ${req.filename}`} className="inp" />
        <button className="btn primary" disabled={!pw || state === "working" || disabled}>{state === "working" ? "Opening…" : "Unlock and let Opus read it"}</button>
      </div>
      <label className="check small"><input type="checkbox" checked={reuse} onChange={(e) => setReuse(e.target.checked)} /> Use this for the other locked files too (kept in memory for 15 minutes, then forgotten)</label>
      {err && <p className="lock-err" role="alert">{err}</p>}
    </form>
  );
}

/** What Opus has learned about you. Every note is visible, editable and deletable. */
const KIND_LABEL = { rule: "Rule", preference: "Preference", fact: "Fact" } as const;
function NotesBox({ s, onState }: { s: State; onState: (st: State) => void }) {
  const [text, setText] = useState("");
  const [kind, setKind] = useState<"fact" | "preference" | "rule">("fact");
  const [editing, setEditing] = useState<number | null>(null);
  const [draft, setDraft] = useState({ text: "", kind: "fact" as "fact" | "preference" | "rule", until: "" });
  const [err, setErr] = useState("");
  const live = s.mode === "live";
  const add = async () => {
    const t = text.trim();
    if (!t) return;
    setErr("");
    try { onState(await req("POST", "notes", { text: t, kind })); setText(""); } catch (e) { setErr(e instanceof Error ? e.message : "Could not save."); }
  };
  const save = async (id: number) => {
    setErr("");
    try { onState(await req("PUT", `notes/${id}`, { ...draft, until: draft.until || null })); setEditing(null); } catch (e) { setErr(e instanceof Error ? e.message : "Could not save."); }
  };
  const order = { rule: 0, preference: 1, fact: 2 } as const;
  const sorted = [...s.notes].sort((a, b) => order[a.kind] - order[b.kind] || b.id - a.id);
  return (
    <details className="filebox">
      <summary>What Opus knows about you ({s.notes.length})</summary>
      <p className="hint">Opus uses the ones that fit what you ask. A <b>rule</b> is something that must always or never happen ("never auto-pay rent"), a <b>preference</b> is how you like things done, a <b>fact</b> is something about your life or work. Tell Opus in chat, or add and edit them here. Passwords and account numbers are never saved.</p>
      <div className="notes-use">
        <span>Use when answering:</span>
        {(["rule", "preference", "fact"] as const).map((k) => (
          <label className="check small" key={k}><input type="checkbox" checked={!s.notesPaused.includes(k)} disabled={!live} onChange={async (e) => { try { onState(await req("PUT", "notes/paused", { kinds: e.target.checked ? s.notesPaused.filter((x) => x !== k) : [...s.notesPaused, k] })); } catch { setErr("Could not save."); } }} /> {KIND_LABEL[k]}s</label>
        ))}
      </div>
      <div className="rows tight">
        {sorted.map((n) => (
          editing === n.id ? (
            <form className="brow noteedit" key={n.id} onSubmit={(e) => { e.preventDefault(); void save(n.id); }}>
              <input className="inp" value={draft.text} maxLength={200} aria-label="Note" onChange={(e) => setDraft({ ...draft, text: e.target.value })} />
              <select className="inp" value={draft.kind} aria-label="Kind" onChange={(e) => setDraft({ ...draft, kind: e.target.value as typeof draft.kind })}><option value="rule">Rule</option><option value="preference">Preference</option><option value="fact">Fact</option></select>
              <label className="field inline-field"><span>Until (optional)</span><input className="inp" type="date" value={draft.until} onChange={(e) => setDraft({ ...draft, until: e.target.value })} /></label>
              <button className="btn small primary" disabled={!draft.text.trim()}>Save</button>
              <button type="button" className="btn small" onClick={() => setEditing(null)}>Cancel</button>
            </form>
          ) : (
            <div className={n.over || s.notesPaused.includes(n.kind) ? "brow noteoff" : "brow"} key={n.id}>
              <span className="bname"><span className={`pill nk-${n.kind}`}>{KIND_LABEL[n.kind]}</span> {n.text}<small className="soft"> {n.source === "chat" ? "saved from chat" : "you added"}{n.until ? (n.over ? ` · ended ${n.until}, not used` : ` · until ${n.until}`) : ""}</small></span>
              {live && <button className="textbtn" onClick={() => { setEditing(n.id); setDraft({ text: n.text, kind: n.kind, until: n.until ?? "" }); }}>Edit</button>}
              {live && <button className="icon-btn" aria-label="Delete note" onClick={async () => { try { onState(await req("POST", `notes/${n.id}/remove`)); } catch { /* ignore */ } }}><Icon name="x" size={14} /></button>}
            </div>
          )
        ))}
        {s.notes.length === 0 && <p className="empty">Nothing yet.</p>}
      </div>
      {live && (
        <form className="addrow" onSubmit={(e) => { e.preventDefault(); void add(); }}>
          <input className="inp" value={text} maxLength={200} onChange={(e) => setText(e.target.value)} placeholder="Add a note for Opus" aria-label="Add a note for Opus" />
          <select className="inp" value={kind} aria-label="Kind of note" onChange={(e) => setKind(e.target.value as typeof kind)}><option value="fact">Fact</option><option value="preference">Preference</option><option value="rule">Rule</option></select>
          <button className="btn small primary" disabled={!text.trim()}><Icon name="plus" size={14} /> Add</button>
        </form>
      )}
      {err && <p className="lock-err" role="alert">{err}</p>}
    </details>
  );
}

// ---- Dictation -------------------------------------------------------------------------------------------------------------
// Uses the browser's own speech recognition when it has one (Safari on iPhone does). The words are typed into the box for you to
// check before sending, and nothing is recorded or kept by Opus.
interface Recog { lang: string; interimResults: boolean; continuous: boolean; onresult: ((e: { results: ArrayLike<ArrayLike<{ transcript: string }>> }) => void) | null; onend: (() => void) | null; onerror: (() => void) | null; start(): void; stop(): void }
type RecogCtor = new () => Recog;
const recogCtor = (): RecogCtor | null => {
  if (typeof window === "undefined") return null;
  const w = window as unknown as { SpeechRecognition?: RecogCtor; webkitSpeechRecognition?: RecogCtor };
  return w.SpeechRecognition ?? w.webkitSpeechRecognition ?? null;
};
function useDictation(onText: (t: string) => void) {
  const [on, setOn] = useState(false);
  const ref = useRef<Recog | null>(null);
  const supported = recogCtor() !== null;
  const toggle = () => {
    if (on) { ref.current?.stop(); return; }
    const C = recogCtor(); if (!C) return;
    const r = new C();
    r.lang = navigator.language || "en-CA"; r.interimResults = false; r.continuous = false;
    r.onresult = (e) => { const t = Array.from(e.results).map((x) => x[0]?.transcript ?? "").join(" ").trim(); if (t) onText(t); };
    r.onend = () => setOn(false); r.onerror = () => setOn(false);
    ref.current = r; setOn(true);
    try { r.start(); } catch { setOn(false); }
  };
  useEffect(() => () => { try { ref.current?.stop(); } catch { /* already stopped */ } }, []);
  return { on, supported, toggle };
}

// ---- Changes made or proposed in an answer ---------------------------------------------------------------------------------
// Each card says what happened in plain words, with the button that makes sense: Undo for something already done, Do it or
// Not now for something waiting. Undo is refused by the agent if what it touched has changed since.
function ChangeCards({ changes, s, onState }: { changes: AskChange[]; s: State; onState: (st: State) => void }) {
  const [over, setOver] = useState<Record<string, { state: AskChange["state"]; result: string | null; undoable?: boolean }>>({});
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const go = async (c: AskChange, action: "revert" | "approve" | "dismiss") => {
    setBusy(c.id); setErr("");
    try {
      const st = await req("POST", `approvals/${c.id}/${action}`);
      onState(st);
      const now = st.approvals.find((a) => a.id === c.id);
      if (action === "revert") setOver((o) => ({ ...o, [c.id]: { state: "undone", result: now?.result ?? "Undone.", undoable: false } }));
      else if (action === "dismiss") setOver((o) => ({ ...o, [c.id]: { state: "dismissed", result: "Not now." } }));
      else setOver((o) => ({ ...o, [c.id]: { state: "done", result: now?.result ?? "Done.", undoable: !!now?.undoable } }));
    } catch (e) { setErr(e instanceof Error ? e.message : "That didn't work. Try again."); }
    setBusy("");
  };
  /** Taken back somewhere else, by saying "undo that" or under Approvals: the card says so too. */
  const elsewhere = (c: AskChange) => { const a = s.approvals.find((x) => x.id === c.id); return a?.status === "undone" ? { state: "undone" as const, result: a.result, undoable: false } : {}; };
  return (
    <>
      {changes.map((c) => {
        const v = { ...c, ...elsewhere(c), ...(over[c.id] ?? {}) };
        const failed = v.state === "done" && /^Not done:/.test(v.result ?? "");
        return (
          <div className={`made change ${failed ? "bad" : v.state}`} key={c.id}>
            <Icon name="approve" size={18} />
            <div>
              <strong>{failed ? "Not done" : v.state === "done" ? "Done" : v.state === "waiting" ? "Waiting for you" : v.state === "undone" ? "Undone" : "Not now"}</strong>
              <small>{v.state === "waiting" || !v.result ? v.preview : v.result}</small>
            </div>
            <div className="change-btns">
              {v.state === "done" && v.undoable && !failed && <button className="btn small" disabled={busy === c.id} onClick={() => go(c, "revert")}>Undo</button>}
              {v.state === "waiting" && <button className="btn small primary" disabled={busy === c.id} onClick={() => go(c, "approve")}>Do it</button>}
              {v.state === "waiting" && <button className="btn small" disabled={busy === c.id} onClick={() => go(c, "dismiss")}>Not now</button>}
            </div>
          </div>
        );
      })}
      {err && <p className="lock-err" role="alert">{err}</p>}
    </>
  );
}

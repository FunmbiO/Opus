import { useState } from "react";
import type { BriefKind, BriefPrefs, Rule, RuleAction, State, Trigger } from "../types";
import { ago, dayName, ymd } from "../format";
import { req } from "../api";
import { Icon } from "../components/Icons";

const AUTO: { k: keyof State["autoApply"]; label: string; hint: string }[] = [
  { k: "reminder", label: "Reminders", hint: "Set when you ask. Undo cancels it." },
  { k: "calendar_event", label: "Calendar events", hint: "Added to Google Calendar when you ask. Undo removes it." },
  { k: "budget_move", label: "Moving money between budget lines", hint: "Changes your plan, so it asks first unless you turn this on." },
  { k: "budget_set", label: "Changing a budget line", hint: "Changes your plan, so it asks first unless you turn this on." },
  { k: "budget_add", label: "Adding a budget line", hint: "Changes your plan, so it asks first unless you turn this on." },
  { k: "automation", label: "New automations", hint: "It will act on its own later, so it asks first unless you turn this on." },
];
const DAYS = ["Sunday", "Monday", "Tuesday", "Wednesday", "Thursday", "Friday", "Saturday"];

/** What Opus does without being asked: your rules, the briefs, and what may happen straight away. */
export function Automations({ s, onState }: { s: State; onState: (st: State) => void }) {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const live = s.mode === "live";
  const go = async (name: string, fn: () => Promise<void>) => {
    setBusy(name); setErr("");
    try { await fn(); } catch (e) { setErr(e instanceof Error ? e.message : "That didn't work. Try again."); }
    setBusy("");
  };
  const [edit, setEdit] = useState<number | "new" | null>(null);
  const [sure, setSure] = useState<number | null>(null);
  const p = s.briefPrefs;
  const savePrefs = (next: Partial<BriefPrefs>) => go("prefs", async () => onState(await req("PUT", "briefs/prefs", { ...p, ...next })));
  const save = (id: number | null, b: { name?: string; trigger: Trigger; action: RuleAction }) => go("rule", async () => { onState(await req(id === null ? "POST" : "PUT", id === null ? "rules" : `rules/${id}`, b)); setEdit(null); });

  const BRIEFS: { k: BriefKind; label: string }[] = [{ k: "morning", label: "Every morning" }, { k: "evening", label: "Every evening" }, { k: "weekly", label: "Money review every" }, { k: "monthly", label: "On the 1st, the month behind you" }];
  return (
    <>
      {err && <p className="lock-err" role="alert">{err}</p>}
      <section className="panel" aria-label="Your rules">
        <div className="panel-head"><h2>Your rules</h2>{edit === null && <button className="btn small" disabled={!live} onClick={() => setEdit("new")}><Icon name="plus" size={14} /> New rule</button>}</div>
        <p className="hint">You can also just say it in Ask: “tell me when a charge over $200 posts”. A rule can alert you or write a brief. It can never send, pay, change or delete anything.</p>
        {edit === "new" && <RuleForm busy={busy === "rule"} onSave={(b) => save(null, b)} onCancel={() => setEdit(null)} />}
        {s.rules.length === 0 && edit !== "new" && <p className="empty">No rules yet.</p>}
        <ul className="rules-list">
          {s.rules.map((r) => edit === r.id ? <li key={r.id}><RuleForm rule={r} busy={busy === "rule"} onSave={(b) => save(r.id, b)} onCancel={() => setEdit(null)} /></li> : (
            <li key={r.id} className={r.enabled ? "rule" : "rule off"}>
              <label className="nswitch"><span><b>{r.name}</b><small>{r.text}</small><small>{history(r, s.now)}</small>{r.error && <small className="neg">Last problem: {r.error}</small>}</span>
                <input type="checkbox" checked={r.enabled} disabled={!live || busy === `r${r.id}`} aria-label={`${r.name} on`} onChange={(e) => go(`r${r.id}`, async () => onState(await req("PUT", `rules/${r.id}`, { enabled: e.target.checked })))} /><i />
              </label>
              <div className="rule-btns">
                <button className="textbtn" disabled={!live} onClick={() => setEdit(r.id)}>Edit</button>
                {sure === r.id
                  ? <button className="textbtn danger" onClick={() => { setSure(null); void go(`r${r.id}`, async () => onState(await req("POST", `rules/${r.id}/remove`))); }}>Yes, delete it</button>
                  : <button className="textbtn" disabled={!live} onClick={() => setSure(r.id)}>Delete</button>}
              </div>
            </li>
          ))}
        </ul>
      </section>

      <section className="panel" aria-label="Briefs">
        <div className="panel-head"><h2>Briefs</h2></div>
        <p className="hint">Written from your own numbers by plain code, not a model, so they cost nothing and can't make things up. A brief leaves out what the last one already told you.</p>
        <div className="brief-rows">
          {BRIEFS.map(({ k, label }) => (
            <div className="brief-row" key={k}>
              <label className="nswitch"><span><b>{label}</b></span><input type="checkbox" checked={p[k].on} disabled={!live || busy === "prefs"} aria-label={label} onChange={(e) => savePrefs({ [k]: { ...p[k], on: e.target.checked } })} /><i /></label>
              <div className="brief-when">
                {k === "weekly" && <select className="inp" aria-label="Day" value={p.weekly.day} disabled={!live} onChange={(e) => savePrefs({ weekly: { ...p.weekly, day: Number(e.target.value) } })}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select>}
                <input className="inp" type="time" aria-label={`Time for: ${label}`} value={p[k].time} disabled={!live} onChange={(e) => e.target.value && savePrefs({ [k]: { ...p[k], time: e.target.value } })} />
                <button className="textbtn" disabled={!live || busy === `mk-${k}`} onClick={() => go(`mk-${k}`, async () => onState(await req("POST", "briefs/make", { kind: k })))}>Write now</button>
              </div>
            </div>
          ))}
        </div>
      </section>

      <section className="panel connections" aria-label="Do it straight away">
        <div className="panel-head"><h2>Do it straight away</h2></div>
        <p className="hint">When you ask Opus for something in your own words, these happen at once and show an Undo button. Anything else waits in Approvals. If Opus read an email, a file, the web, your shop names or your calendar while answering, everything waits for your tap, whatever you pick here. Opus can never send email, pay or delete.</p>
        {AUTO.map((a) => (
          <label className="conn-row switchrow" key={a.k}>
            <input type="checkbox" checked={s.autoApply[a.k]} disabled={!live || busy === "auto"} onChange={(e) => go("auto", async () => onState(await req("PUT", "auto-apply", { ...s.autoApply, [a.k]: e.target.checked })))} />
            <span><b>{a.label}</b><small className="soft"> {a.hint}</small></span>
          </label>
        ))}
      </section>
    </>
  );
}

function history(r: Rule, now: string) {
  const next = r.next ? `Next ${dayName(ymd(r.next), now).toLowerCase().replace(/^(mon|tue|wed|thu|fri|sat|sun)/, (d) => d[0]!.toUpperCase() + d.slice(1))} at ${new Date(r.next).toLocaleTimeString("en-CA", { hour: "numeric", minute: "2-digit" }).replace(/\.$/, "")}. ` : "";
  return `${next}${r.fired ? `Ran ${r.fired} time${r.fired === 1 ? "" : "s"}, last ${ago(r.lastFired!, now)}.` : r.enabled ? "Hasn't run yet." : "Switched off."}`;
}

const WHEN: { id: string; label: string }[] = [
  { id: "charge", label: "A purchase posts" }, { id: "balance", label: "Chequing drops below" }, { id: "payday", label: "My pay arrives" },
  { id: "mail", label: "An email arrives" }, { id: "event", label: "Before a calendar event" }, { id: "time", label: "At a set time" },
];
/** The same few triggers and actions the agent knows. It checks everything again and refuses anything else. */
function RuleForm({ rule, busy, onSave, onCancel }: { rule?: Rule; busy: boolean; onSave: (b: { name?: string; trigger: Trigger; action: RuleAction }) => void; onCancel: () => void }) {
  const t = rule?.trigger as (Trigger & Record<string, unknown>) | undefined, val = (k: string) => (t?.[k] === undefined ? "" : String(t[k]));
  const [type, setType] = useState<string>(rule?.trigger.type ?? "charge");
  const [f, setF] = useState<Record<string, string>>({ shop: val("shop"), over: val("over"), below: val("below"), from: val("from"), subject: val("subject"), title: val("title"), hoursBefore: val("hoursBefore") || "3", every: val("every") || "day", at: val("at") || "18:00", day: val("day") || "1" });
  const [act, setAct] = useState<string>(rule?.action.type === "brief" ? rule.action.kind : "notify");
  const [text, setText] = useState(rule?.action.type === "notify" ? rule.action.text : "");
  const [name, setName] = useState(rule?.name ?? "");
  const F = (k: string, label: string, props: React.InputHTMLAttributes<HTMLInputElement> = {}) => <label className="field"><span>{label}</span><input className="inp" value={f[k]} onChange={(e) => setF({ ...f, [k]: e.target.value })} {...props} /></label>;
  const build = (): Trigger => {
    switch (type) {
      case "charge": return { type: "charge", ...(f.shop!.trim() ? { shop: f.shop!.trim() } : {}), ...(f.over!.trim() ? { over: Number(f.over!.replace(/[$,\s]/g, "")) } : {}) };
      case "balance": return { type: "balance", below: Number(f.below!.replace(/[$,\s]/g, "")) };
      case "mail": return { type: "mail", ...(f.from!.trim() ? { from: f.from!.trim() } : {}), ...(f.subject!.trim() ? { subject: f.subject!.trim() } : {}) };
      case "event": return { type: "event", title: f.title!.trim(), hoursBefore: Number(f.hoursBefore) };
      case "time": return { type: "time", every: f.every as "day" | "week" | "month", at: f.at!, ...(f.every === "day" ? {} : { day: Number(f.day) }) };
      default: return { type: "payday" };
    }
  };
  return (
    <form className="ruleform" onSubmit={(e) => { e.preventDefault(); onSave({ ...(name.trim() ? { name: name.trim() } : {}), trigger: build(), action: act === "notify" ? { type: "notify", text: text.trim() } : { type: "brief", kind: act as BriefKind } }); }}>
      <label className="field"><span>When</span><select className="inp" value={type} onChange={(e) => setType(e.target.value)}>{WHEN.map((w) => <option key={w.id} value={w.id}>{w.label}</option>)}</select></label>
      {type === "charge" && <>{F("over", "Over (optional)", { inputMode: "decimal", placeholder: "$200" })}{F("shop", "At this shop (optional)", { placeholder: "Any shop" })}</>}
      {type === "balance" && F("below", "Amount", { inputMode: "decimal", placeholder: "$300", required: true })}
      {type === "mail" && <>{F("from", "From (name or address)")}{F("subject", "Subject contains")}</>}
      {type === "event" && <>{F("title", "Title contains", { required: true, placeholder: "shoot" })}{F("hoursBefore", "Hours before", { inputMode: "numeric" })}</>}
      {type === "time" && <>
        <label className="field"><span>Every</span><select className="inp" value={f.every} onChange={(e) => setF({ ...f, every: e.target.value })}><option value="day">Day</option><option value="week">Week</option><option value="month">Month</option></select></label>
        {f.every === "week" && <label className="field"><span>On</span><select className="inp" value={f.day} onChange={(e) => setF({ ...f, day: e.target.value })}>{DAYS.map((d, i) => <option key={d} value={i}>{d}</option>)}</select></label>}
        {f.every === "month" && F("day", "On day", { inputMode: "numeric" })}
        {F("at", "At", { type: "time" })}
      </>}
      <label className="field"><span>Then</span><select className="inp" value={act} onChange={(e) => setAct(e.target.value)}><option value="notify">Alert me</option><option value="morning">Write my morning brief</option><option value="evening">Write my evening brief</option><option value="weekly">Write my money review</option></select></label>
      {act === "notify" && <label className="field wide"><span>Saying</span><input className="inp" value={text} maxLength={160} required placeholder="Large purchase, was this you?" onChange={(e) => setText(e.target.value)} /></label>}
      <label className="field"><span>Name (optional)</span><input className="inp" value={name} maxLength={60} onChange={(e) => setName(e.target.value)} /></label>
      <div className="ruleform-btns"><button className="btn small primary" disabled={busy}>{busy ? "Saving…" : "Save rule"}</button><button type="button" className="btn small" onClick={onCancel}>Cancel</button></div>
    </form>
  );
}

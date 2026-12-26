import { gmailLink } from "../gmail";
import { useState } from "react";
import type { Approval, Insight, Lane, PastInsight, State } from "../types";
import { ago, clock, dayName } from "../format";
import { missingIn } from "../confirm";
import { code } from "./Code";
import { Icon } from "./Icons";

/**
 * Everything Opus thinks you should know, in one place, most important first. Each line opens to say why it is here and
 * where it came from. The list, the briefs, Ask and phone alerts all come from the same place in the agent, so they
 * never disagree about what matters.
 */
export interface AttentionActions {
  openDraft: (id: number) => void;
  openClient: (id: number) => void;
  openInvoice: (id: number) => void;
  go: (tab: string) => void;
  decide: (id: string, action: "approve" | "dismiss") => void;
  dismiss: (id: string) => void;
  restore: (id: string) => void;
  busy: string | null;
}

const ICON: Record<Insight["area"], string> = { money: "wallet", calendar: "calendar", mail: "mail", clients: "clients", work: "clock", system: "shield" };
const LANES: { id: Lane; label: string }[] = [
  { id: "act", label: "Needs you" },
  { id: "know", label: "Worth knowing" },
  { id: "waiting", label: "Waiting on others" },
];
export interface NextUp { title: string; day: string; time: string; detail: string }

/** A long lane shows this many until you ask for the rest. */
const SHOW = 4;

export function AttentionList({ s, a, next }: { s: State; a: AttentionActions; next?: NextUp | null }) {
  const [open, setOpen] = useState<string | null>(null);
  const [past, setPast] = useState(false);
  const [all, setAll] = useState<Partial<Record<Lane, boolean>>>({});
  const { items, resolved, dismissed } = s.attention;
  const lead = items.find((i) => i.lane === "act");
  const older = resolved.length + dismissed.length;
  return (
    <section className="attn" aria-label="What matters">
      {items.length === 0 && <p className="quiet"><Icon name="approve" size={18} /> Nothing needs you. Opus is watching your mail, money and calendar, and will say if that changes.</p>}
      {lead && <Lead key={lead.id} i={lead} s={s} a={a} />}
      {LANES.map((l) => {
        const list = items.filter((i) => i.lane === l.id && i !== lead), up = l.id === "act" ? next : null;
        if (!list.length && !up) return null;
        const shown = all[l.id] ? list : list.slice(0, SHOW);
        return (
          <div className={`lane lane-${l.id}`} key={l.id}>
            <h2 className={l.id === "act" ? "sr-only" : "lane-head"}>{l.id === "act" ? "Also needs you" : l.label}{l.id !== "act" && list.length > 1 && <span className="count">{list.length}</span>}</h2>
            <ul className="lane-list">
              {shown.map((i) => <Item key={i.id} i={i} s={s} a={a} open={open === i.id} toggle={() => setOpen(open === i.id ? null : i.id)} />)}
              {up && <li className="ins"><div className="ins-row"><div className="ins-main"><span className="ins-ic"><Icon name="calendar" size={20} /></span><span className="ins-txt"><b>Next, {up.title}</b><span className="code"><span className="k-word">{up.day}</span> <span className="k-str">{clock(up.time)}</span>{up.detail ? ` ${up.detail}` : ""}</span></span></div></div></li>}
            </ul>
            {list.length > shown.length && <button className="textbtn" onClick={() => setAll({ ...all, [l.id]: true })}>{list.length - shown.length} more</button>}
          </div>
        );
      })}
      {older > 0 && (
        <div className="lane-past">
          <button className="textbtn quietbtn" aria-expanded={past} onClick={() => setPast(!past)}>{past ? "Hide earlier" : `Earlier (${older})`}</button>
          {past && <Earlier title="Sorted out" list={resolved} s={s} />}
          {past && <Earlier title="You dismissed" list={dismissed} s={s} restore={a.restore} />}
        </div>
      )}
    </section>
  );
}

/** The one thing to do first. The colour and the size say so, so nothing else on the page has to compete with it. */
function Lead({ i, s, a }: { i: Insight; s: State; a: AttentionActions }) {
  const [open, setOpen] = useState(false);
  const draft = i.ref?.type === "draft" ? s.drafts.find((d) => d.id === Number(i.ref!.id)) : undefined;
  const approval = approvalOf(i, s);
  const missing = draft ? [...new Set(missingIn(`${draft.subject}\n${draft.body}`).map((m) => m.key))] : [];
  const first = draft?.sender.replace(/<.*>/, "").trim().split(/\s+/)[0];
  const reply = draft?.kind === "reply" && first && !first.includes("@");
  return (
    <section className={!reply && i.title.length > 44 ? "lead long" : "lead"} aria-label="First">
      <div className="lead-top">
        <h2>{reply ? `${first} is waiting.` : i.title}</h2>
        <button className="icon-btn" aria-expanded={open} aria-label={open ? "Hide why this is here" : "Why this is here"} onClick={() => setOpen(!open)}><Icon name={open ? "x" : "more"} size={22} /></button>
      </div>
      {draft ? <p>{reply ? "Your reply" : "Your email"} is written{missing.length ? ". Still missing:" : " and ready to send."}</p> : i.detail && <p>{i.detail}</p>}
      {missing.length > 0 && <p className="lead-miss">{missing.map((k) => <span key={k}>{k} = ?</span>)}</p>}
      {open && <div className="lead-why"><p>{i.why}</p>{draft && <p>{draft.subject}</p>}{approval?.preview && approval.preview !== i.title && <p>What will happen: {approval.preview}</p>}<p>{source(i)}</p></div>}
      <div className="lead-btns">
        {draft ? <button className="btn big" onClick={() => a.openDraft(draft.id)}>{missing.length ? `Finish the ${reply ? "reply" : "email"}` : "Read and send"}</button>
          : approval ? <><button className="btn big" disabled={a.busy === approval.id} onClick={() => a.decide(approval.id, "approve")}>Do it</button><button className="btn big plain" disabled={a.busy === approval.id} onClick={() => a.decide(approval.id, "dismiss")}>Not now</button></>
          : i.ref?.type === "invoice" ? <button className="btn big" onClick={() => a.openInvoice(Number(i.ref!.id))}>Open invoice</button>
          : i.ref?.type === "client" ? <button className="btn big" onClick={() => a.openClient(Number(i.ref!.id))}>Open client</button>
          : i.ref?.type === "link" && i.ref.id.startsWith("https://mail.google.com/") ? <a className="btn big" {...gmailLink(i.ref.id)}>Open in Gmail</a>
          : i.tab !== "today" ? <button className="btn big" onClick={() => a.go(i.tab)}>Open {PAGE[i.tab] ?? "it"}</button> : null}
        {i.dismissable && <button className="btn big plain" disabled={a.busy === i.id} onClick={() => a.dismiss(i.id)}>Dismiss</button>}
      </div>
    </section>
  );
}
const approvalOf = (i: Insight, s: State) => (i.ref?.type === "approval" ? s.approvals.find((x) => x.id === i.ref!.id && x.status === "pending") : undefined);
const source = (i: Insight) => `${i.basis === "estimated" ? "Worked out by Opus" : "Confirmed"} from ${i.sources.join(", ").toLowerCase()}`;

function Item({ i, s, a, open, toggle }: { i: Insight; s: State; a: AttentionActions; open: boolean; toggle: () => void }) {
  const approval = approvalOf(i, s);
  return (
    <li className={open ? "ins open" : "ins"}>
      <div className="ins-row">
        <button className="ins-main" aria-expanded={open} onClick={toggle}>
          <span className="ins-ic"><Icon name={ICON[i.area]} size={20} /></span>
          <span className="ins-txt"><b>{i.title}</b>{i.detail && <span className="code">{code(i.detail)}</span>}</span>
        </button>
        <Primary i={i} a={a} approval={approval} toggle={toggle} />
      </div>
      {open && (
        <div className="ins-more">
          <p><b>Why this is here.</b> {i.why}</p>
          {approval?.preview && <p><b>What will happen.</b> {approval.preview}</p>}
          <p className="ins-src">{source(i)}{i.when ? ` · ${dayName(i.when, s.now)}` : ""}</p>
          <div className="ins-btns">
            {approval && <button className="btn small primary" disabled={a.busy === approval.id} onClick={() => a.decide(approval.id, "approve")}>Do it</button>}
            {approval && <button className="btn small" disabled={a.busy === approval.id} onClick={() => a.decide(approval.id, "dismiss")}>Not now</button>}
            {!i.ref && i.tab !== "today" && <button className="btn small" onClick={() => a.go(i.tab)}>Open {PAGE[i.tab] ?? "it"}</button>}
            {i.dismissable && <button className="btn small" disabled={a.busy === i.id} onClick={() => a.dismiss(i.id)}>Dismiss</button>}
          </div>
        </div>
      )}
    </li>
  );
}
const PAGE: Record<string, string> = { budget: "Money", subs: "Subscriptions", clients: "Clients", approvals: "Approvals", activity: "Settings", ask: "Ask" };

/** The one obvious next step, on the row itself. */
function Primary({ i, a, approval, toggle }: { i: Insight; a: AttentionActions; approval?: Approval; toggle: () => void }) {
  if (i.ref?.type === "draft") return <button className="btn small" onClick={() => a.openDraft(Number(i.ref!.id))}>Review</button>;
  if (i.ref?.type === "invoice") return <button className="btn small" onClick={() => a.openInvoice(Number(i.ref!.id))}>Open</button>;
  if (i.ref?.type === "client") return <button className="btn small" onClick={() => a.openClient(Number(i.ref!.id))}>Open</button>;
  if (i.ref?.type === "link" && i.ref.id.startsWith("https://mail.google.com/")) return <a className="btn small" {...gmailLink(i.ref.id)}>Gmail</a>;
  if (approval) return <button className="btn small" onClick={toggle}>Decide</button>;
  return null;
}

function Earlier({ title, list, s, restore }: { title: string; list: PastInsight[]; s: State; restore?: (id: string) => void }) {
  if (!list.length) return null;
  return (
    <>
      <h3 className="mini">{title}</h3>
      <ul className="past">
        {list.map((p) => <li key={p.id}><span>{p.title}<small> {ago(p.at, s.now)}</small></span>{restore && <button className="textbtn" onClick={() => restore(p.id)}>Bring back</button>}</li>)}
      </ul>
    </>
  );
}

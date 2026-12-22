import { useState } from "react";
import type { Approval, Insight, Lane, PastInsight, State } from "../types";
import { ago, dayName } from "../format";
import { Icon } from "./Icons";

/**
 * Everything Opus thinks you should know, in one place, most important first. Each line opens to say why it is here and
 * where it came from. The list, the briefs, Ask and phone alerts all come from the same place in the agent, so they
 * never disagree about what matters.
 */
export interface AttentionActions {
  openDraft: (id: number) => void;
  openClient: (id: number) => void;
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
/** A long lane shows this many until you ask for the rest. */
const SHOW = 4;

export function AttentionList({ s, a }: { s: State; a: AttentionActions }) {
  const [open, setOpen] = useState<string | null>(null);
  const [past, setPast] = useState(false);
  const [all, setAll] = useState<Partial<Record<Lane, boolean>>>({});
  const { items, resolved, dismissed } = s.attention;
  const older = resolved.length + dismissed.length;
  return (
    <section className="attn" aria-label="What matters">
      {items.length === 0 && <p className="quiet"><Icon name="approve" size={18} /> Nothing needs you. Opus is watching your mail, money and calendar, and will say if that changes.</p>}
      {LANES.map((l) => {
        const list = items.filter((i) => i.lane === l.id);
        if (!list.length) return null;
        const shown = all[l.id] ? list : list.slice(0, SHOW);
        return (
          <div className={`lane lane-${l.id}`} key={l.id}>
            <h2 className="lane-head">{l.label}{list.length > 1 && <span className="count">{list.length}</span>}</h2>
            <ul className="lane-list">
              {shown.map((i) => <Item key={i.id} i={i} s={s} a={a} open={open === i.id} toggle={() => setOpen(open === i.id ? null : i.id)} />)}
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

function Item({ i, s, a, open, toggle }: { i: Insight; s: State; a: AttentionActions; open: boolean; toggle: () => void }) {
  const approval = i.ref?.type === "approval" ? s.approvals.find((x) => x.id === i.ref!.id && x.status === "pending") : undefined;
  return (
    <li className={open ? "ins open" : "ins"}>
      <div className="ins-row">
        <button className="ins-main" aria-expanded={open} onClick={toggle}>
          <span className="ins-ic"><Icon name={ICON[i.area]} size={18} /></span>
          <span className="ins-txt"><b>{i.title}</b><span>{i.detail}</span></span>
        </button>
        <Primary i={i} a={a} approval={approval} toggle={toggle} />
      </div>
      {open && (
        <div className="ins-more">
          <p><b>Why this is here.</b> {i.why}</p>
          {approval?.preview && <p><b>What will happen.</b> {approval.preview}</p>}
          <p className="ins-src">{i.basis === "estimated" ? "Worked out by Opus" : "Confirmed"} from {i.sources.join(", ").toLowerCase()}{i.when ? ` · ${dayName(i.when, s.now)}` : ""}</p>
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
  if (i.ref?.type === "client") return <button className="btn small" onClick={() => a.openClient(Number(i.ref!.id))}>Open</button>;
  if (i.ref?.type === "link" && i.ref.id.startsWith("https://mail.google.com/")) return <a className="btn small" href={i.ref.id} target="_blank" rel="noreferrer">Gmail</a>;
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

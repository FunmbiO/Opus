import type { State } from "../types";
import { ago, cents, dayName, greeting, money, ymd } from "../format";
import { Cursor } from "../components/Code";
import { AttentionList, type AttentionActions } from "../components/AttentionList";
import { Agenda } from "../components/Agenda";
import { ProjectionChart } from "../components/OutlookChart";

interface Props {
  s: State;
  a: AttentionActions;
  testPurchase: () => void;
  runTriage: () => void;
  sorting: boolean;
  cancelReminder: (id: number) => void;
}

const WORDS = ["Nothing", "One thing", "Two things", "Three things", "Four things", "Five things", "Six things", "Seven things", "Eight things", "Nine things"];

/** What needs you, what is coming, and where your money stands. On a quiet day the page is short, on purpose. */
export function Today({ s, a, testPurchase, runTriage, sorting, cancelReminder }: Props) {
  const act = s.attention.items.filter((i) => i.lane === "act").length;
  const today = ymd(s.now), at = new Date(s.now).toTimeString().slice(0, 5);
  const next = s.timeline.find((m) => m.time && m.kind !== "reminder" && (m.date > today || (m.date === today && m.time > at)));
  const brief = s.briefs[0], sorted = Object.values(s.today).reduce((n, x) => n + x, 0);
  return (
    <div className="view today">
      <header className="t-head">
        <p className="eyebrow">{new Date(s.now).toLocaleDateString("en-CA", { weekday: "long", month: "long", day: "numeric" })}</p>
        <h1>{greeting(s.now).replace("Good m", "M").replace("Good a", "A").replace("Good e", "E")}, {s.user}. <span>{act === 0 ? "Nothing needs you." : `${WORDS[act] ?? `${act} things`} need${act === 1 ? "s" : ""} you.`}<Cursor /></span></h1>
      </header>

      <div className="t-grid">
        <div className="t-main">
          <AttentionList s={s} a={a} next={next && { title: next.title, day: dayName(next.date, s.now).replace(/^To/, "to"), time: next.time!, detail: next.detail }} />
          {brief && (
            <details className="t-brief">
              <summary><b>{BRIEF[brief.kind]}</b><small>{s.mode === "demo" ? "sample" : ago(brief.ts, s.now)}</small></summary>
              <p>{brief.text}</p>
              {s.briefs.slice(1).map((b) => <details key={b.id}><summary><b>{BRIEF[b.kind]}</b><small>{ago(b.ts, s.now)}</small></summary><p>{b.text}</p></details>)}
            </details>
          )}
        </div>
        <div className="t-side">
          <MoneyGlance s={s} go={a.go} test={testPurchase} />
          <Agenda s={s} go={a.go} cancelReminder={cancelReminder} />
        </div>
      </div>

      <p className="t-foot">
        {sorted} email{sorted === 1 ? "" : "s"} sorted in the last day.{" "}
        <button className="textbtn" onClick={runTriage} disabled={sorting || s.mode === "demo"}>{sorting ? "Sorting…" : "Sort new mail now"}</button>
      </p>
      <StatusLine s={s} act={act} />
    </div>
  );
}
const BRIEF = { morning: "Morning brief", evening: "Evening brief", weekly: "Weekly money review", monthly: "Monthly review" } as const;

/** One figure, the sentence behind it, and the shape of the next month. The rest is on the Money page. */
function MoneyGlance({ s, go, test }: { s: State; go: (tab: string) => void; test: () => void }) {
  const o = s.outlook;
  if (o?.available) return (
    <section className={`glance st-${o.status}`} aria-label="Money">
      <div className="glance-top">
        <div><h2>Free to spend</h2><p className="figure">{cents(o.safeToday, true)}</p></div>
        <span className={`state st-${o.status}`}>{o.label}</span>
      </div>
      <p className="glance-say">{o.impact ?? o.headline.replace(/^You have room\. /, "")}</p>
      <ProjectionChart o={o} days={30} small />
      <div className="glance-btns"><button className="btn small" onClick={test}>Test a purchase</button><button className="textbtn" onClick={() => go("budget")}>Open Money</button></div>
    </section>
  );
  // Without a linked bank there is no outlook, so show what is known: payday, and spending if a card is tracked.
  const pay = s.pay.configured ? s.pay : null, tracked = s.money.accounts.some((x) => x.tracked);
  if (!pay && !tracked) return null;
  return (
    <section className="glance" aria-label="Money">
      <div className="glance-top"><div>
        <h2>{pay?.until?.safe != null ? "Safe until payday" : "Spent this month"}</h2>
        <p className="figure">{pay?.until?.safe != null ? money(pay.until.safe, 0) : money(s.money.month.spent, 0)}</p>
      </div></div>
      <p className="glance-say">
        {pay && `Next payday ${pay.next.today ? "is today" : `${pay.next.days === 1 ? "is tomorrow" : `is in ${pay.next.days} days`}`}. `}
        {tracked && `${money(s.money.today.spent)} spent today, ${money(s.money.month.spent)} this month.`}
      </p>
      <div className="glance-btns"><button className="textbtn" onClick={() => go("budget")}>Open Money</button></div>
    </section>
  );
}

/** The day in one line, at the bottom of the screen on a phone. It says what the page says, so it is not read out twice. */
function StatusLine({ s, act }: { s: State; act: number }) {
  const o = s.outlook, pay = s.pay.configured ? s.pay.next : null;
  return (
    <div className="status-line" aria-hidden="true">
      <b>{act} waiting</b>
      {o?.available && <span>{cents(o.safeToday, true)} free</span>}
      {pay && <span>{pay.today ? "payday" : pay.days === 1 ? "payday tomorrow" : `payday in ${pay.days} days`}</span>}
    </div>
  );
}

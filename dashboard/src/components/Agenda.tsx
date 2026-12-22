import { useMemo, useState } from "react";
import type { Moment, MomentKind, State } from "../types";
import { clock, dayName, plusDays, ymd } from "../format";

/** Appointments, payments, pay, reminders and deadlines in one order: time. */
type Filter = "all" | "calendar" | "money" | "todo";
const FILTERS: { id: Filter; label: string; kinds: MomentKind[] }[] = [
  { id: "all", label: "Everything", kinds: [] },
  { id: "calendar", label: "Calendar", kinds: ["event", "client"] },
  { id: "money", label: "Money", kinds: ["payment", "income", "savings"] },
  { id: "todo", label: "To do", kinds: ["reminder", "deadline"] },
];
const cents = (c: number) => `$${(Math.abs(c) / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;

export function Agenda({ s, go, cancelReminder }: { s: State; go: (tab: string) => void; cancelReminder: (id: number) => void }) {
  const [filter, setFilter] = useState<Filter>("all");
  const [month, setMonth] = useState(false);
  const today = ymd(s.now), nowClock = new Date(s.now).toTimeString().slice(0, 5);
  const kinds = FILTERS.find((f) => f.id === filter)!.kinds;
  const last = plusDays(today, 6);
  const { days, hidden } = useMemo(() => {
    const list = s.timeline.filter((m) => !kinds.length || kinds.includes(m.kind));
    const shown = month ? list : list.filter((m) => m.date <= last);
    const by = new Map<string, Moment[]>();
    for (const m of shown) by.set(m.date, [...(by.get(m.date) ?? []), m]);
    return { days: [...by], hidden: list.length - shown.length };
  }, [s.timeline, kinds, month, last]);
  // Reminders further out than the timeline still need somewhere to be seen and cancelled.
  const listed = new Set(s.timeline.filter((m) => m.kind === "reminder").map((m) => m.id));
  const later = s.reminders.filter((r) => !listed.has(`reminder:${r.id}`));

  return (
    <section className="agenda" aria-label="Coming up">
      <div className="sec-head">
        <h2>Coming up</h2>
        <div className="seg" role="group" aria-label="Show">
          {FILTERS.map((f) => <button key={f.id} aria-pressed={filter === f.id} className={filter === f.id ? "on" : ""} onClick={() => setFilter(f.id)}>{f.label}</button>)}
        </div>
      </div>
      {days.length === 0 && <p className="quiet">{filter === "all" ? "Nothing in the next week." : "Nothing like that in the next week."}</p>}
      {days.map(([d, list]) => (
        <div className="ag-day" key={d}>
          <h3>{dayName(d, s.now)}</h3>
          <ul>
            {list.map((m) => {
              const over = d === today && (m.end ?? m.time ?? "24") < nowClock;
              const rid = m.kind === "reminder" ? Number(m.id.split(":")[1]) : NaN;
              return (
                <li key={m.id} className={`mo k-${m.kind}${over ? " over" : ""}`}>
                  <span className="mo-time">{m.time ? clock(m.time) : ""}</span>
                  <span className="mo-txt">
                    {m.tab !== "today" ? <button className="mo-link" onClick={() => go(m.tab)}>{m.title}</button> : <b>{m.title}</b>}
                    {(m.detail || m.kind === "savings") && <small>{m.detail}</small>}
                  </span>
                  {m.amount !== null && <span className={m.amount < 0 ? "mo-amt in" : "mo-amt"}>{m.basis === "estimated" && <abbr title="Estimated by Opus">about</abbr>} {m.amount < 0 ? "+" : ""}{cents(m.amount)}</span>}
                  {s.reminders.some((r) => r.id === rid) && <button className="textbtn" onClick={() => cancelReminder(rid)}>Cancel</button>}
                </li>
              );
            })}
          </ul>
        </div>
      ))}
      {month && later.length > 0 && filter !== "calendar" && filter !== "money" && (
        <div className="ag-day"><h3>Later</h3><ul>{later.map((r) => (
          <li className="mo" key={r.id}><span className="mo-time" /><span className="mo-txt"><b>{r.text}</b><small>{new Date(r.dueAt).toLocaleString("en-CA", { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" })}</small></span><button className="textbtn" onClick={() => cancelReminder(r.id)}>Cancel</button></li>
        ))}</ul></div>
      )}
      {(hidden > 0 || month || later.length > 0) && <button className="textbtn quietbtn" onClick={() => setMonth(!month)}>{month ? "Just this week" : "Show the next 30 days"}</button>}
    </section>
  );
}

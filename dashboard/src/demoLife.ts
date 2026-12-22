import type { Attention, Client, Insight, LatePay, Moment, Outlook, Rule, State, Trajectory } from "./types";

/**
 * Sample "what matters" and "what is coming" for the preview, built from the same sample accounts, clients and outlook
 * the rest of the preview shows, so the pages agree with each other. The live app always uses the agent's own lists.
 */
const DAY = 86_400_000;
const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
const dollars = (c: number) => `$${(c / 100).toLocaleString("en-CA", { minimumFractionDigits: 2, maximumFractionDigits: 2 })}`;
const nice = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { weekday: "short", month: "short", day: "numeric" });

export function demoTimeline(o: Outlook, now = new Date()): Moment[] {
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate());
  const at = (n: number) => ymd(new Date(today.getTime() + n * DAY + DAY / 2));
  const m = (n: number, time: string | null, kind: Moment["kind"], title: string, detail: string, extra: Partial<Moment> = {}): Moment =>
    ({ id: `${kind}:${n}:${title}`, date: at(n), time, end: null, kind, title, detail, amount: null, basis: "confirmed", tab: "today", ...extra });
  const out: Moment[] = [
    m(0, "09:00", "event", "Dentist", "Spring Garden Road", { end: "09:45" }),
    m(0, "18:00", "event", "Gym", "", { end: "19:00" }),
    m(1, "13:00", "event", "Call with Priya Nair", "About the June wedding", { end: "13:30" }),
    m(2, "14:00", "reminder", "Pick up the prints", "You asked Opus to remind you"),
    m(6, "10:00", "event", "Engagement shoot", "Halifax Public Gardens", { end: "12:00" }),
    m(10, null, "deadline", "Deliver the film to Chidi & Lola Eze", "Editing", { tab: "clients" }),
  ];
  if (o.available) {
    const until = at(29);
    for (const f of o.obligations) out.push({
      id: `flow:${f.date}:${f.name}`, date: f.date, time: null, end: null, kind: f.kind === "savings" ? "savings" : "payment", title: f.name,
      detail: f.accountLabel ?? "Account unknown", amount: f.amount, basis: f.basis === "confirmed" || f.basis === "you" ? "confirmed" : "estimated", tab: f.kind === "subscription" ? "subs" : "budget",
    });
    for (const p of o.paydays ?? []) if (p.date <= until) out.push({ id: `pay:${p.date}`, date: p.date, time: null, end: null, kind: "income", title: "Pay", detail: p.accountLabel ?? "", amount: p.amount === null ? null : -p.amount, basis: "estimated", tab: "budget" });
  }
  return out.sort((a, b) => a.date.localeCompare(b.date) || (a.time ?? "").localeCompare(b.time ?? ""));
}

export function demoAttention(s: Pick<State, "drafts" | "approvals" | "clients" | "alerts" | "outlook">, now = new Date()): Attention {
  const items: Insight[] = [];
  const add = (i: Partial<Insight> & Pick<Insight, "id" | "lane" | "area" | "title" | "detail" | "why" | "sources">) =>
    items.push({ basis: "confirmed", when: null, score: 50, tab: "today", ref: null, dismissable: true, ...i });
  const priya = s.drafts.find((d) => d.id === 1), sam = s.drafts.find((d) => d.id === 2);
  if (priya) add({ id: "draft:1", lane: "act", area: "clients", title: "Priya Nair is waiting on your reply", detail: "A June 2027 wedding in Halifax. The reply is written and needs two details from you.", why: "Priya wrote two hours ago, and new clients usually write to more than one photographer.", sources: ["Gmail thread", "Your price list"], ref: { type: "draft", id: "1" }, dismissable: false, score: 92 });
  if (sam) add({ id: "draft:2", lane: "act", area: "mail", title: "Sam Okafor asked about dinner on Sunday", detail: "A reply is written and ready to send.", why: "Sam asked you a question and has not had an answer.", sources: ["Gmail thread"], ref: { type: "draft", id: "2" }, dismissable: false, score: 61 });
  for (const a of s.approvals.filter((x) => x.status === "pending").slice(0, 2)) add({ id: `approval:${a.id}`, lane: "act", area: "money", title: a.title, detail: a.reason, why: "It changes something, so it waits for you.", sources: ["Approvals"], tab: "approvals", ref: { type: "approval", id: a.id }, dismissable: false, score: 55 });
  if (s.outlook?.available) {
    const visa = s.outlook.obligations.find((f) => f.kind === "card-payment");
    if (visa) add({ id: "money:visa", lane: "know", area: "money", title: `Your Visa payment lands on ${nice(visa.date)}`, detail: `About ${dollars(visa.amount)} leaves chequing that day. Chequing stays above your minimum.`, why: "It is the largest payment in the next two weeks. The date is worked out from past payments.", sources: ["Bank transactions", "Outlook"], basis: "estimated", when: visa.date, tab: "budget", score: 45 });
  }
  for (const a of s.alerts) add({ id: `alert:${a.id}`, lane: "know", area: "money", title: a.title, detail: a.detail, why: "Several failed charges from one shop can mean an expired card.", sources: ["Inbox audit"], tab: "subs", score: 40 });
  const okoye = s.clients.find((c) => c.id === 2);
  if (okoye) add({ id: "wait:okoye", lane: "waiting", area: "clients", title: "Daniel & Amara Okoye", detail: "You answered their enquiry yesterday. They have not written back.", why: "Your message is the newest one in the thread.", sources: ["Gmail thread"], tab: "clients", ref: { type: "client", id: "2" }, score: 30 });
  return {
    items,
    resolved: [{ id: "done:fido", title: "Fido price went back to normal", lane: "know", at: new Date(now.getTime() - 26 * 3_600_000).toISOString() }],
    dismissed: [],
  };
}

export function demoTrajectory(o: Outlook, now = new Date()): Trajectory | null {
  if (!o.available) return null;
  // Same sample pay (26 a year), bills, savings and everyday spending as the sample outlook. The first month is its own projection.
  const monthly = Math.round((120_000 * 26) / 12) - (2_099 + 6_250 + 1_199 + 15_000) - 54_000 - o.dailySpend * 30;
  const months = Array.from({ length: 12 }, (_, k) => {
    const end = new Date(now.getFullYear(), now.getMonth() + k + 1, 0, 12);
    const expected = o.low.balance + 20_000 + monthly * (k + 1), swing = 13_000 * (k + 1);
    return { month: ymd(end).slice(0, 7), date: ymd(end), careful: expected - swing, expected, hopeful: expected + swing, saved: 15_000 * (k + 1) };
  });
  const mark = (n: 3 | 6 | 12) => { const { month: _m, ...rest } = months[n - 1]!; return { months: n, ...rest }; };
  return { months, marks: [mark(3), mark(6), mark(12)], basis: "The paths differ only in everyday spending: your heavier weeks, your usual weeks and your lighter weeks. Raises, one-off costs and price changes are not included.", monthly };
}

export const demoRules = (now = new Date()): Rule[] => {
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate() + 1, 18, 0).toISOString();
  return [
    { id: 1, name: "Big purchases", text: "When a charge over $200 posts, tell you: “Large purchase, was this you?”.", trigger: { type: "charge", over: 200 }, action: { type: "notify", text: "Large purchase, was this you?" }, enabled: true, lastFired: new Date(now.getTime() - 3 * 3_600_000).toISOString(), fired: 4, next: null, error: null },
    { id: 2, name: "Pack the camera bag", text: "3 hours before an event with “shoot” in its name, tell you: “Charge batteries and clear cards”.", trigger: { type: "event", title: "shoot", hoursBefore: 3 }, action: { type: "notify", text: "Charge batteries and clear cards" }, enabled: true, lastFired: null, fired: 0, next, error: null },
  ];
};

/** The late-pay question on the sample figures: move one payday and look at the lowest point while you wait. */
export function demoLate(o: Outlook, days: number): LatePay | null {
  if (!o.available || !o.nextPay) return null;
  const from = o.series.findIndex((p) => p.date === o.nextPay!.date), pay = o.nextPay.amount ?? 0;
  const newDate = o.series[Math.min(o.series.length - 1, from + days)]!.date;
  const moved = o.series.slice(0, 30).map((p, k) => ({ date: p.date, v: p.expected - (k >= from && k < from + days ? pay : 0) }));
  const low = moved.reduce((a, b) => (b.v < a.v ? b : a));
  const atRisk = o.obligations.filter((f) => f.kind !== "savings" && f.date >= o.nextPay!.date && f.date < newDate).map((f) => ({ date: f.date, name: f.name, amount: f.amount }));
  const ok = low.v >= o.minBalance;
  return {
    ok: true, days, payDate: o.nextPay.date, newDate, atRisk, staysAboveMin: ok,
    before: { status: o.status, low: o.low.balance, lowDate: o.low.date }, after: { status: ok ? "stable" : low.v < 0 ? "at_risk" : "tight", low: low.v, lowDate: low.date },
    verdict: ok
      ? `You would be fine. Chequing would dip to about ${dollars(low.v)} on ${nice(low.date)}, still above your ${dollars(o.minBalance)} minimum.`
      : `Chequing would reach about ${low.v < 0 ? "-" : ""}${dollars(Math.abs(low.v))} on ${nice(low.date)}, below your ${dollars(o.minBalance)} minimum.${atRisk.length ? ` ${atRisk.map((x) => x.name).join(" and ")} would come out while you wait.` : ""}`,
  };
}

export const withProgress = (c: Client, phase: NonNullable<Client["phase"]>, days: number, now = new Date()): Client => ({ ...c, phase, deliverBy: ymd(new Date(now.getTime() + days * DAY)) });

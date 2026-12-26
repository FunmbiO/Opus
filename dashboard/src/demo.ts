import audit from "../../shared/audit.json";
import defaults from "../../shared/jaded-defaults.json";
import { calcTotals } from "./format";
import { demoBriefOutlook, demoOutlook } from "./demoOutlook";
import { demoAttention, demoRules, demoTimeline, demoTrajectory, withProgress } from "./demoLife";
import type { Client, Contract, Invoice, JadedSettings, Money, Pay, State, Sub, Approval, Alert, Work, Category } from "./types";

/**
 * Shown when the dashboard can't reach the agent (for example the standalone preview file).
 * Everything here is a made-up sample, and the page says so.
 */
const iso = (n: number) => new Date(Date.now() - n * 3_600_000).toISOString();
const ymd = (daysAhead: number) => new Date(Date.now() + daysAhead * 86_400_000).toISOString().slice(0, 10);

/** The sample's charge dates are fixed, so roll each one forward to the next time it would really come round. */
function upcoming(d: string | null, cycle: string): string | null {
  if (!d) return d;
  const t = new Date(`${d}T00:00:00Z`), today = ymd(0);
  while (t.toISOString().slice(0, 10) < today) {
    if (cycle === "weekly") t.setUTCDate(t.getUTCDate() + 7); else if (cycle === "yearly") t.setUTCFullYear(t.getUTCFullYear() + 1); else t.setUTCMonth(t.getUTCMonth() + 1);
  }
  return t.toISOString().slice(0, 10);
}

function demoContract(id: number, name: string, email: string, date: string, venue: string, label: string, price: number, status: "draft" | "sent" = "draft"): Contract {
  const d = defaults as unknown as JadedSettings;
  const items = [{ label, amount: price }];
  return {
    id, inquiryId: id, clientName: name, clientEmail: email, clientPhone: "", eventType: "Wedding", eventDate: date, venue, items, discount: 0, taxRate: d.taxRate, depositPct: d.depositPct,
    notes: "", terms: d.terms, coverSubject: d.coverSubject, coverBody: d.coverBody.replace("{{first_name}}", name.split(" ")[0]!).replace("{{event_type}}", "wedding").replace("{{event_date}}", date).replace("{{sign_off}}", d.business.signer),
    status, sentAt: status === "sent" ? iso(30) : null, sentTo: status === "sent" ? email : null, updatedAt: iso(2), totals: calcTotals(items, 0, d.taxRate, d.depositPct), problems: status === "sent" ? [] : ["Fill in the placeholder in the terms: [CONFIRM: delivery timeline]"],
  };
}

function demoClients(): Client[] {
  return [
    {
      id: 1, source: "gmail", name: "Priya Nair", email: "priya.nair@example.com", phone: "", service: "photo", eventDate: ymd(260), venue: "Halifax", guests: 120,
      message: "Hi! We found you on Instagram and love your style. We are getting married in Halifax, about 120 guests. Are you available, and what are your packages? Thanks, Priya",
      summary: "Couple marrying in Halifax with about 120 guests, asking about availability and packages.", stage: "contract", createdAt: iso(3), threadUrl: null,
      draft: { id: 1, subject: "Re: Photography for our June 2027 wedding?", viewUrl: null, body: "Hi Priya,\n\nThank you so much for reaching out, and congratulations!\n\n[CONFIRM: availability for your date]\n\nPhotography is $1,000.00 for full-day coverage. Would a quick call this week work? I will send an agreement after we have spoken.\n\nAlex" },
      contract: demoContract(1, "Priya Nair", "priya.nair@example.com", ymd(260), "", "Wedding photography. Full-day coverage, getting ready through reception.", 1000),
    },
    {
      id: 2, source: "web", name: "Daniel & Amara Okoye", email: "amara.okoye@example.com", phone: "506-555-0142", service: "combo", eventDate: ymd(190), venue: "Crystal Palace, Halifax", guests: 80,
      message: "Looking for photo and video for our wedding. Small ceremony, big reception.", summary: "Wants photo and video for a small ceremony and larger reception.", stage: "replied", createdAt: iso(20), threadUrl: null,
      draft: { id: 2, subject: "Your wedding with Example Studio", viewUrl: null, body: "Hi Amara,\n\nThank you for reaching out, and congratulations!\n\n[CONFIRM: availability for your date]\n\nThe photo and video package is $1,900.00. Would a quick call this week work?\n\nAlex" },
      contract: null,
    },
    {
      id: 3, source: "gmail", name: "Chidi & Lola Eze", email: "lola.eze@example.com", phone: "", service: "video", eventDate: ymd(-40), venue: "Dieppe", guests: null,
      message: "", summary: "Videography booking.", stage: "booked", createdAt: iso(24 * 21), threadUrl: null, draft: null,
      contract: demoContract(3, "Chidi & Lola Eze", "lola.eze@example.com", ymd(-40), "Dieppe", "Wedding videography. Full-day coverage, getting ready through reception.", 1200, "sent"),
    },
  ];
}

/** One paid, one waiting: enough to see what the list is for. */
function demoInvoices(): Invoice[] {
  const one = (id: number, kind: Invoice["kind"], clientId: number | null, clientName: string, clientEmail: string, item: string, total: number, state: Invoice["state"], due: number): Invoice => ({
    id, number: `ES-${ymd(0).slice(0, 4)}-00${id}`, kind, clientId, clientName, clientEmail, issueDate: ymd(due - 14), dueDate: ymd(due), paidAt: state === "paid" ? ymd(due - 3) : null, sentAt: state === "draft" ? null : iso(24 * 5), sentTo: state === "draft" ? null : clientEmail,
    updatedAt: iso(24 * 5), items: [item], totals: { subtotal: total, discount: 0, tax: 0, total, received: state === "paid" ? total : 0, due: state === "paid" ? 0 : total }, state, sent: state !== "draft", problems: [],
    cover: { subject: `Invoice ES-${ymd(0).slice(0, 4)}-00${id} from Example Studio`, body: `Hi ${clientName.split(" ")[0]},\n\nHere is your invoice for ${item.toLowerCase()}.\n\nThank you,\nAlex` },
  });
  return [one(2, "custom", null, "Sam Okafor", "sam@example.com", "Car shoot", 400, "draft", 14), one(1, "retainer", 3, "Chidi & Lola Eze", "lola.eze@example.com", "Retainer for wedding videography", 360, "paid", -50)];
}

export function demoState(): State {
  const now = new Date();
  const h = (n: number) => new Date(now.getTime() - n * 3_600_000).toISOString();
  const day = (n: number) => new Date(now.getTime() - n * 86_400_000).toISOString().slice(0, 10);
  const wk = [
    [1, 0, 3, 1, 9], [2, 1, 2, 0, 12], [0, 0, 4, 2, 8], [1, 0, 2, 1, 14], [3, 1, 3, 1, 11], [0, 0, 1, 0, 6], [2, 0, 2, 1, 10],
  ];
  const outlook = demoOutlook(now);
  const base = {
    now: now.toISOString(),
    mode: "demo" as const,
    user: "Alex",
    spend: { monthUsd: 6.4, targetUsd: 22, alertUsd: 100, level: "ok" as const },
    today: { jaded: 2, school: 0, bills: 2, personal: 1, junk: 10 },
    week: wk.map((c, i) => ({ date: day(6 - i), jaded: c[0]!, school: c[1]!, bills: c[2]!, personal: c[3]!, junk: c[4]! })),
    drafts: [
      { id: 1, subject: "Photography for our June 2027 wedding?", sender: "Priya Nair", category: "jaded", viewUrl: null, createdAt: h(2),
        preview: "Hi Priya,\n\nThank you so much for reaching out, and congratulations! I'd love to hear more about your day.\n\n[CONFIRM: availability for June 19, 2027]\n[CONFIRM: package options and pricing]\n\nWould a quick call this week work?" },
      { id: 2, subject: "Dinner on Sunday?", sender: "Sam Okafor", category: "personal", viewUrl: null, createdAt: h(7),
        preview: "Hey Sam, Sunday works. Around 6 is perfect. Want me to bring dessert?\n\n[CONFIRM: that you're free Sunday evening]" },
    ].map((d) => ({ ...d, category: d.category as Category, body: d.preview, to: d.id === 1 ? "priya.nair@example.com" : "sam.okafor@example.com", kind: "reply" as const, tainted: false, status: "waiting" as const, sendAt: null, version: "1", problems: [] as string[] })),
    senders: [{ addr: "news@example.com", source: "opus" as const, reason: "a mass mailing with an unsubscribe link, and you have never written to them" }],
    invoices: demoInvoices(),
    clients: demoClients().map((c) => (c.id === 3 ? withProgress(c, "editing", 10, now) : c)),
    finance: {
      income: 0, fixed: 290.9, planned: 0, saving: 0, left: -290.9, savingsRate: null, hasIncome: false, unpricedCount: 3,
      fixedItems: [
        { id: "mobile-phone", name: "Mobile phone", monthly: 62.50, removable: true }, { id: "claude", name: "Claude (Anthropic)", monthly: 32.2, removable: false },
        { id: "chatgpt-plus", name: "ChatGPT Plus", monthly: 24.99, removable: false }, { id: "apple-bill-11", name: "Apple.com/Bill (billed on the 11th)", monthly: 17.24, removable: true },
        { id: "apple-bill-26", name: "Apple.com/Bill (billed on the 26th)", monthly: 14.94, removable: true }, { id: "amazon-prime", name: "Amazon Prime", monthly: 11.49, removable: false },
      ],
      goalsVerdict: "none", perDay: 0, daysLeft: 20, upcoming: [], upcomingTotal: 0, month: now.toISOString().slice(0, 7),
      lines: [], goals: [],
      charges: [
        { id: 5, name: "Apple.com/Bill (billed on the 3rd)", amount: 10.91, charged: "2026-09-03", posted: "2026-09-04", subscriptionId: "apple-bill-3", note: "" },
        { id: 1, name: "Mobile phone", amount: 62.50, charged: "2026-08-29", posted: "2026-08-31", subscriptionId: "mobile-phone", note: "" },
      ],
    },
    money: demoMoney(),
    pay: demoPay(now),
    work: demoWork(now),
    reminders: [],
    autoApply: { hours: true, budget: true, reminders: true, calendar: true, clients: true, settings: true },
    outlook,
    outlookSettings: { minBalance: 300, cards: {} },
    integrations: { google: { status: "connected", label: "Connected", detail: "", since: null, lastOk: null } },
    models: { fast: "claude-haiku-4-5", strong: "claude-sonnet-5-5", totalUsd: 1.84, jobs: [
      { job: "triage", label: "Sorting new mail", tier: "fast", model: "claude-haiku-4-5", changed: false, calls: 412, avgMs: 640, slowestMs: 2100, inTokens: 98000, outTokens: 14000, costUsd: 0.17 },
      { job: "categorize", label: "Naming card vendors", tier: "fast", model: "claude-haiku-4-5", changed: false, calls: 31, avgMs: 910, slowestMs: 1800, inTokens: 12000, outTokens: 3000, costUsd: 0.03 },
      { job: "capture", label: "Quick capture", tier: "fast", model: "claude-haiku-4-5", changed: false, calls: 9, avgMs: 1100, slowestMs: 2400, inTokens: 7000, outTokens: 900, costUsd: 0.01 },
      { job: "ask", label: "Ask", tier: "strong", model: "claude-sonnet-5-5", changed: false, calls: 64, avgMs: 3900, slowestMs: 14000, inTokens: 260000, outTokens: 21000, costUsd: 0.74 },
      { job: "draft", label: "Reply drafts", tier: "strong", model: "claude-sonnet-5-5", changed: false, calls: 38, avgMs: 4600, slowestMs: 9800, inTokens: 150000, outTokens: 17000, costUsd: 0.89 },
    ] },
    briefs: [{ id: 1, kind: "morning", ts: now.toISOString(), title: "Good morning", text: "On today: 9:00 a.m.: Dentist; 6:00 p.m.: Gym.\nWaiting on your reply: a client: \"Wedding photos quote\" (4 days).\n2 changes to approve.\n" + demoBriefOutlook(now) + "\nDue this week: Fido $62.50 in 2 days (Chequing •••• 0377); Netflix $20.99 in 4 days (Visa •••• 4821).\nSpending: Larger purchases fit best after your pay." }],
    briefPrefs: { morning: { on: true, time: "07:30" }, evening: { on: false, time: "20:30" }, weekly: { on: true, day: 0, time: "18:00" }, monthly: { on: true, time: "09:00" } },
    calendar: { connected: false, host: null, synced: null, error: null },
    capture: { set: false, lastAt: null },
    files: [],
    notes: [],
    backup: { lastAt: null, count: 0, folder: "data/backups" },
    security: { passwordSet: false, sessions: 0, lastLoginAt: null, encryption: "key-file" },
    jaded: defaults as unknown as JadedSettings,
    subscriptions: (audit.subscriptions as Sub[]).map((x) => ({ ...x, nextCharge: upcoming(x.nextCharge, x.cycle) })),
    approvals: (audit.approvals as Partial<Approval>[]).map((a) => ({ status: "pending", ...a, createdAt: h(26) })) as Approval[],
    notifications: {
      unread: 3, devices: 0, telegram: false,
      rules: [{ key: "starbucks", label: "Starbucks", level: "never" }],
      prefs: { kinds: { approval: true, client: true, money: true, security: true, system: true }, money: { mode: "smart", bigOver: 200, types: { spending: true, income: true, bills: true, budget: true } }, quiet: { on: true, from: "22:00", to: "07:00" }, tz: "UTC", hideDetails: false },
      items: [
        { id: 5, ts: h(0.2), kind: "client", title: "Opus", body: "New inquiry from Taylor Brooks for a June wedding", tab: "clients", urgent: true, read: false },
        { id: 4, ts: h(1.5), kind: "approval", title: "Opus", body: "Needs your decision: Cancel the unused streaming plan", tab: "approvals", urgent: false, read: false },
        { id: 7, ts: h(0.5), kind: "money", title: "Opus", body: "Paycheque landed: $1,200.00", tab: "budget", urgent: false, read: false, level: "notify", why: "Your pay arrived on time." },
        { id: 6, ts: h(3), kind: "money", title: "Opus", body: "$249.00 at B&H Photo Video", tab: "budget", urgent: false, read: true, level: "notify", why: "First time here, and 4 times your usual purchase.", shop: { key: "bh photo video", label: "B&H Photo Video" } },
        { id: 3, ts: h(5), kind: "money", title: "Opus", body: "$58.40 at Esso", tab: "budget", urgent: false, read: true, level: "quiet", why: "A usual purchase at a familiar shop.", shop: { key: "esso", label: "Esso" } },
        { id: 2, ts: h(26), kind: "approval", title: "Opus", body: "Draft ready for review: Re: Venue walkthrough", tab: "today", urgent: false, read: true },
        { id: 1, ts: h(50), kind: "security", title: "Opus", body: "10 wrong sign-in tries from 203.0.113.9. It is locked out for a minute.", tab: "activity", urgent: true, read: true },
      ],
    },
    alerts: audit.alerts as Alert[],
    activity: [
      { id: 7, ts: h(0.2), kind: "triage", job: "triage", summary: "Sorted 14 new emails. 2 need a reply." },
      { id: 6, ts: h(2), kind: "draft", job: "draft", summary: "Drafted a reply to Priya Nair (wedding enquiry)" },
      { id: 5, ts: h(7), kind: "draft", job: "draft", summary: "Drafted a reply to Sam Okafor" },
      { id: 4, ts: h(26), kind: "subs", job: "subs", summary: "Weekly scan found 13 subscriptions, 3 worth a look" },
      { id: 3, ts: h(26), kind: "system", job: "seed", summary: "Loaded your first inbox audit" },
    ],
  } satisfies Omit<State, "attention" | "timeline" | "trajectory" | "rules" | "notesPaused">;
  return { ...base, attention: demoAttention(base, now), timeline: demoTimeline(outlook, now), trajectory: demoTrajectory(outlook, now), rules: demoRules(now), notesPaused: [] };
}

/** Sample card spending for the preview. Clearly labelled as sample in the UI. */
function demoMoney(): Money {
  const day = (back: number) => { const d = new Date(Date.now() - back * 86_400_000); return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`; };
  const v = "Visa •••• 4821";
  const recent = [
    { id: "d1", date: day(0), merchant: "Tim Hortons", rawName: "TIM HORTONS #4521 HALIFAX NS", amount: 4.37, category: "Dining", source: "rule" as const, pending: true, account: v },
    { id: "d2", date: day(1), merchant: "Esso", rawName: "ESSO 1873 DIEPPE NB", amount: 58.4, category: "Gas", source: "rule" as const, pending: false, account: v },
    { id: "d3", date: day(1), merchant: "Marcos Taqueria", rawName: "SQ *MARCOS TAQUERIA", amount: 24.5, category: "Dining", source: "ai" as const, pending: false, account: v },
    { id: "d4", date: day(2), merchant: "Sobeys", rawName: "SOBEYS 0129 HALIFAX NS", amount: 87.22, category: "Groceries", source: "rule" as const, pending: false, account: v },
    { id: "d5", date: day(2), merchant: "Apple.com/Bill", rawName: "APPLE.COM/BILL", amount: 14.94, category: "Subscriptions", source: "rule" as const, pending: false, account: v },
    { id: "d6", date: day(3), merchant: "Visa payment", rawName: "PAYMENT - THANK YOU", amount: -300, category: "Transfers", source: "rule" as const, pending: false, account: v },
  ];
  return {
    configured: true, env: "sandbox",
    accounts: [
      { id: "a1", itemId: "i1", name: "TD Cash Back Visa", mask: "4821", type: "credit", tracked: true, institution: "TD Canada Trust", label: "Visa •••• 4821", kind: "credit", current: 812.4, available: 2187.6, limit: 3000, balanceAt: new Date(Date.now() - 240_000).toISOString() },
      { id: "a2", itemId: "i1", name: "TD Every Day Chequing", mask: "0377", type: "depository", tracked: true, institution: "TD Canada Trust", label: "Chequing •••• 0377", kind: "chequing", current: 1460.25, available: 1453.4, limit: null, balanceAt: new Date(Date.now() - 240_000).toISOString() },
      { id: "a3", itemId: "i1", name: "TD ePremium Savings", mask: "5518", type: "depository", tracked: true, institution: "TD Canada Trust", label: "Savings •••• 5518", kind: "savings", current: 2300, available: 2300, limit: null, balanceAt: new Date(Date.now() - 240_000).toISOString() },
    ],
    items: [{ id: "i1", institution: "TD Canada Trust", lastSync: new Date(Date.now() - 240_000).toISOString(), error: null, loading: false }],
    today: { date: day(0), spent: 4.37, count: 1 },
    month: { key: day(0).slice(0, 7), spent: 189.43, count: 5, fixedSpent: 14.94 },
    categories: [
      { category: "Groceries", amount: 87.22, lineId: null, fixed: false }, { category: "Gas", amount: 58.4, lineId: null, fixed: false },
      { category: "Dining", amount: 28.87, lineId: null, fixed: false }, { category: "Subscriptions", amount: 14.94, lineId: null, fixed: true },
    ],
    lines: [], pace: null,
    days: Array.from({ length: 14 }, (_, i) => ({ date: day(13 - i), amount: [0, 22, 0, 41, 18, 0, 9, 63, 0, 14.94, 111.72, 82.9, 4.37, 0][i]! })),
    recent,
    categoryList: ["Groceries", "Dining", "Gas", "Transport", "Shopping", "Subscriptions", "Bills & utilities", "Health", "Entertainment", "Travel", "Example Studio", "Fees", "Transfers", "Income", "Other"],
  };
}

/** Sample pay clock, every other Thursday, so the Payday card has something to show in the preview. */
function demoPay(now: Date): Pay {
  const ymd = (d: Date) => `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
  const at = (n: number) => ymd(new Date(now.getFullYear(), now.getMonth(), now.getDate() + n));
  const month = ymd(now).slice(0, 7);
  const next = at(9), last = at(-5), mid = at(23);
  const mine = (d: string) => d.startsWith(month);
  const dates = [at(-19), last, next, mid].filter(mine).map((date) => ({ date, passed: date <= ymd(now), received: date <= last ? 1200 : null }));
  return {
    configured: true, schedule: { anchor: last, everyDays: 14, source: "you" }, amount: 1200, amountFixed: false,
    next: { date: next, days: 9, today: false }, last,
    month: { key: month, count: dates.length, dates, expected: dates.length * 1200, received: dates.reduce((n, d) => n + (d.received ?? 0), 0), extra: dates.length >= 3, stillToCome: dates.filter((d) => !d.passed).length },
    late: null,
    outlook: [0, 1, 2, 3].map((i) => {
      const m = ymd(new Date(now.getFullYear(), now.getMonth() + i, 1)).slice(0, 7);
      const paydays = Array.from({ length: 14 }, (_, k) => at(-33 + k * 14)).filter((d) => d.startsWith(m));
      return { month: m, paydays, count: paydays.length, total: paydays.length * 1200, extra: paydays.length >= 3 };
    }),
    extraMonth: null, until: null, monthEnd: null,
  };
}

/** Sample hours and paystub checks. Invented numbers, labelled as a sample in the UI. */
function demoWork(now: Date): Work {
  const day = (n: number) => new Date(now.getFullYear(), now.getMonth(), now.getDate() + n).toISOString().slice(0, 10);
  return {
    place: "Work", rate: 19, rateSource: "you", otAfter: 40, otMult: 1.5, lagDays: 6, lagSource: "you", roundMin: 0, stubFrom: "",
    tracker: { set: true, user: "opus", lastEventAt: new Date(now.getTime() - 3 * 3_600_000).toISOString() }, stubPassword: true, lastScan: new Date(now.getTime() - 2 * 3_600_000).toISOString(),
    open: null,
    pending: [{ id: 91, date: day(-1), from: "08:58", to: "17:34", hours: 8.6, edited: false, source: "phone", forgotten: false }],
    recent: [
      { id: 90, date: day(-2), from: "09:01", to: "17:30", hours: 8.48, edited: false, source: "phone" },
      { id: 89, date: day(-3), from: "08:55", to: "17:05", hours: 8.17, edited: false, source: "phone" },
      { id: 88, date: day(-4), from: "09:00", to: "17:00", hours: 8, edited: true, source: "you" },
    ],
    current: { period: { start: day(-5), end: day(8), payday: day(9) }, expected: { hours: 24.65, regular: 24.65, overtime: 0, gross: 620.35, shifts: 3, pendingHours: 8.6, pendingShifts: 1 }, estimatedNet: 504.03 },
    netShare: 0.8125,
    days: [{ date: day(-4), pays: "double time ($38.00 an hour)", note: "holiday" }],
    stubs: [{
      id: "demo:1", payDate: day(-5), period: { start: day(-19), end: day(-6), payday: day(-5) }, hours: 78, gross: 1482, net: 1200,
      expectedHours: 80, expectedGross: 1520, verdict: "under",
      summary: "Paystub for the last pay period is $38.00 less than your hours come to. It pays $1,482.00 gross; 80h should be about $1,520.00.",
      reasons: ["The paystub pays 78h; you confirmed 80h (2h fewer)."], deposit: { amount: 1200, date: day(-5) }, depositDiff: 0,
    }],
  };
}

export { demoLate } from "./demoLife";
export { demoSimulate } from "./demoOutlook";

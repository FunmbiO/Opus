export type Category = "jaded" | "school" | "bills" | "personal" | "junk";
export const CATEGORIES: Category[] = ["jaded", "school", "bills", "personal", "junk"];
export type Level = "ok" | "nearing" | "target" | "warn" | "alert";

export interface Sub {
  id: string; name: string; plan: string; billing: string; amount: number | null; cycle: string;
  monthlyEquivalent: number | null; nextCharge: string | null; lastSeen: string | null;
  status: string; verdict: string; reason: string; userDecided?: boolean;
  /** The account it is paid from, and how Opus knows. Null when there is no evidence (Opus never guesses). */
  account?: { id: string | null; label: string; kind: AccountKind | null; basis: AccountBasis } | null;
}
export type AccountBasis = "confirmed" | "historical" | "predicted" | "unknown";
export interface Approval {
  id: string; kind: string; title: string; reason: string; subscriptionId: string | null;
  createdAt: string; status: string; result?: string | null;
  /** What approving will do, written by Opus code from the checked details. Present for reminders, budget changes and calendar files. */
  preview?: string | null;
  /** Opus did this straight away because you asked, and it can still be undone. */
  auto?: boolean; undoable?: boolean;
}
export type NoteKind = "approval" | "client" | "money" | "security" | "system";
export type MoneyLevel = "urgent" | "notify" | "quiet";
export interface NotificationItem {
  id: number; ts: string; kind: NoteKind; title: string; body: string; tab: string | null; urgent: boolean; read: boolean;
  /** The problem behind it went away (Google reconnected, the outlook improved). */
  resolved?: boolean;
  /** Money alerts: how much Opus thought it mattered, and why. */
  level?: MoneyLevel | null; why?: string | null; shop?: { key: string; label: string } | null;
}
export interface MoneyPrefs { mode: "smart" | "all" | "big"; bigOver: number; types: { spending: boolean; income: boolean; bills: boolean; budget: boolean } }
export interface ShopRule { key: string; label: string; level: "never" | "always" }
export interface NotifyPrefs { kinds: Record<NoteKind, boolean>; money: MoneyPrefs; quiet: { on: boolean; from: string; to: string }; tz: string; hideDetails: boolean }
export interface Notifications { unread: number; items: NotificationItem[]; rules: ShopRule[]; prefs: NotifyPrefs; devices: number; telegram: boolean }
export interface Alert { id: string; severity: string; title: string; detail: string }
export interface Draft {
  id: number; subject: string; sender: string; category: Category; preview: string; viewUrl: string | null; createdAt: string;
  /** The full text, who it goes to, and what state it is in. Replies are to a thread; "compose" is a new email you asked for. */
  body: string; to: string; kind: "reply" | "compose"; tainted: boolean; status: "waiting" | "sending"; sendAt: string | null;
  /** The draft as you saw it. Sent back with Send, so a stale screen cannot send. */
  version: string; problems: string[];
  /** Its copy in Gmail: the conversation it is in, whether it matches, and whether you added an attachment or a Cc there. */
  gmail?: { thread: string | null; saved: boolean; files: number };
}
export interface LearnedSender { addr: string; source: "you" | "opus"; reason: string }
export interface Activity { id: number; ts: string; kind: string; job: string; summary: string }
export interface Item { label: string; amount: number }
export interface Totals { subtotal: number; discount: number; tax: number; total: number; deposit: number; balance: number }
export interface Contract {
  id: number; inquiryId: number; clientName: string; clientEmail: string; clientPhone: string; eventType: string; eventDate: string | null; venue: string;
  items: Item[]; discount: number; taxRate: number; depositPct: number; notes: string; terms: string; coverSubject: string; coverBody: string;
  status: "draft" | "sent"; sentAt: string | null; sentTo: string | null; updatedAt: string; totals: Totals; problems: string[];
}
export type Stage = "new" | "replied" | "contract" | "sent" | "booked" | "declined";
export interface Client {
  id: number; source: string; name: string; email: string; phone: string; service: string; eventDate: string | null; venue: string; guests: number | null;
  message: string; summary: string; stage: Stage; createdAt: string; threadUrl: string | null;
  draft: { id: number; subject: string; body: string; viewUrl: string | null } | null;
  contract: Contract | null;
  /** Once booked: how far along the work is, and when you promised it. */
  phase?: Phase | null; deliverBy?: string | null;
}
export type Phase = "planning" | "production" | "editing" | "review" | "delivered" | "done";
export interface Pkg { id: string; name: string; price: number; description: string }
export interface JadedSettings {
  business: { name: string; email: string; phone: string; location: string; signer: string };
  taxLabel: string; taxRate: number; depositPct: number; packages: Pkg[]; terms: string; coverSubject: string; coverBody: string;
  /** On invoices: how clients pay you, your tax number, and how many days they get. */
  howToPay: string; taxNumber: string; dueDays: number;
}
export interface Invoice {
  id: number; number: string; kind: "retainer" | "balance" | "full" | "custom"; clientId: number | null; clientName: string; clientEmail: string;
  issueDate: string; dueDate: string; paidAt: string | null; sentAt: string | null; sentTo: string | null; updatedAt: string; items: string[];
  totals: { subtotal: number; discount: number; tax: number; total: number; received: number; due: number };
  state: "draft" | "sent" | "overdue" | "paid"; sent: boolean; cover: { subject: string; body: string }; problems: string[];
}
export interface BudgetLine { id: number; kind: "income" | "expense" | "saving"; name: string; amount: number }
export interface GoalMonth { month: string; planned: number; amount: number }
export type GoalStatus = "reached" | "done" | "partial" | "on_track" | "short" | "unknown";
export interface Goal {
  id: number; name: string; target: number; saved: number; due: string | null;
  month: string; totalSaved: number; remaining: number; remainingAtStart: number; pct: number;
  plan: number; monthsLeft: number | null; hasDate: boolean; overdue: boolean; allocated: number;
  status: GoalStatus; setAside: number | null; shortfall: number; finishBy: string | null; message: string;
  history: GoalMonth[]; realisticMonthly: number | null; followThrough: number | null;
}
export interface Upcoming { id: string; name: string; amount: number; date: string; days: number }
export type NoteKindName = "fact" | "preference" | "rule";
export interface Note { id: number; text: string; source: "you" | "chat"; kind: NoteKindName; createdAt: string; /** The last day it counts, if it has one. */ until?: string | null; over?: boolean }
export interface FixedItem { id: string; name: string; monthly: number; removable: boolean }
export interface Charge { id: number; name: string; amount: number; charged: string | null; posted: string | null; subscriptionId: string | null; note: string }
export interface Finance {
  income: number; fixed: number; planned: number; saving: number; left: number; savingsRate: number | null; hasIncome: boolean;
  fixedItems: FixedItem[]; unpricedCount: number; lines: BudgetLine[]; goals: Goal[]; charges: Charge[];
  goalsVerdict: "none" | "unknown" | "ok" | "short"; perDay: number; daysLeft: number; upcoming: Upcoming[]; upcomingTotal: number; month: string;
}
export type TxSource = "you" | "rule" | "bank" | "ai" | "unsorted";
export interface Tx { id: string; date: string; merchant: string; rawName: string; amount: number; category: string; source: TxSource; pending: boolean; account: string; accountVerb?: string }
export type AccountKind = "chequing" | "savings" | "credit" | "other";
export interface BankAccount {
  id: string; itemId: string; name: string; mask: string; type: string; tracked: boolean; institution: string;
  /** "Visa •••• 4821" */ label?: string; kind?: AccountKind;
  current?: number | null; available?: number | null; limit?: number | null; balanceAt?: string | null;
}
export interface BankItem { id: string; institution: string; lastSync: string | null; error: string | null; loading: boolean }
export interface Money {
  configured: boolean; env: "mock" | "sandbox" | "production";
  accounts: BankAccount[]; items: BankItem[];
  today: { date: string; spent: number; count: number };
  month: { key: string; spent: number; count: number; fixedSpent: number };
  categories: { category: string; amount: number; lineId: number | null; fixed: boolean }[];
  lines: { id: number; name: string; planned: number; spent: number }[];
  pace: { free: number; used: number; remaining: number; perDay: number } | null;
  days: { date: string; amount: number }[];
  recent: Tx[]; categoryList: string[];
}
export interface FileItem { id: number; name: string; kind: string; size: number; source: "opus" | "upload"; createdAt: string }
export type DayCounts = { date: string } & Record<Category, number>;

// ---- the financial outlook (amounts in cents, worked out by the agent) ----------------------------------------------------
export type OutlookStatus = "comfortable" | "stable" | "tightening" | "tight" | "at_risk";
export interface OutlookFlow {
  date: string; name: string; amount: number; kind: "subscription" | "bill" | "card-payment" | "savings" | "income" | "purchase";
  accountId: string | null; accountLabel: string | null; basis: string; committed: boolean; note?: string;
}
export interface OutlookHorizon { key: string; label: string; from: string; to: string; income: number; obligations: number; savings: number; everyday: number; endBalance: number; lowest: number; lowestDate: string }
export interface OutlookAccount { id: string; label: string; kind: AccountKind; balance: number | null; limit: number | null; availableCredit: number | null; asOf: string | null; nextPayment: OutlookFlow | null; projectedLow: number | null; projectedLowDate: string | null }
export interface OutlookData {
  available: true; today: string; status: OutlookStatus; label: string; headline: string; reasons: string[];
  confidence: "high" | "medium" | "low"; confidenceWhy: string[]; lastSync: string | null;
  cashNow: number; minBalance: number; minBalanceSet: boolean; safeToday: number;
  nextPay: { date: string; amount: number | null; balanceAfter: number; capacityAfter: number } | null;
  paydays?: { date: string; amount: number | null; accountLabel: string | null }[];
  low: { date: string; balance: number; belowMin: boolean };
  window: { start: string; end: string; capacity: number; why: string; now: boolean } | null;
  obligations: OutlookFlow[]; beforeNextPay: number; horizons: OutlookHorizon[]; accounts: OutlookAccount[];
  dailySpend: number; recommendation: string; impact: string | null;
  series: { date: string; expected: number; committed: number }[];
}
export type Outlook = OutlookData | { available: false; reason: string };
export interface OutlookSettings { minBalance: number | null; cards: Record<string, { dueDay: number | null; payFrom: string | null; amount: number | null }> }
export interface Simulation {
  ok: true; amount: number; date: string; account: string | null; onCredit: boolean;
  before: { status: OutlookStatus; low: number; lowDate: string; safe: number };
  after: { status: OutlookStatus; low: number; lowDate: string; safe: number };
  staysAboveMin: boolean; creditNote: string | null; betterDate: string | null; verdict: string; caveat: string;
  /** How it compares with what you set aside for goals. */
  goalNote?: string | null;
}
/** "What if my next pay is late?" */
export interface LatePay {
  ok: true; days: number; payDate: string; newDate: string;
  before: { status: OutlookStatus; low: number; lowDate: string }; after: { status: OutlookStatus; low: number; lowDate: string };
  atRisk: { date: string; name: string; amount: number }[]; staysAboveMin: boolean; verdict: string;
}
interface Paths { date: string; careful: number; expected: number; hopeful: number; saved: number }
export interface Trajectory { months: (Paths & { month: string })[]; marks: (Paths & { months: 3 | 6 | 12 })[]; basis: string; monthly: number }

// ---- what matters now, and what is coming (built once by the agent, used by the page, briefs, Ask and alerts) ---------------
export type Lane = "act" | "know" | "waiting";
export type Area = "money" | "calendar" | "mail" | "clients" | "work" | "system";
export interface Insight {
  id: string; lane: Lane; area: Area; title: string; detail: string; why: string; sources: string[];
  basis: "confirmed" | "estimated"; when: string | null; score: number; tab: string;
  ref: { type: "draft" | "approval" | "client" | "invoice" | "link"; id: string } | null; dismissable: boolean;
}
export interface PastInsight { id: string; title: string; lane: Lane; at: string }
export interface Attention { items: Insight[]; resolved: PastInsight[]; dismissed: PastInsight[] }
export type MomentKind = "event" | "payment" | "income" | "savings" | "reminder" | "client" | "deadline";
export interface Moment { id: string; date: string; time: string | null; end: string | null; kind: MomentKind; title: string; detail: string; amount: number | null; basis: "confirmed" | "estimated"; tab: string }

export type BriefKind = "morning" | "evening" | "weekly" | "monthly";
export interface BriefPrefs { morning: { on: boolean; time: string }; evening: { on: boolean; time: string }; weekly: { on: boolean; day: number; time: string }; monthly: { on: boolean; time: string } }
export type Trigger =
  | { type: "time"; every: "day" | "week" | "month"; at: string; day?: number }
  | { type: "payday" } | { type: "charge"; shop?: string; over?: number } | { type: "balance"; below: number }
  | { type: "mail"; from?: string; subject?: string } | { type: "event"; title: string; hoursBefore: number };
export type RuleAction = { type: "notify"; text: string } | { type: "brief"; kind: BriefKind };
export interface Rule { id: number; name: string; text: string; trigger: Trigger; action: RuleAction; enabled: boolean; lastFired: string | null; fired: number; next: string | null; error: string | null }

/** How the server is doing (GET /api/system). Asked for only while that page is open. */
export interface SystemHealth {
  at: string; uptimeSec: number; memory: { opusMb: number; heapMb: number; serverFreeMb: number; serverTotalMb: number }; load: number; lagMs: number;
  api: { answers: number; medianMs: number | null; slowMs: number | null };
  disk: { databaseMb: number; backupsMb: number; filesMb: number; freeMb: number | null; totalMb: number | null };
  rows: { transactions: number; mail: number; activity: number; notifications: number };
  jobs: { name: string; label: string; everyMin: number; running: boolean; runs: number; failures: number; failing: number; lastStart: string | null; lastOk: string | null; lastMs: number | null; lastError: string | null; next: string | null }[];
}
export type GoogleStatus = "not-set-up" | "connected" | "unavailable" | "reconnect" | "missing-scope";
export interface Integrations { google: { status: GoogleStatus; label: string; detail: string; since: string | null; lastOk: string | null } }

export interface State {
  now: string;
  mode: "live" | "demo";
  user: string;
  /** The Gmail address Opus reads. Missing on an older agent. */
  mailbox?: string | null;
  spend: { monthUsd: number; targetUsd: number; alertUsd: number; level: Level };
  today: Record<Category, number>;
  week: DayCounts[];
  drafts: Draft[];
  /** Senders Opus will not write reply drafts for, and why. You can undo any of them. */
  senders: LearnedSender[];
  subscriptions: Sub[];
  approvals: Approval[];
  clients: Client[];
  invoices: Invoice[];
  finance: Finance;
  money: Money;
  pay: Pay;
  work: Work;
  reminders: { id: number; text: string; dueAt: string }[];
  /** Parts of Opus where a change you ask for is made at once instead of waiting for your tap. */
  autoApply: Record<"hours" | "budget" | "reminders" | "calendar" | "clients" | "settings", boolean>;
  /** The look you asked for in chat, and when. Null when you never did. Missing in the demo. */
  theme?: { theme: "light" | "dark" | "system"; at: string } | null;
  /** Where your money is heading. Missing on an agent older than this dashboard. */
  outlook?: Outlook;
  outlookSettings?: OutlookSettings;
  integrations?: Integrations;
  models: { fast: string; strong: string; totalUsd: number; jobs: { job: string; label: string; tier: "fast" | "strong"; model: string; changed: boolean; calls: number; avgMs: number | null; slowestMs: number | null; inTokens: number; outTokens: number; costUsd: number }[] };
  briefs: { id: number; kind: BriefKind; ts: string; title: string; text: string }[];
  briefPrefs: BriefPrefs;
  /** One list of what needs you, what is worth knowing and what you are waiting for. */
  attention: Attention;
  /** Appointments, payments, pay, savings, reminders and deadlines for the next 30 days, in order. */
  timeline: Moment[];
  trajectory: Trajectory | null;
  rules: Rule[];
  notesPaused: NoteKindName[];
  calendar: { connected: boolean; host: string | null; synced: string | null; error: string | null };
  capture: { set: boolean; lastAt: string | null };
  files: FileItem[];
  notes: Note[];
  backup: { lastAt: string | null; count: number; folder: string };
  security: { passwordSet: boolean; sessions: number; lastLoginAt: string | null; encryption: "windows-dpapi" | "key-file" };
  jaded: JadedSettings;
  notifications: Notifications;
  alerts: Alert[];
  activity: Activity[];
}

export interface PayDay { date: string; passed: boolean; received: number | null }
export type Pay =
  | { configured: false; detected: { anchor: string; everyDays: number; amount: number | null } | null }
  | {
      configured: true;
      schedule: { anchor: string; everyDays: number; source: "you" | "detected" };
      amount: number | null; amountFixed: boolean;
      next: { date: string; days: number; today: boolean }; last: string;
      month: { key: string; count: number; dates: PayDay[]; expected: number | null; received: number; extra: boolean; stillToCome: number };
      late: string | null;
      outlook: { month: string; paydays: string[]; count: number; total: number | null; extra: boolean }[];
      extraMonth: { month: string; count: number; amount: number | null } | null;
      until: { days: number; billsBefore: { name: string; amount: number; date: string }[]; billsTotal: number; safe: number | null; perDay: number | null; tight: boolean } | null;
      monthEnd: { projectedLeft: number; onTrack: boolean; basis: "pace" } | null;
    };

export interface WorkShift { id: number; date: string; from: string; to: string | null; hours: number; edited: boolean; source: string }
export type StubVerdict = "match" | "under" | "over" | "unchecked";
export interface WorkStub {
  id: string; payDate: string; period: { start: string; end: string; payday: string }; hours: number | null; gross: number; net: number;
  expectedHours: number; expectedGross: number | null; verdict: StubVerdict; summary: string; reasons: string[];
  deposit: { amount: number; date: string } | null; depositDiff: number | null;
}
/** Hours at work, what they should pay, and how your paystubs compared. Never holds the paystub password or the phone's key. */
export interface Work {
  place: string; rate: number | null; rateSource: "you" | "paystub" | null; otAfter: number | null; otMult: number;
  lagDays: number; lagSource: "you" | "paystub" | "assumed"; roundMin: 0 | 5 | 6 | 10 | 15; stubFrom: string;
  tracker: { set: boolean; user: string; lastEventAt: string | null };
  stubPassword: boolean; lastScan: string | null;
  open: { id: number; since: string; date: string; from: string } | null;
  pending: (WorkShift & { forgotten: boolean })[];
  recent: WorkShift[];
  current: { period: { start: string; end: string; payday: string }; expected: { hours: number; regular: number; overtime: number; gross: number | null; shifts: number; pendingHours: number; pendingShifts: number }; estimatedNet: number | null } | null;
  netShare: number | null;
  /** Days that pay something other than your usual rate. Missing on an agent older than this dashboard. */
  days?: { date: string; pays: string; note: string }[];
  stubs: WorkStub[];
}

import { Suspense, useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Contract, Invoice, Draft, JadedSettings, State } from "./types";
import { act, ApiError, bankLinkToken, load, makeTrackerKey, openPdf, req, simulateLatePay, simulatePurchase } from "./api";
import type { OutlookActions } from "./components/FinancialOutlook";
import { rememberMailbox, useBackFromGmail } from "./gmail";
import { Approvals, Ask, Boundary, Budget, Clients, DraftDrawer, NotificationCentre, Settings, warmPages } from "./pages";
import { forgetLink, openPlaid, rememberLink, savedLink } from "./plaid";
import type { InvoiceActions } from "./components/Invoice";
import type { ClientActions, Edit } from "./views/Clients";
import { SignIn } from "./components/SignIn";
import { Icon } from "./components/Icons";
import { Today } from "./views/Today";
import type { SettingsView } from "./views/Settings";
import type { WorkActions } from "./views/Work";
import type { BudgetActions, MoneyView } from "./views/Budget";
import type { MoneyActions } from "./views/Spending";
import { Palette, type Command } from "./components/Palette";
import { Mark } from "./components/Mark";
import { InstallTip } from "./components/InstallTip";
import type { NoteActions } from "./components/NotificationCentre";
import { disablePush, enablePush, resync } from "./push";
import { useScrollLock } from "./scrollLock";
import { useKeyboard } from "./keyboard";
import { useUpdate } from "./update";
import { DEMO_BUILD, EMBED } from "./mode";
import { Opening, OpeningLight } from "./opening/Opening";
import { ago, calcTotals, money } from "./format";

type Theme = "system" | "light" | "dark";
const readTheme = (): Theme => { try { const t = localStorage.getItem("aide-theme"); return t === "light" || t === "dark" || t === "system" ? t : "dark"; } catch { return "dark"; } };
// The opening animation plays on every load, and again after you sign in.
/** The sample data. Only a copy with no agent ever downloads it. */
const sample = () => import("./demo");
const firstOpening = () => (EMBED ? null : "auto");
const MAC = /Mac|iPhone|iPad/.test(navigator.platform);

type Tab = "today" | "ask" | "budget" | "clients" | "approvals" | "activity";
const TABS: { id: Tab; label: string; icon: string }[] = [
  { id: "today", label: "Today", icon: "today" },
  { id: "ask", label: "Ask", icon: "ask" },
  { id: "budget", label: "Money", icon: "wallet" },
  { id: "clients", label: "Clients", icon: "clients" },
  { id: "approvals", label: "Approvals", icon: "approve" },
  { id: "activity", label: "Settings", icon: "settings" },
];
/** The four you use most sit under the thumb. The rest are under More. */
const PRIMARY: Tab[] = ["today", "ask", "budget", "clients"];
/** Older links and notifications say "subs". It is a view of Money now. */
const place = (t: string | null): { tab: Tab; money?: MoneyView } => (t === "subs" ? { tab: "budget", money: "subs" } : { tab: TABS.some((x) => x.id === t) ? (t as Tab) : "today" });

/** Home-screen shortcuts open a page directly: /?tab=ask */
const start = place(new URLSearchParams(location.search).get("tab"));

export default function App() {
  const [s, setS] = useState<State | null>(null);
  const [needAuth, setNeedAuth] = useState(false);
  const [settingUp, setSettingUp] = useState(false);
  const [tab, setTab] = useState<Tab>(start.tab);
  const [moneyView, setMoneyView] = useState<MoneyView>(start.money ?? "outlook");
  const [setView, setSetView] = useState<SettingsView>("automations");
  const [clientId, setClientId] = useState<number | null>(null);
  const [invoiceId, setInvoiceId] = useState<number | null>(null);
  const [testAmount, setTestAmount] = useState<string | undefined>();
  // The agent stopped answering. What is on screen stays, marked with when it was last right.
  const [offline, setOffline] = useState(false);
  /** Goes anywhere by name, including the older "subs". */
  const go = useCallback((t: string) => { const p = place(t); setTab(p.tab); if (p.tab === "budget") { setMoneyView(p.money ?? "outlook"); setTestAmount(undefined); } if (p.tab === "clients") { setClientId(null); setInvoiceId(null); } setMore(false); }, []);
  const [busy, setBusy] = useState<string | null>(null);
  const [toast, setToast] = useState("");
  const [theme, setTheme] = useState<Theme>(readTheme);
  const [palette, setPalette] = useState(false);
  const [more, setMore] = useState(false);
  const [draft, setDraft] = useState<Pick<Draft, "id"> | null>(null);
  // Always show the latest version of the open draft, so a countdown or an edit from another device is seen.
  const openDraft = draft ? s?.drafts.find((d) => d.id === draft.id) ?? null : null;
  const [query, setQuery] = useState("");
  const [seed, setSeed] = useState("");
  /** The opening animation: "auto" picks the whole film or the short one, "replay" is asked for from search. */
  const [opening, setOpening] = useState<"auto" | "replay" | null>(firstOpening);
  const [bell, setBell] = useState(false);
  useScrollLock(more);
  useKeyboard();
  const updated = useUpdate();

  // A new page starts at the top. Without this the window keeps the old page's scroll position: a short page opens
  // scrolled to nowhere, or a long one opens halfway down.
  const lastTab = useRef(tab);
  useLayoutEffect(() => {
    if (lastTab.current === tab) return;
    lastTab.current = tab;
    window.scrollTo(0, 0);
  }, [tab]);

  useEffect(() => {
    const el = document.documentElement;
    el.dataset.theme = theme;
    // The bar around the page on Android and desktop follows the page.
    const bar = () => document.querySelector('meta[name="theme-color"]')?.setAttribute("content", getComputedStyle(document.body).backgroundColor);
    bar();
    const device = window.matchMedia("(prefers-color-scheme: dark)");
    device.addEventListener("change", bar);
    try { localStorage.setItem("aide-theme", theme); } catch { /* ignore */ }
    return () => device.removeEventListener("change", bar);
  }, [theme]);
  // "Switch to light mode" said in chat reaches every device once. A theme you pick on a device afterwards stays.
  const said = s?.mode === "live" ? s.theme : undefined;
  useEffect(() => {
    if (said === undefined) return;
    try {
      const seen = localStorage.getItem("aide-theme-said") ?? "";
      if ((said?.at ?? "") === seen) return;
      if (!seen) localStorage.setItem("aide-theme-was", readTheme());
      const was = localStorage.getItem("aide-theme-was");
      setTheme(said ? said.theme : was === "light" || was === "system" ? was : "dark"); // taken back with Undo: as it was before
      localStorage.setItem("aide-theme-said", said?.at ?? "");
    } catch { if (said) setTheme(said.theme); }
  }, [said?.at, said === undefined]);
  const cycleTheme = () => setTheme((t) => (t === "system" ? "dark" : t === "dark" ? "light" : "system"));

  // A focused number box eats the mouse wheel (it changes the number instead of scrolling), which feels like the page froze.
  useEffect(() => {
    const f = (e: WheelEvent) => {
      const el = document.activeElement;
      if (el instanceof HTMLInputElement && el.type === "number" && e.target === el) el.blur();
    };
    window.addEventListener("wheel", f, { passive: true });
    return () => window.removeEventListener("wheel", f);
  }, []);

  // Keyboard: Ctrl/Cmd+K opens the palette. 1 to 6 switch pages when you are not typing.
  useEffect(() => {
    const f = (e: KeyboardEvent) => {
      if ((e.metaKey || e.ctrlKey) && e.key.toLowerCase() === "k") { e.preventDefault(); setPalette((p) => !p); return; }
      const el = e.target as HTMLElement;
      if (el.closest("input, textarea, select, [role=slider], [role=dialog]") || e.metaKey || e.ctrlKey || e.altKey) return;
      const n = Number(e.key);
      if (n >= 1 && n <= TABS.length) go(TABS[n - 1]!.id);
      if (e.key === "/") { e.preventDefault(); setPalette(true); }
    };
    window.addEventListener("keydown", f);
    return () => window.removeEventListener("keydown", f);
  }, []);

  const refresh = useCallback(async () => {
    const r = await load();
    if ("problem" in r) {
      setNeedAuth(r.problem === "auth");
      setOffline(r.problem === "offline");
      if (r.problem === "preview") { const d = (await sample()).demoState(); setS((prev) => prev ?? d); }
      return;
    }
    setNeedAuth(false); setOffline(false);
    setS((prev) => (prev && prev.mode === "demo" && r.state.mode === "demo" ? prev : r.state));
  }, []);
  useEffect(warmPages, []);

  useEffect(() => {
    refresh();
    // Nobody is looking at a hidden page, so it does not ask. It catches up the moment it is shown again (below).
    const t = setInterval(() => { if (document.visibilityState === "visible") void refresh(); }, 30_000);
    return () => clearInterval(t);
  }, [refresh]);

  // iPhones freeze a home-screen app's timers while it is in the background, so catch up the moment it is opened again.
  useEffect(() => {
    const back = () => { if (document.visibilityState === "visible") void refresh(); };
    document.addEventListener("visibilitychange", back);
    window.addEventListener("pageshow", back);
    return () => { document.removeEventListener("visibilitychange", back); window.removeEventListener("pageshow", back); };
  }, [refresh]);

  // Tapping a push notification while Opus is already open sends it here, so it jumps to the right page.
  useEffect(() => {
    if (!("serviceWorker" in navigator)) return;
    const f = (e: MessageEvent) => {
      if (e.data?.type !== "opus-open-tab") return;
      if (typeof e.data.tab === "string") go(e.data.tab);
      void refresh();
    };
    navigator.serviceWorker.addEventListener("message", f);
    return () => navigator.serviceWorker.removeEventListener("message", f);
  }, [refresh, go]);

  // The number on the home-screen icon. Cleared when everything is read.
  const unread = s?.notifications?.unread ?? 0;
  useEffect(() => {
    const nav = navigator as Navigator & { setAppBadge?: (n: number) => Promise<void>; clearAppBadge?: () => Promise<void> };
    if (DEMO_BUILD || !nav.setAppBadge) return;
    void (unread > 0 ? nav.setAppBadge(unread) : nav.clearAppBadge?.())?.catch(() => {});
  }, [unread]);

  // If this phone's push address changed since last time, tell Opus once so alerts keep arriving.
  const live = s?.mode === "live" && !needAuth;
  useEffect(() => { if (live) void resync().then((n) => { if (n) setS(n); }).catch(() => {}); }, [live]);

  const say = (m: string) => { setToast(m); setTimeout(() => setToast(""), 3200); };
  rememberMailbox(s?.mailbox);
  useBackFromGmail(live, setS, say);

  /** Runs on the agent when live. In the demo it just updates what you see. */
  const run = async (key: string, path: string, local: (p: State) => State, msg: string) => {
    if (!s) return;
    setBusy(key);
    try {
      if (s.mode === "demo") setS(local(s));
      else setS(await act(path));
      say(msg);
    } catch { say("That didn't work. Try again."); }
    finally { setBusy(null); }
  };

  /** Like run(), but shows the agent's own error message and reports success. */
  const exec = async (key: string, live: () => Promise<State>, local: (p: State) => State, msg: string): Promise<boolean> => {
    if (!s) return false;
    setBusy(key);
    try {
      setS(s.mode === "demo" ? local(s) : await live());
      if (msg) say(msg);
      return true;
    } catch (e) {
      say(e instanceof ApiError || e instanceof Error ? e.message : "That didn't work. Try again.");
      return false;
    } finally { setBusy(null); }
  };

  /** Opens Plaid's window. After you finish (or come back from your bank's own page) Opus saves the link. */
  const runLink = async (token: string, itemId: string | null, receivedRedirectUri?: string) => {
    await openPlaid({
      token, receivedRedirectUri,
      onSuccess: (publicToken, institution) => {
        forgetLink();
        if (itemId) void exec("bank", () => req("POST", "bank/sync"), (p) => p, "Signed in again");
        else void exec("bank", () => req("POST", "bank/exchange", { publicToken, institution }), (p) => p, "Linked. Opus is loading your history, which can take a minute.");
      },
      onExit: (err) => { forgetLink(); if (err) say(err); },
    });
  };
  const bankLink = async (itemId?: string) => {
    if (s?.mode === "demo") { say("Linking needs the live agent (npm run serve)."); return; }
    setBusy("bank");
    try {
      const t = await bankLinkToken(itemId);
      if (t.mock) { await exec("bank", () => req("POST", "bank/demo"), (p) => p, "Demo bank linked"); return; }
      rememberLink(t.linkToken, itemId ?? null);
      await runLink(t.linkToken, itemId ?? null);
    } catch (e) { say(e instanceof Error ? e.message : "Could not start linking."); }
    finally { setBusy((b) => (b === "bank" ? null : b)); }
  };

  // Some banks send you to their own site to sign in, then back here with ?oauth_state_id=...
  const [resumed, setResumed] = useState(false);
  useEffect(() => {
    if (resumed || !s || s.mode !== "live" || needAuth) return;
    setResumed(true);
    if (!new URLSearchParams(window.location.search).has("oauth_state_id")) return;
    const saved = savedLink();
    setTab("budget"); setMoneyView("spending");
    if (!saved) { say("That bank sign-in expired. Press Link again."); return; }
    const here = window.location.href;
    window.history.replaceState(null, "", window.location.pathname);
    void runLink(saved.token, saved.itemId, here);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [s, needAuth, resumed]);

  if (needAuth) return <SignIn onDone={refresh} />;
  if (!s) return offline
    ? <div className="boot"><div className="stuck"><Mark size={64} /><h1>Can't reach Opus</h1><p>Your phone or computer can't get to the server. Check that Tailscale is on and the server is running. This page keeps trying.</p><button className="btn primary" onClick={() => void refresh()}>Try again</button></div></div>
    : opening ? <OpeningLight /> : <div className="boot"><div className="spinner" /></div>;
  if (settingUp) return <SignIn onDone={() => { setSettingUp(false); refresh(); }} onCancel={() => setSettingUp(false)} />;

  const pending = s.approvals.filter((a) => a.status === "pending").length;
  const needsYou = s.attention.items.filter((i) => i.lane === "act").length;
  const badges: Partial<Record<Tab, number>> = { today: needsYou, approvals: pending };

  const decide = (id: string, action: "approve" | "dismiss") =>
    run(id, `approvals/${id}/${action}`, (p) => ({
      ...p, attention: { ...p.attention, items: p.attention.items.filter((i) => i.ref?.id !== id) },
      approvals: p.approvals.map((a) => a.id === id ? { ...a, status: action === "approve" ? "approved" : "dismissed", result: action === "approve" ? "Prepared. (Demo)" : null } : a),
    }), action === "approve" ? "Preparing it now" : "Dismissed");

  /** Put a "not now" back in the queue. Uses exec() so a refusal (already queued) shows the agent's own message. */
  const undo = (id: string) =>
    exec(id, () => act(`approvals/${id}/undo`), (p) => ({
      ...p,
      approvals: p.approvals.map((a) => a.id === id && a.status === "dismissed" ? { ...a, status: "pending", result: null } : a),
    }), "Put back in the queue");

  /** Take back something Opus did straight away, or that you approved. The agent refuses if it was changed since. */
  const revert = (id: string) =>
    exec(id, () => act(`approvals/${id}/revert`), (p) => p, "Undone");

  const keep = (id: string) =>
    run(id, `subscriptions/${id}/keep`, (p) => ({ ...p, subscriptions: p.subscriptions.map((x) => x.id === id ? { ...x, verdict: "keep", userDecided: true } : x) }), "Marked as keep");

  const prepare = (id: string) =>
    run(id, `subscriptions/${id}/prepare`, (p) => {
      const sub = p.subscriptions.find((x) => x.id === id);
      return { ...p, approvals: [{ id: `ap-${id}-${Date.now()}`, kind: "cancel", title: `Prepare cancellation: ${sub?.name}`, reason: "You asked for this.", subscriptionId: id, createdAt: p.now, status: "pending" }, ...p.approvals] };
    }, "Added to your approval queue");

  const dismissInsight = (id: string) =>
    exec(id, () => req("POST", "attention/dismiss", { id }), (p) => {
      const i = p.attention.items.find((x) => x.id === id);
      return i ? { ...p, attention: { ...p.attention, items: p.attention.items.filter((x) => x.id !== id), dismissed: [{ id, title: i.title, lane: i.lane, at: p.now }, ...p.attention.dismissed] } } : p;
    }, "Dismissed. It comes back only if something about it changes.");
  const restoreInsight = async (id: string) => {
    const back = s.mode === "demo" ? (await sample()).demoState().attention.items.find((x) => x.id === id) : undefined;
    return exec(id, () => req("POST", "attention/restore", { id }), (p) => {
      return { ...p, attention: { ...p.attention, items: back ? [...p.attention.items, back] : p.attention.items, dismissed: p.attention.dismissed.filter((x) => x.id !== id) } };
    }, "Back on your list");
  };
  const openClient = (id: number) => { setTab("clients"); setClientId(id); setInvoiceId(null); };
  const openInvoice = (id: number) => { setTab("clients"); setInvoiceId(id); };
  const testPurchase = (amount?: string) => { setTab("budget"); setMoneyView("outlook"); setTestAmount(amount ?? ""); };

  const runTriage = () => run("triage", "run/triage", (p) => p, "Inbox sorted");

  const mapContract = (p: State, id: number, fn: (c: Contract) => Contract): State => ({
    ...p, clients: p.clients.map((c) => (c.contract?.id === id ? { ...c, contract: fn(c.contract) } : c)),
  });
  const withTotals = (c: Contract): Contract => ({ ...c, totals: calcTotals(c.items, c.discount, c.taxRate, c.depositPct) });

  const clientActions: ClientActions = {
    busy,
    scan: () => { exec("scan", () => req("POST", "run/inquiries"), (p) => p, "Scan finished"); },
    saveContract: (id, edit: Edit) =>
      exec(`save${id}`, () => req("PUT", `contracts/${id}`, edit), (p) => mapContract(p, id, (c) => withTotals({ ...c, ...edit, updatedAt: new Date().toISOString(), problems: /\[CONFIRM/.test(edit.terms) ? ['Fill in the placeholder in the terms: [CONFIRM: …]'] : [] })), "Saved"),
    send: (c) =>
      exec(`send${c.id}`, () => req("POST", `contracts/${c.id}/send`, { approved: true, to: c.clientEmail, version: c.updatedAt }),
        (p) => ({ ...mapContract(p, c.id, (k) => ({ ...k, status: "sent", sentAt: p.now, sentTo: k.clientEmail })), clients: p.clients.map((x) => (x.contract?.id === c.id ? { ...x, stage: "sent", contract: { ...x.contract!, status: "sent", sentAt: p.now, sentTo: x.contract!.clientEmail } } : x)) }),
        "Contract sent. (Demo: nothing really went out.)"),
    startContract: (inquiryId, packageId) =>
      exec(`start${inquiryId}`, () => req("POST", `inquiries/${inquiryId}/contract`, { packageId }), (p) => p, "Contract created"),
    outcome: (inquiryId, outcome) => {
      exec(`out${inquiryId}`, () => req("POST", `inquiries/${inquiryId}/outcome`, { outcome }), (p) => ({ ...p, clients: p.clients.map((c) => (c.id === inquiryId ? { ...c, stage: outcome ?? (c.contract?.status === "sent" ? "sent" : c.contract ? "contract" : c.draft ? "replied" : "new") } : c)) }), outcome ? `Marked as ${outcome}` : "Reopened");
    },
    saveSettings: (next: JadedSettings) => exec("settings", () => req("PUT", "settings/jaded", next), (p) => ({ ...p, jaded: next }), "Pricing and terms saved"),
    remove: (inquiryId) =>
      exec(`del${inquiryId}`, () => req("POST", `inquiries/${inquiryId}/delete`, { confirmed: true }), (p) => ({ ...p, clients: p.clients.filter((c) => c.id !== inquiryId) }), "Client deleted"),
    progress: (inquiryId, b) => { void exec(`prog${inquiryId}`, () => req("PUT", `inquiries/${inquiryId}/progress`, b), (p) => ({ ...p, clients: p.clients.map((c) => (c.id === inquiryId ? { ...c, ...b } : c)) }), "Saved"); },
    pdf: (id) => { if (s.mode === "demo") say("PDF preview needs the live agent."); else openPdf(id).catch(() => say("Could not build the PDF.")); },
  };

  const mapInvoice = (id: number, fn: (v: Invoice) => Invoice) => (p: State): State => ({ ...p, invoices: p.invoices.map((v) => (v.id === id ? fn(v) : v)) });
  const invoiceActions: InvoiceActions = {
    busy,
    send: (v) => exec(`inv${v.id}`, () => req("POST", `invoices/${v.id}/send`, { approved: true, to: v.clientEmail, version: v.updatedAt }),
      (p) => mapInvoice(v.id, (x) => ({ ...x, sent: true, state: "sent", sentAt: p.now, sentTo: x.clientEmail }))(p), s.mode === "demo" ? "Marked as sent. This is the demo, so nothing went out." : "Invoice sent"),
    paid: (v, paid) => { void exec(`inv${v.id}`, () => req("POST", `invoices/${v.id}/paid`, { paid }),
      (p) => mapInvoice(v.id, (x) => ({ ...x, state: paid ? "paid" : x.sent ? "sent" : "draft", paidAt: paid ? p.now.slice(0, 10) : null, totals: { ...x.totals, received: paid ? x.totals.total : 0, due: paid ? 0 : x.totals.total } }))(p), paid ? "Marked as paid" : "Marked as not paid"); },
    remove: (v) => exec(`inv${v.id}`, () => req("POST", `invoices/${v.id}/delete`, { confirmed: true }), (p) => ({ ...p, invoices: p.invoices.filter((x) => x.id !== v.id) }), "Invoice deleted"),
    say: (words) => { setTab("ask"); setSeed(words); },
  };

  const demoNote = (p: State) => p;
  const fin = (key: string, path: string, method: "POST" | "PUT", body: unknown, msg: string) =>
    exec(key, () => req(method, path, body), demoNote, s.mode === "demo" ? "Saving needs the live agent (npm run serve)." : msg);
  const budgetActions: BudgetActions = {
    addLine: (kind, name, amount) => fin("bl", "budget/lines", "POST", { kind, name, amount }, "Added"),
    updateLine: (id, name, amount) => fin(`bl${id}`, `budget/lines/${id}`, "PUT", { name, amount }, "Saved"),
    removeLine: (id) => fin(`bl${id}`, `budget/lines/${id}/remove`, "POST", {}, "Removed"),
    addGoal: (g) => fin("bg", "budget/goals", "POST", g, "Goal added"),
    setAside: (id, amount) => fin(`bg${id}`, `budget/goals/${id}/setaside`, "POST", amount === undefined ? {} : { amount }, "Logged. It counts toward your goal."),
    undoSetAside: (id) => fin(`bg${id}`, `budget/goals/${id}/undo`, "POST", {}, "Undone"),
    updateGoal: (id, g) => fin(`bg${id}`, `budget/goals/${id}`, "PUT", g, "Saved"),
    removeGoal: (id) => fin(`bg${id}`, `budget/goals/${id}/remove`, "POST", {}, "Goal removed"),
    addBill: (name, amount, cycle) => fin("bb", "bills", "POST", { name, amount, cycle }, "Bill added"),
    removeBill: (id) => fin(`bb${id}`, `bills/${encodeURIComponent(id)}/remove`, "POST", {}, "Bill removed"),
    savePay: (b) => fin("pay", "pay", "POST", b, "Saved. Opus is using your pay."),
    clearPay: () => exec("pay", () => req("DELETE", "pay"), demoNote, s.mode === "demo" ? "Saving needs the live agent." : "Pay cleared"),
    ask: (q) => { setTab("ask"); setSeed(q); },
  };

  const outlookActions: OutlookActions = {
    simulate: async (b) => {
      if (s.mode === "demo") return s.outlook?.available ? (await sample()).demoSimulate(s.outlook, b) : null;
      try { return await simulatePurchase(b); }
      catch (e) { say(e instanceof Error ? e.message : "Could not test that purchase."); return null; }
    },
    simulateLate: async (days) => {
      if (s.mode === "demo") return s.outlook ? (await sample()).demoLate(s.outlook, days) : null;
      try { return await simulateLatePay(days); }
      catch (e) { say(e instanceof Error ? e.message : "Could not work that out."); return null; }
    },
    saveSettings: (b) => fin("outlook", "outlook/settings", "PUT", b, "Saved. The outlook uses it now."),
  };

  const needsLive = s.mode === "demo" ? "Saving needs the live agent (npm run serve)." : "";
  const workActions: WorkActions = {
    busy,
    saveSettings: (b) => exec("worksave", () => req("POST", "work/settings", b), demoNote, needsLive || "Saved"),
    makeKey: async () => {
      if (s.mode === "demo") { say(needsLive); return null; }
      setBusy("workkey");
      try { const r = await makeTrackerKey(); setS(r.state); return r.key; }
      catch (e) { say(e instanceof Error ? e.message : "That didn't work. Try again."); return null; }
      finally { setBusy(null); }
    },
    normalPay: (date) => exec(`pay${date}`, () => req("POST", "work/pay-day", { date, multiplier: 1 }), (p) => ({ ...p, work: { ...p.work, days: p.work.days?.filter((d) => d.date !== date) } }), "Back to your usual rate."),
    addShift: (b) => exec("workadd", () => req("POST", "work/shifts", b), demoNote, needsLive || "Shift added"),
    confirm: (id, b) => exec(`shift${id}`, () => req("POST", `work/shifts/${id}/confirm`, b ?? {}), (p) => ({ ...p, work: { ...p.work, pending: p.work.pending.filter((x) => x.id !== id) } }), "Confirmed. It counts toward your pay."),
    reject: (id) => exec(`shift${id}`, () => req("POST", `work/shifts/${id}/reject`, {}), (p) => ({ ...p, work: { ...p.work, pending: p.work.pending.filter((x) => x.id !== id) } }), "Left out of your pay."),
    setStubPassword: (password) => exec("workpw", () => req("POST", "work/stub-password", { password }), demoNote, needsLive || "Saved. Opus will look for paystubs."),
    clearStubPassword: () => exec("workpw", () => req("DELETE", "work/stub-password"), demoNote, needsLive || "Removed."),
    scan: () => exec("workscan", () => req("POST", "run/paystubs"), demoNote, needsLive || "Looked through your email."),
  };

  const moneyActions: MoneyActions = {
    link: bankLink,
    sync: () => exec("bank", () => req("POST", "bank/sync"), (p) => p, s.mode === "demo" ? "Needs the live agent." : "Checked for new purchases"),
    track: (id, tracked) => exec(`acc${id}`, () => req("POST", `bank/accounts/${encodeURIComponent(id)}/track`, { tracked }), (p) => p, tracked ? "Tracking again. Missing purchases are being filled in." : "No longer tracked"),
    disconnect: (id) => exec("bank", () => req("POST", `bank/items/${encodeURIComponent(id)}/disconnect`, { confirmed: true }), (p) => p, "Unlinked. Its saved transactions are deleted."),
    setCategory: (id, category, wholeVendor) => exec(`tx${id}`, () => req("POST", `transactions/${encodeURIComponent(id)}/category`, { category, wholeVendor }), (p) => p, s.mode === "demo" ? "Saving needs the live agent." : "Category changed"),
    busy,
    ask: (q) => { setTab("ask"); setSeed(q); },
  };
  const attentionActions = { openDraft: (id: number) => setDraft({ id }), openClient, openInvoice, go, decide, dismiss: (id: string) => { void dismissInsight(id); }, restore: (id: string) => { void restoreInsight(id); }, busy };
  const askOpus = (q: string) => { setTab("ask"); setSeed(q); };
  const noteActions: NoteActions = {
    busy,
    read: (ids) => { void exec("notes", () => req("POST", "notifications/read", ids ? { ids } : {}), (p) => ({ ...p, notifications: { ...p.notifications, unread: ids ? Math.max(0, p.notifications.unread - ids.length) : 0, items: p.notifications.items.map((i) => (!ids || ids.includes(i.id) ? { ...i, read: true } : i)) } }), ""); },
    clear: () => { void exec("notes", () => req("DELETE", "notifications"), (p) => ({ ...p, notifications: { ...p.notifications, unread: 0, items: [] } }), "Cleared"); },
    savePrefs: (prefs) => { void exec("notes", () => req("PUT", "notifications/prefs", prefs), (p) => ({ ...p, notifications: { ...p.notifications, prefs } }), ""); },
    enable: () => { void exec("push", () => enablePush(), (p) => p, "Alerts are on for this device."); },
    disable: () => { void exec("push", () => disablePush(), (p) => p, "Alerts are off for this device."); },
    shopRule: (id, rule) => { void exec("notes", () => req("POST", `notifications/${id}/shop`, { rule }), (p) => {
      const shop = p.notifications.items.find((i) => i.id === id)?.shop;
      if (!shop) return p;
      const rules = p.notifications.rules.filter((r) => r.key !== shop.key);
      return { ...p, notifications: { ...p.notifications, rules: rule === "clear" ? rules : [{ key: shop.key, label: shop.label, level: rule }, ...rules] } };
    }, rule === "never" ? "Got it. Opus won't alert you about that shop." : rule === "always" ? "Got it. Opus will always alert you about that shop." : "Opus will decide again."); },
    removeRule: (key) => { void exec("notes", () => req("POST", "notifications/rules/remove", { key }), (p) => ({ ...p, notifications: { ...p.notifications, rules: p.notifications.rules.filter((r) => r.key !== key) } }), "Removed"); },
    test: () => { void exec("test", () => req("POST", "push/test"), (p) => p, "Test sent. It should arrive in a few seconds."); },
  };
  const brief = (kind: "morning" | "evening" | "weekly" | "monthly") => { go("today"); void exec("brief", () => req("POST", "briefs/make", { kind }), demoNote, needsLive || "Written. It is on Today."); };
  const settings = (v: SettingsView) => () => { setTab("activity"); setSetView(v); setMore(false); };
  const commands: Command[] = [
    ...TABS.map((t, i) => ({ id: `go-${t.id}`, label: t.label, group: "Go to", icon: t.icon, hint: String(i + 1), run: () => go(t.id) })),
    ...([["spending", "Spending"], ["plan", "Budget plan and goals"], ["pay", "Pay and hours"], ["subs", "Subscriptions"]] as const).map(([v, label]) => ({ id: `m-${v}`, label, group: "Go to", icon: "wallet", run: () => { setTab("budget"); setMoneyView(v); } })),
    { id: "bell", label: `Notifications${unread ? ` (${unread} unread)` : ""}`, group: "Go to", icon: "bell", run: () => setBell(true) },
    { id: "s-auto", label: "Automations and briefs", group: "Go to", icon: "settings", run: settings("automations") },
    { id: "s-conn", label: "Connections and quick capture", group: "Go to", icon: "settings", run: settings("connections") },
    { id: "s-sys", label: "System health, models and backups", group: "Go to", icon: "settings", run: settings("system") },
    { id: "s-log", label: "Activity log", group: "Go to", icon: "activity", run: settings("log") },
    ...(s.outlook?.available ? [{ id: "test", label: "Test a purchase", group: "Do", icon: "wallet", run: () => testPurchase() }] : []),
    { id: "triage", label: "Sort new mail now", group: "Do", icon: "mail", run: runTriage },
    { id: "scan", label: "Look for client inquiries", group: "Do", icon: "clients", run: () => { go("clients"); clientActions.scan(); } },
    { id: "b-m", label: "Write the morning brief now", group: "Do", icon: "draft", run: () => brief("morning") },
    { id: "b-e", label: "Write the evening brief now", group: "Do", icon: "draft", run: () => brief("evening") },
    { id: "opening", label: "Play the opening again", group: "Do", icon: "sun", run: () => setOpening("replay") },
    { id: "backup", label: "Back up now", group: "Do", icon: "shield", run: () => { void exec("backup", () => req("POST", "backup"), demoNote, needsLive || "Backed up"); } },
    { id: "theme", label: `Theme: ${theme === "system" ? "match the device (switch to dark)" : theme === "dark" ? "dark (switch to light)" : "light (switch to match the device)"}`, group: "Do", icon: theme === "light" ? "sun" : "moon", run: cycleTheme },
    ...s.attention.items.map((i) => ({ id: `in-${i.id}`, label: i.title, group: "On your list", icon: "alert", run: () => (i.ref?.type === "draft" ? setDraft({ id: Number(i.ref.id) }) : i.ref?.type === "invoice" ? openInvoice(Number(i.ref.id)) : i.ref?.type === "client" ? openClient(Number(i.ref.id)) : go(i.tab)) })),
    ...s.invoices.map((v) => ({ id: `inv-${v.id}`, label: `${v.number} ${v.clientName}`, group: "Invoices", icon: "file", run: () => openInvoice(v.id) })),
    ...s.clients.map((c) => ({ id: `cl-${c.id}`, label: c.name || c.email, group: "Clients", icon: "clients", run: () => openClient(c.id) })),
    ...s.subscriptions.map((x) => ({ id: `sub-${x.id}`, label: x.name, group: "Subscriptions", icon: "subs", hint: x.amount != null ? money(x.amount) : undefined, run: () => { setQuery(x.name); go("subs"); } })),
    ...s.drafts.map((d) => ({ id: `dr-${d.id}`, label: d.subject || "Draft", group: "Drafts", icon: "draft", run: () => setDraft({ id: d.id }) })),
  ];
  /** Plain requests the page answers from its own numbers, straight away and for free. */
  const understand = (q: string): Command[] => {
    if (!s.outlook?.available) return [];
    const buy = /^(?:test|try|buy|afford|spend|can i (?:afford|spend|buy))\b[^\d]*\$?\s*(\d[\d,]*(?:\.\d{1,2})?)/i.exec(q) ?? /^\$\s*(\d[\d,]*(?:\.\d{1,2})?)$/.exec(q);
    if (buy) { const n = buy[1]!.replace(/,/g, ""); return [{ id: "own-buy", label: `Test a ${money(Number(n), n.includes(".") ? 2 : 0)} purchase against your outlook`, group: "Answer now", icon: "wallet", run: () => testPurchase(n) }]; }
    return [];
  };

  const status = s.mode === "demo" ? "Sample data" : offline ? `Not reachable since ${ago(s.now, new Date().toISOString())}` : "Connected";
  return (
    <div className="shell">
      {opening && <Opening key={opening} replay={opening === "replay"} onDone={() => setOpening(null)} />}
      <aside className="nav">
        <div className="brand"><Mark size={36} />Opus</div>
        <nav>
          {TABS.map((t) => (
            <button key={t.id} className={tab === t.id ? "nav-item on" : "nav-item"} aria-current={tab === t.id ? "page" : undefined} onClick={() => go(t.id)}>
              <Icon name={t.icon} />
              <span>{t.label}</span>
              {!!badges[t.id] && <b className="badge">{badges[t.id]}<span className="sr-only"> waiting</span></b>}
            </button>
          ))}
        </nav>
        <div className="side-tools">
          <button onClick={() => setBell(true)} className="kbtn" aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}><Icon name="bell" size={15} />Notifications{unread > 0 && <b className="badge">{unread}</b>}</button>
          <button onClick={() => setPalette(true)} className="kbtn"><Icon name="search" size={15} />Search <kbd>{MAC ? "⌘K" : "Ctrl K"}</kbd></button>
          <button onClick={cycleTheme} className="kbtn" aria-label="Change theme"><Icon name={theme === "light" ? "sun" : "moon"} size={15} />Theme: {theme}</button>
        </div>
        <div className={`mode ${s.mode}`}>
          <i />{status}
        </div>
      </aside>

      <main>
        <div className="topbar">
          <div className="brand"><Mark size={36} />Opus</div>
          <div><button className="icon-btn" onClick={() => setPalette(true)} aria-label="Search"><Icon name="search" /></button><button className="icon-btn bell-btn" onClick={() => setBell(true)} aria-label={`Notifications${unread ? `, ${unread} unread` : ""}`}><Icon name="bell" />{unread > 0 && <b className="badge">{unread}</b>}</button></div>
        </div>
        {!EMBED && tab === "today" && <InstallTip />}
        {s.mode === "live" && !s.security.passwordSet && (
          <div className="banner warn">
            <span>Opus has no password yet, so anyone who can reach this page can use it.</span>
            <button className="btn small" onClick={() => setSettingUp(true)}>Set a password</button>
          </div>
        )}
        {updated && <div className="banner offline" role="status"><span>Opus was updated. Load the new version when you are ready.</span><button className="btn small" onClick={() => location.reload()}>Load it</button></div>}
        {offline && s.mode === "live" && (
          <div className="banner offline" role="status"><span>Opus isn't answering. This is what it knew {ago(s.now, new Date().toISOString())}, and changes won't save.</span><button className="btn small" onClick={() => void refresh()}>Try again</button></div>
        )}
        {s.mode === "demo" && (
          DEMO_BUILD
            ? <div className="banner demo-banner">Demo with sample data. Nothing here is real, and nothing you do is saved or sent.</div>
            : <div className="banner">Sample data. This copy isn't connected to your agent, so nothing here is real, saved or sent.</div>
        )}
        <Boundary at={tab}>
          <Suspense fallback={<div className="page-wait" aria-label="Loading"><div className="spinner" /></div>}>
            {tab === "today" && <Today s={s} a={attentionActions} testPurchase={() => testPurchase()} runTriage={runTriage} sorting={busy === "triage"} cancelReminder={(id) => run(`rem${id}`, `reminders/${id}/cancel`, (p) => ({ ...p, reminders: p.reminders.filter((x) => x.id !== id), timeline: p.timeline.filter((x) => x.id !== `reminder:${id}`) }), "Reminder cancelled")} />}
            {tab === "clients" && <Clients s={s} a={clientActions} openDraft={(id) => setDraft({ id })} openId={clientId} setOpenId={setClientId} inv={invoiceActions} invoiceId={invoiceId} setInvoiceId={setInvoiceId} />}
            {tab === "ask" && <Ask s={s} onState={setS} seed={seed} clearSeed={() => setSeed("")} openDraft={(id) => setDraft({ id })} openInvoice={openInvoice} />}
            {tab === "budget" && <Budget key={testAmount === undefined ? "money" : `test${testAmount}`} s={s} o={outlookActions} a={budgetActions} m={moneyActions} w={workActions} view={moneyView} setView={setMoneyView} amount={testAmount}
              subs={{ keep, prepare, query, setQuery, busy, setAccount: (id, accountId) => { void fin(`acct${id}`, `subscriptions/${encodeURIComponent(id)}/account`, "PUT", { accountId }, "Saved. The outlook uses it now."); } }} />}
            {tab === "approvals" && <Approvals s={s} decide={decide} undo={undo} revert={revert} busy={busy} />}
            {tab === "activity" && <Settings s={s} onState={setS} onSignedOut={refresh} view={setView} setView={setSetView} theme={theme} setTheme={setTheme} />}
          </Suspense>
        </Boundary>
      </main>

      <nav className="tabbar" aria-label="Main">
        {TABS.filter((t) => PRIMARY.includes(t.id)).map((t) => (
          <button key={t.id} className={tab === t.id ? "on" : ""} aria-current={tab === t.id ? "page" : undefined} onClick={() => go(t.id)}>
            <Icon name={t.icon} size={24} />
            <span>{t.label}</span>
            {!!badges[t.id] && <b className="badge">{badges[t.id]}<span className="sr-only"> waiting</span></b>}
          </button>
        ))}
        <button className={!PRIMARY.includes(tab) || more ? "on" : ""} onClick={() => setMore((m) => !m)} aria-expanded={more} aria-haspopup="menu">
          <Icon name="more" size={24} />
          <span>More</span>
        </button>
      </nav>

      {more && (
        <div className="sheet-scrim" onClick={() => setMore(false)}>
          <div className="sheet" role="menu" aria-label="More" onClick={(e) => e.stopPropagation()}>
            {TABS.filter((t) => !PRIMARY.includes(t.id)).map((t) => (
              <button key={t.id} role="menuitem" className={tab === t.id ? "sheet-item on" : "sheet-item"} onClick={() => go(t.id)}>
                <Icon name={t.icon} size={22} /><span>{t.label}</span>{!!badges[t.id] && <b className="badge">{badges[t.id]}</b>}
              </button>
            ))}
            <div className="sheet-sep" />
            <button role="menuitem" className="sheet-item" onClick={() => { setMore(false); setBell(true); }}><Icon name="bell" size={22} /><span>Notifications</span>{unread > 0 && <b className="badge">{unread}</b>}</button>
            <button role="menuitem" className="sheet-item" onClick={() => { setMore(false); setPalette(true); }}><Icon name="search" size={22} /><span>Search</span></button>
            <button role="menuitem" className="sheet-item" onClick={() => { void refresh(); setMore(false); }}><Icon name="refresh" size={22} /><span>Refresh</span></button>
            <button role="menuitem" className="sheet-item" onClick={cycleTheme}><Icon name={theme === "light" ? "sun" : "moon"} size={22} /><span>Theme: {theme}</span></button>
            <div className={`sheet-mode ${s.mode}`}><i />{status}</div>
          </div>
        </div>
      )}

      <Suspense fallback={null}>
        {bell && <NotificationCentre s={s} a={noteActions} go={go} onClose={() => setBell(false)} />}
        {openDraft && <DraftDrawer draft={openDraft} now={s.now} demo={s.mode === "demo"} say={say} onClose={() => setDraft(null)} onState={setS} refresh={refresh} />}
      </Suspense>
      {palette && <Palette commands={commands} understand={understand} onClose={() => setPalette(false)} onAsk={askOpus} />}

      <div className={toast ? "toast show" : "toast"} role="status">{toast}</div>
    </div>
  );
}

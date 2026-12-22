import { Component, lazy, type ComponentType, type ReactNode } from "react";

/**
 * Pages load when they are first needed, so opening Opus only downloads Today. The rest are fetched quietly once the
 * first page is up, which also means they are there if the connection drops.
 */
const KEY = "opus-reloaded-at";
function page<P>(get: () => Promise<{ default: ComponentType<P> }>) {
  return lazy(() => get().catch((e: unknown) => {
    // After an update the old page's files are gone. One reload gets the new ones; the time check stops it from looping.
    let last = 0;
    try { last = Number(sessionStorage.getItem(KEY)); sessionStorage.setItem(KEY, String(Date.now())); } catch { last = Date.now(); }
    if (navigator.onLine && Date.now() - last > 60_000) { location.reload(); return new Promise<never>(() => {}); }
    throw e;
  }));
}

const clients = () => import("./views/Clients").then((m) => ({ default: m.Clients }));
const ask = () => import("./views/Ask").then((m) => ({ default: m.Ask }));
const budget = () => import("./views/Budget").then((m) => ({ default: m.Budget }));
const approvals = () => import("./views/Approvals").then((m) => ({ default: m.Approvals }));
const settings = () => import("./views/Settings").then((m) => ({ default: m.Settings }));
const notes = () => import("./components/NotificationCentre").then((m) => ({ default: m.NotificationCentre }));
const draft = () => import("./components/Drawer").then((m) => ({ default: m.DraftDrawer }));

export const Clients = page(clients), Ask = page(ask), Budget = page(budget), Approvals = page(approvals), Settings = page(settings), NotificationCentre = page(notes), DraftDrawer = page(draft);

export function warmPages() {
  const all = [ask, budget, draft, notes, clients, approvals, settings];
  const next = () => { const f = all.shift(); if (f) void f().catch(() => undefined).then(() => setTimeout(next, 60)); };
  setTimeout(next, 1500);
}

/** One broken page must not blank the whole app: say so, and keep the menu working. */
export class Boundary extends Component<{ children: ReactNode; at: string }, { failed: string | null }> {
  state = { failed: null as string | null };
  static getDerivedStateFromError() { return { failed: "x" }; }
  componentDidUpdate(prev: { at: string }) { if (prev.at !== this.props.at && this.state.failed) this.setState({ failed: null }); }
  render() {
    if (!this.state.failed) return this.props.children;
    return <div className="stuck" role="alert"><h1>This page didn't load</h1><p>The rest of Opus still works. It may just need a refresh.</p><button className="btn primary" onClick={() => location.reload()}>Refresh</button></div>;
  }
}

import type { LatePay, Simulation, State, SystemHealth } from "./types";
import { DEMO_BUILD } from "./mode";

const TOKEN_KEY = "aide-token";

/** The only way this file talks to the network. In the public demo build it always refuses, so the demo cannot reach any server. */
const netFetch: typeof fetch = DEMO_BUILD ? () => Promise.reject(new Error("This is a demo, so nothing is sent anywhere.")) : (...a) => fetch(...a);
const token = () => { try { return localStorage.getItem(TOKEN_KEY) ?? ""; } catch { return ""; } };
export const clearToken = () => { try { localStorage.removeItem(TOKEN_KEY); } catch { /* ignore */ } };
export const saveToken = (t: string) => { try { localStorage.setItem(TOKEN_KEY, t); } catch { /* private mode */ } };

async function call(path: string, method = "GET"): Promise<State> {
  const t = token();
  const res = await netFetch(path, { method, headers: t ? { authorization: `Bearer ${t}` } : {} });
  if (res.status === 401) throw new Error("auth");
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  return (await res.json()) as State;
}

// The page asks "anything new?" every 30 seconds. The agent answers with a tag, and an empty 304 while nothing has changed.
let last: { tag: string; state: State } | null = null;
const zone = () => { try { return Intl.DateTimeFormat().resolvedOptions().timeZone; } catch { return ""; } };

/**
 * auth: sign in first. offline: the agent did not answer, so keep showing what you had. preview: there is no agent at this
 * address at all (a static copy of the page), so show the sample.
 */
export type LoadResult = { state: State } | { problem: "auth" | "offline" | "preview" };
export async function load(): Promise<LoadResult> {
  if (DEMO_BUILD) return { state: (await import("./demo")).demoState() };
  const t = token(), z = zone();
  try {
    const res = await netFetch(`/api/state${z ? `?tz=${encodeURIComponent(z)}` : ""}`, { headers: { ...(t ? { authorization: `Bearer ${t}` } : {}), ...(last ? { "if-none-match": last.tag } : {}) } });
    if (res.status === 401) { last = null; return { problem: "auth" }; }
    if (res.status === 304 && last) return { state: { ...last.state, now: new Date().toISOString() } };
    if (!res.ok) return { problem: !last && import.meta.env.DEV ? "preview" : "offline" };
    if (!(res.headers.get("content-type") ?? "").includes("json")) return { problem: "preview" }; // a static copy answers with index.html
    const state = (await res.json()) as State;
    const tag = res.headers.get("etag");
    last = tag ? { tag, state } : null;
    return { state };
  } catch { return { problem: !last && !location.protocol.startsWith("http") ? "preview" : "offline" }; }
}

export class ApiError extends Error {
  constructor(message: string, public problems: string[] = []) { super(message); }
}

/** JSON request that returns fresh state. Errors carry the agent's message. */
export async function req(method: "POST" | "PUT" | "DELETE", path: string, body?: unknown): Promise<State> {
  const t = token();
  const res = await netFetch(`/api/${path}`, {
    method,
    headers: { "content-type": "application/json", ...(t ? { authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify(body ?? {}),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new ApiError((data as { error?: string }).error ?? `HTTP ${res.status}`, (data as { problems?: string[] }).problems);
  return data as State;
}

/** Tests a purchase against the outlook. Returns the agent's answer, not state: nothing is saved. */
export const simulatePurchase = async (b: { amount: number; date: string; accountId: string }) => (await post("/api/outlook/simulate", b)) as unknown as Simulation;

/** "What if my next pay is late?" Also only a calculation: nothing is saved. */
export const simulateLatePay = async (days: number) => (await post("/api/outlook/late-pay", { days })) as unknown as LatePay;

/** How the server is doing. Read only while the System page is open. */
export async function systemHealth(): Promise<SystemHealth> {
  const t = token();
  const res = await netFetch("/api/system", { headers: t ? { authorization: `Bearer ${t}` } : {} });
  if (!res.ok) throw new ApiError(`HTTP ${res.status}`);
  return (await res.json()) as SystemHealth;
}

/** Opens the contract PDF the agent builds, in a new tab. */
export async function openPdf(id: number) {
  const t = token();
  const res = await netFetch(`/api/contracts/${id}/pdf`, { headers: t ? { authorization: `Bearer ${t}` } : {} });
  if (!res.ok) throw new ApiError("Could not build the PDF.");
  window.open(URL.createObjectURL(await res.blob()), "_blank");
}

/** An invoice as the client will see it: the PDF, or a picture of its first page. */
export async function invoiceFile(id: number, what: "pdf" | "picture"): Promise<Blob> {
  const t = token();
  const res = await netFetch(`/api/invoices/${id}/${what}`, { headers: t ? { authorization: `Bearer ${t}` } : {} });
  if (!res.ok) throw new ApiError("Could not draw the invoice.");
  return res.blob();
}

/** Sends a decision. In demo mode (no agent) the caller applies it locally instead. */
export const act = (path: string) => call(`/api/${path}`, "POST");

export interface PasswordRequest { threadId: string; number: number; filename: string; subject: string }
export interface AskChange { id: string; kind: string; preview: string; state: "done" | "waiting" | "undone" | "dismissed"; result: string | null; undoable: boolean }
export interface AskReply { changes?: AskChange[]; passwordRequests?: PasswordRequest[]; documents?: { id: number; name: string; kind: string; size: number }[]; reply: string; drafts: { id: number; subject: string; viewUrl: string | null; to: string; kind: string }[]; steps?: string[]; costUsd: number; state?: State }

export async function ask(message: string, history: { role: "user" | "assistant"; content: string }[]): Promise<AskReply> {
  const t = token();
  const res = await netFetch("/api/ask", {
    method: "POST",
    headers: { "content-type": "application/json", ...(t ? { authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify({ message, history }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
  return data as AskReply;
}

/** Sends the password straight to the agent. It is never put in the chat, and the model never sees it. */
export async function unlockAttachment(threadId: string, number: number, password: string, reuse = false): Promise<void> {
  const t = token();
  const res = await netFetch("/api/attachments/unlock", {
    method: "POST",
    headers: { "content-type": "application/json", ...(t ? { authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify({ threadId, number, password, reuse }),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((data as { error?: string }).error ?? `HTTP ${res.status}`);
}

/** Attaches a file to the chat. Returns its id, which the message mentions so Opus can read it. */
export async function uploadFile(file: File): Promise<{ id: number; name: string; state: State }> {
  const t = token();
  const data = await new Promise<string>((resolve, reject) => {
    const r = new FileReader();
    r.onload = () => resolve(String(r.result).split(",")[1] ?? "");
    r.onerror = () => reject(new Error("Could not read that file."));
    r.readAsDataURL(file);
  });
  const res = await netFetch("/api/files/upload", {
    method: "POST",
    headers: { "content-type": "application/json", ...(t ? { authorization: `Bearer ${t}` } : {}) },
    body: JSON.stringify({ name: file.name, data }),
  });
  const body = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error((body as { error?: string }).error ?? `HTTP ${res.status}`);
  return body as { id: number; name: string; state: State };
}

/** Downloads a file Opus made (or one you attached). */
export async function downloadFile(id: number, name: string) {
  const t = token();
  const res = await netFetch(`/api/files/${id}`, { headers: t ? { authorization: `Bearer ${t}` } : {} });
  if (!res.ok) throw new Error("That file is gone.");
  const url = URL.createObjectURL(await res.blob());
  const a = document.createElement("a");
  a.href = url; a.download = name; document.body.appendChild(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 10_000);
}

// ---- Sign-in ----------------------------------------------------------------------

async function post(path: string, body: unknown): Promise<Record<string, unknown>> {
  const t = token();
  const res = await netFetch(path, { method: "POST", headers: { "content-type": "application/json", ...(t ? { authorization: `Bearer ${t}` } : {}) }, body: JSON.stringify(body) });
  const data = (await res.json().catch(() => ({}))) as Record<string, unknown>;
  if (!res.ok) throw new ApiError(String(data.error ?? `HTTP ${res.status}`));
  return data;
}

export async function authStatus(): Promise<{ passwordSet: boolean; hasToken: boolean } | null> {
  try {
    const r = await netFetch("/api/auth/status");
    if (!r.ok || !(r.headers.get("content-type") ?? "").includes("json")) return null;
    return (await r.json()) as { passwordSet: boolean; hasToken: boolean };
  } catch { return null; }
}
export async function signIn(password: string) { saveToken(String((await post("/api/auth/login", { password })).token)); }
export async function firstPassword(accessToken: string, password: string) { saveToken(String((await post("/api/auth/setup", { token: accessToken, password })).token)); }
export async function signOut() { try { await post("/api/auth/logout", {}); } catch { /* already out */ } clearToken(); }
// ---- Notifications ------------------------------------------------------------------

/** The server's public push key (not secret). Sent as the applicationServerKey when this device subscribes. */
export async function pushKey(): Promise<string> {
  const t = token();
  const res = await netFetch("/api/push/key", { headers: t ? { authorization: `Bearer ${t}` } : {} });
  if (!res.ok) throw new ApiError("Could not get the push key.");
  return ((await res.json()) as { key: string }).key;
}

/** Makes a new key for OwnTracks. It is shown once; only a fingerprint stays on the server. */
export async function makeTrackerKey(): Promise<{ key: string; state: State }> {
  const r = await post("/api/work/tracker-key", {});
  return { key: String(r.trackerKey), state: r as unknown as State };
}

/** Makes a new key for quick capture from the phone. Shown once; only a fingerprint stays on the server. */
export async function makeCaptureKey(): Promise<{ key: string; state: State }> {
  const r = await post("/api/capture/key", {});
  return { key: String(r.captureKey), state: r as unknown as State };
}

export const signOutOthers = () => req("POST", "auth/logout-others");
export const changePassword = (current: string, next: string) => req("POST", "auth/password", { current, next });

// ---- Bank ---------------------------------------------------------------------------

export async function bankLinkToken(itemId?: string): Promise<{ linkToken: string; mock: boolean; redirect: boolean }> {
  const r = await post("/api/bank/link-token", itemId ? { itemId } : {});
  return { linkToken: String(r.linkToken), mock: r.mock === true, redirect: r.redirect === true };
}

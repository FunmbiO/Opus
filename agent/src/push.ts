import webpush from "web-push";
import { all, get, kvGet, kvSet, nowIso, run } from "./db.js";
import { openString, sealString } from "./crypto.js";

/**
 * Web Push to your phone or browser. Opus makes its own VAPID key pair the first time it is needed (the private half
 * is sealed with the same master key as your other secrets) and each device you turn alerts on for is one row in
 * push_subscriptions. Nothing here talks to anyone except the push services below, and only for addresses that passed
 * isPushEndpoint(), so a signed-in caller cannot aim the server at an internal address.
 */

// The push services browsers use. Apple covers iPhone and Safari, Google covers Chrome and Android, then Firefox and Edge.
const PUSH_HOSTS = [/^fcm\.googleapis\.com$/, /^([a-z0-9-]+\.)*push\.apple\.com$/, /^([a-z0-9-]+\.)*push\.services\.mozilla\.com$/, /^([a-z0-9-]+\.)*notify\.windows\.com$/];
const B64URL = /^[A-Za-z0-9_-]+={0,2}$/;
export const MAX_DEVICES = 10;

export function isPushEndpoint(v: unknown): v is string {
  if (typeof v !== "string" || v.length > 700) return false;
  let u: URL;
  try { u = new URL(v); } catch { return false; }
  return u.protocol === "https:" && !u.username && !u.password && (u.port === "" || u.port === "443") && PUSH_HOSTS.some((r) => r.test(u.hostname));
}

export interface DeviceInput { endpoint: unknown; keys?: { p256dh?: unknown; auth?: unknown } }
export class PushError extends Error {}

/** Public key: 65 bytes. Auth secret: 16 bytes. Both base64url. */
function validDevice(d: DeviceInput): { endpoint: string; p256dh: string; auth: string } {
  if (!isPushEndpoint(d?.endpoint)) throw new PushError("That device's push address is not one Opus can use.");
  const p256dh = d.keys?.p256dh, auth = d.keys?.auth;
  if (typeof p256dh !== "string" || typeof auth !== "string" || !B64URL.test(p256dh) || !B64URL.test(auth) || p256dh.length < 80 || p256dh.length > 90 || auth.length < 20 || auth.length > 26) {
    throw new PushError("That device sent keys Opus can't use.");
  }
  return { endpoint: d.endpoint, p256dh, auth };
}

// ---- keys ----------------------------------------------------------------------------------------------
let vapidReady: { publicKey: string; privateKey: string } | null = null;
export function vapid(): { publicKey: string; privateKey: string } {
  if (vapidReady) return vapidReady;
  const pub = kvGet("vapid_public"), priv = kvGet("vapid_private");
  if (pub && priv) { vapidReady = { publicKey: pub, privateKey: openString(priv) }; return vapidReady; }
  const k = webpush.generateVAPIDKeys();
  kvSet("vapid_public", k.publicKey);
  kvSet("vapid_private", sealString(k.privateKey));
  vapidReady = k;
  return k;
}
export const publicKey = () => vapid().publicKey;

// ---- devices -------------------------------------------------------------------------------------------
export const deviceCount = () => get<{ n: number }>("SELECT COUNT(*) AS n FROM push_subscriptions")!.n;
export const devices = () => all<{ endpoint: string; label: string; created_at: string; last_ok_at: string | null }>("SELECT endpoint, label, created_at, last_ok_at FROM push_subscriptions ORDER BY created_at");

export function addDevice(d: DeviceInput, label: unknown) {
  const v = validDevice(d);
  const name = typeof label === "string" ? label.replace(/[\u0000-\u001f\u007f]+/g, " ").trim().slice(0, 60) : "";
  run(
    `INSERT INTO push_subscriptions (endpoint, p256dh, auth, label, created_at) VALUES (?, ?, ?, ?, ?)
     ON CONFLICT(endpoint) DO UPDATE SET p256dh = excluded.p256dh, auth = excluded.auth, label = excluded.label`,
    v.endpoint, v.p256dh, v.auth, name, nowIso(),
  );
  // Keep it bounded: the oldest devices drop off first.
  run("DELETE FROM push_subscriptions WHERE endpoint NOT IN (SELECT endpoint FROM push_subscriptions ORDER BY created_at DESC LIMIT ?)", MAX_DEVICES);
}
export function removeDevice(endpoint: unknown) {
  if (typeof endpoint === "string") run("DELETE FROM push_subscriptions WHERE endpoint = ?", endpoint);
}

// ---- sending -------------------------------------------------------------------------------------------
export interface PushPayload { id: number; title: string; body: string; tab: string | null; urgent: boolean; unread: number }
type Sub = { endpoint: string; p256dh: string; auth: string };
export type Sender = (sub: Sub, payload: string, urgent: boolean) => Promise<void>;

const realSender: Sender = async (sub, payload, urgent) => {
  const k = vapid();
  await webpush.sendNotification({ endpoint: sub.endpoint, keys: { p256dh: sub.p256dh, auth: sub.auth } }, payload, {
    vapidDetails: { subject: process.env.VAPID_SUBJECT || "https://github.com/FunmbiO/Opus", publicKey: k.publicKey, privateKey: k.privateKey },
    TTL: urgent ? 6 * 3600 : 3600, urgency: urgent ? "high" : "normal", timeout: 10_000,
  });
};
let sender: Sender = realSender;
/** For tests: swap in a fake so nothing leaves the machine. Pass nothing to restore the real one. */
export const setSender = (s?: Sender) => { sender = s ?? realSender; };

/** Sends to every device. A device whose push service says it is gone (404/410) is forgotten. Returns how many accepted it. */
export async function pushAll(p: PushPayload): Promise<{ sent: number; failed: number }> {
  const subs = all<Sub>("SELECT endpoint, p256dh, auth FROM push_subscriptions");
  const text = JSON.stringify({ id: p.id, title: p.title, body: p.body, tab: p.tab, urgent: p.urgent, unread: p.unread });
  let sent = 0, failed = 0;
  await Promise.all(subs.map(async (s) => {
    try {
      await sender(s, text, p.urgent);
      sent += 1;
      run("UPDATE push_subscriptions SET last_ok_at = ? WHERE endpoint = ?", nowIso(), s.endpoint);
    } catch (e) {
      failed += 1;
      const code = (e as { statusCode?: number }).statusCode;
      if (code === 404 || code === 410) run("DELETE FROM push_subscriptions WHERE endpoint = ?", s.endpoint);
      else console.warn(`[push] a device did not take it (${code ?? (e instanceof Error ? e.message : "error")})`);
    }
  }));
  return { sent, failed };
}

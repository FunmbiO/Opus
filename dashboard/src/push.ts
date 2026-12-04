import { pushKey, req } from "./api";
import type { State } from "./types";

/**
 * Turning phone alerts on for THIS device. On an iPhone this only works from the home-screen app (Share, then Add to Home
 * Screen), over https, on iOS 16.4 or newer. The browser asks for permission, gives us an address on Apple's or Google's push
 * service, and we hand that address to Opus. Opus never sees anything else about the phone.
 */
export type Support = "ok" | "needs-install" | "insecure" | "unsupported";

const standalone = () => (navigator as unknown as { standalone?: boolean }).standalone === true || window.matchMedia?.("(display-mode: standalone)").matches;
const isIos = () => /iphone|ipad|ipod/i.test(navigator.userAgent) || (navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);

export function support(): Support {
  if (!window.isSecureContext) return "insecure";
  if (isIos() && !standalone()) return "needs-install";
  if (!("serviceWorker" in navigator) || !("PushManager" in window) || !("Notification" in window)) return "unsupported";
  return "ok";
}
export const permission = (): NotificationPermission | "unsupported" => ("Notification" in window ? Notification.permission : "unsupported");

const registration = async () => (await navigator.serviceWorker.getRegistration()) ?? (await navigator.serviceWorker.register("/sw.js"));
async function subscription(): Promise<PushSubscription | null> {
  try { return await (await registration()).pushManager.getSubscription(); } catch { return null; }
}
export async function thisDeviceEndpoint(): Promise<string | null> { return (await subscription())?.endpoint ?? null; }

const b64ToBytes = (s: string) => {
  const pad = "=".repeat((4 - (s.length % 4)) % 4);
  const raw = atob((s + pad).replace(/-/g, "+").replace(/_/g, "/"));
  return Uint8Array.from(raw, (c) => c.charCodeAt(0));
};
const deviceName = () => (isIos() ? "iPhone" : /android/i.test(navigator.userAgent) ? "Android" : /mac/i.test(navigator.platform) ? "Mac" : /win/i.test(navigator.platform) ? "Windows PC" : "Browser");

/** Must be called from a tap. Resolves with fresh state, or throws a message you can show. */
export async function enablePush(): Promise<State> {
  const s = support();
  if (s === "needs-install") throw new Error("On iPhone, add Opus to your Home Screen first (Share, then Add to Home Screen), then open it from there.");
  if (s === "insecure") throw new Error("Alerts need a secure (https) address. Open Opus through your Tailscale address.");
  if (s === "unsupported") throw new Error("This browser can't receive push alerts.");
  const perm = await Notification.requestPermission();
  if (perm !== "granted") throw new Error(perm === "denied" ? "Notifications are blocked for Opus. Turn them on in your phone's Settings, then try again." : "No permission was given.");
  const reg = await registration();
  await navigator.serviceWorker.ready;
  const old = await reg.pushManager.getSubscription();
  const sub = old ?? (await reg.pushManager.subscribe({ userVisibleOnly: true, applicationServerKey: b64ToBytes(await pushKey()) }));
  return req("POST", "push/subscribe", { subscription: sub.toJSON(), label: deviceName() });
}

export async function disablePush(): Promise<State> {
  const sub = await subscription();
  const endpoint = sub?.endpoint ?? "";
  try { await sub?.unsubscribe(); } catch { /* it was already gone */ }
  return req("POST", "push/unsubscribe", { endpoint });
}

/** If the phone's push address changed (it can, after a reinstall or iOS update), tell Opus so alerts keep arriving. */
export async function resync(): Promise<State | null> {
  if (support() !== "ok" || permission() !== "granted") return null;
  const sub = await subscription();
  return sub ? req("POST", "push/subscribe", { subscription: sub.toJSON(), label: deviceName() }) : null;
}

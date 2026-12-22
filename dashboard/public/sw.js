// Makes Opus installable and quick to open. It never caches /api, so your data is always live.
const CACHE = "opus-shell-v4";
/** Enough for this version and the one before it. Older built files are dropped, so the cache cannot grow forever. */
const KEEP = 48;

// The copy is taken before the page starts reading the answer: a body can only be read once.
async function keep(key, copy) {
  const c = await caches.open(CACHE);
  await c.put(key, copy);
  const built = (await c.keys()).filter((r) => new URL(r.url).pathname.startsWith("/assets/"));
  await Promise.all(built.slice(0, Math.max(0, built.length - KEEP)).map((r) => c.delete(r)));
}

self.addEventListener("install", (e) => { self.skipWaiting(); });

self.addEventListener("activate", (e) => {
  e.waitUntil(
    caches.keys().then((keys) => Promise.all(keys.filter((k) => k !== CACHE).map((k) => caches.delete(k)))).then(() => self.clients.claim()),
  );
});

self.addEventListener("fetch", (e) => {
  const req = e.request;
  const url = new URL(req.url);
  if (req.method !== "GET" || url.origin !== location.origin || url.pathname.startsWith("/api/")) return;
  // The page asking "is there a newer version?" must get the server's answer, never a kept one.
  if (req.cache === "no-store") return;

  // Pages: network first, so a new version shows up; fall back to the last one when offline.
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then((res) => { if (res.ok) e.waitUntil(keep("/", res.clone()).catch(() => {})); return res; }).catch(() => caches.match("/")),
    );
    return;
  }
  // Built files have hashed names, so cache-first is safe.
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) e.waitUntil(keep(req, res.clone()).catch(() => {})); return res; })),
  );
});

// ---- Push: alerts from Opus -------------------------------------------------------------------------
// The server sends { id, title, body, tab, urgent, unread }. Safari requires every push to show a notification.
self.addEventListener("push", (e) => {
  let d = {};
  try { d = e.data ? e.data.json() : {}; } catch { d = { body: e.data ? e.data.text() : "" }; }
  const tab = typeof d.tab === "string" && /^[a-z]{3,12}$/.test(d.tab) ? d.tab : null;
  e.waitUntil(Promise.all([
    self.registration.showNotification(String(d.title || "Opus").slice(0, 80), {
      body: String(d.body || "").slice(0, 200),
      icon: "/icon-192.png", badge: "/icon-192.png",
      tag: d.id ? `opus-${d.id}` : undefined,
      data: { tab },
    }),
    self.navigator.setAppBadge && Number.isInteger(d.unread) ? (d.unread > 0 ? self.navigator.setAppBadge(d.unread) : self.navigator.clearAppBadge()).catch(() => {}) : null,
  ]));
});

// Tapping one opens Opus on the right page: reuse a window that is already open, otherwise start one.
self.addEventListener("notificationclick", (e) => {
  e.notification.close();
  const tab = e.notification.data && e.notification.data.tab;
  const url = tab ? `/?tab=${tab}` : "/";
  e.waitUntil(self.clients.matchAll({ type: "window", includeUncontrolled: true }).then((all) => {
    const open = all.find((c) => new URL(c.url).origin === self.location.origin);
    if (open) { open.postMessage({ type: "opus-open-tab", tab }); return open.focus(); }
    return self.clients.openWindow(url);
  }));
});

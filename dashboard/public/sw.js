// Makes Opus installable and quick to open. It never caches /api, so your data is always live.
const CACHE = "opus-shell-v2";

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

  // Pages: network first, so a new version shows up; fall back to the last one when offline.
  if (req.mode === "navigate") {
    e.respondWith(
      fetch(req).then((res) => { caches.open(CACHE).then((c) => c.put("/", res.clone())); return res; }).catch(() => caches.match("/")),
    );
    return;
  }
  // Built files have hashed names, so cache-first is safe.
  e.respondWith(
    caches.match(req).then((hit) => hit || fetch(req).then((res) => { if (res.ok) caches.open(CACHE).then((c) => c.put(req, res.clone())); return res; })),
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

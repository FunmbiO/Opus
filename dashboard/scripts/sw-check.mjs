// Checks the push handling in public/sw.js without a browser: it runs the file against a stand-in for the service worker
// environment and fires push and click events at it.   npm run check:sw
import { readFileSync } from "node:fs"; import vm from "node:vm"; import assert from "node:assert/strict";
const stored = new Map();
// A body that can be read once, and cannot be copied after that, as in a browser.
const answer = () => { let used = false; const r = { ok: true, read: async () => { if (used) throw new Error("body already used"); used = true; }, clone: () => { if (used) throw new Error("cannot copy a used body"); return answer(); } }; return r; };
const handlers = {}, shown = [], badge = [], opened = [], posted = [];
const self = {
  location: { origin: "https://opus.example.ts.net" },
  addEventListener: (t, f) => { handlers[t] = f; },
  skipWaiting() {}, clients: { claim() {}, matchAll: async () => (self.__open ? [{ url: "https://opus.example.ts.net/", postMessage: (m) => posted.push(m), focus: async () => "focused" }] : []), openWindow: async (u) => { opened.push(u); } },
  registration: { showNotification: async (title, o) => { shown.push({ title, ...o }); } },
  navigator: { setAppBadge: async (n) => { badge.push(n); }, clearAppBadge: async () => { badge.push(0); } },
  // A stand-in cache that keeps things in the order they were added, like the real one.
  caches: { keys: async () => [], open: async () => ({ put: async (k, r) => { await r.read(); stored.set(typeof k === "string" ? new URL(k, "https://opus.example.ts.net").href : k.url, r); }, keys: async () => [...stored.keys()].map((url) => ({ url })), delete: async (r) => stored.delete(r.url) }), match: async () => undefined },
};
vm.runInNewContext(readFileSync(new URL("../public/sw.js", import.meta.url), "utf8"), { self, URL, JSON, String, Number, Promise, caches: self.caches, location: self.location, fetch: async () => answer(), console });
const push = async (data, raw) => { let p; handlers.push({ data: raw ? { json() { throw new Error("bad"); }, text: () => raw } : { json: () => data }, waitUntil: (x) => { p = x; } }); await p; };
await push({ id: 7, title: "Client update", body: "Open Opus to see it.", tab: "clients", unread: 3 });
assert.equal(shown[0].title, "Client update"); assert.equal(shown[0].tag, "opus-7"); assert.equal(shown[0].data.tab, "clients"); assert.equal(JSON.stringify(badge), "[3]");
await push({ id: 8, title: "T".repeat(300), body: "x".repeat(900), tab: "../../evil", unread: 0 });
assert.equal(shown[1].title.length, 80); assert.equal(shown[1].body.length, 200); assert.equal(shown[1].data.tab, null, "a hostile tab value is dropped"); assert.equal(JSON.stringify(badge), "[3,0]");
await push(null, "plain text body"); assert.equal(shown[2].body, "plain text body"); assert.equal(shown[2].title, "Opus");
await push({}); assert.equal(shown.length, 4, "Safari needs every push to show something");
const click = async (tab) => { let p, closed = false; handlers.notificationclick({ notification: { close: () => { closed = true; }, data: { tab } }, waitUntil: (x) => { p = x; } }); await p; return closed; };
self.__open = false; assert.ok(await click("approvals")); assert.equal(JSON.stringify(opened), '["/?tab=approvals"]');
self.__open = true; await click("clients"); assert.equal(JSON.stringify(posted), '[{"type":"opus-open-tab","tab":"clients"}]');

// Files are kept for offline use even though the page reads the answer at once, and old ones are dropped.
const get = async (path, mode) => { let r; const more = []; handlers.fetch({ request: { method: "GET", mode, url: `https://opus.example.ts.net${path}` }, respondWith: (x) => { r = x; }, waitUntil: (x) => { more.push(x); } }); if (!r) return false; await (await r).read(); await Promise.all(more); return true; };
await get("/", "navigate");
for (let k = 0; k < 120; k++) await get(`/assets/file-${k}.js`);
const kept = [...stored.keys()].map((u) => new URL(u).pathname);
assert.ok(kept.includes("/"), "the page itself is kept"); assert.equal(kept.filter((p) => p.startsWith("/assets/")).length, 48); assert.ok(kept.includes("/assets/file-119.js") && !kept.includes("/assets/file-0.js"), "the newest are the ones kept");
assert.equal(await get("/api/state"), false, "your data never goes through the cache");
let kept2 = false; handlers.fetch({ request: { method: "GET", cache: "no-store", url: "https://opus.example.ts.net/index.html" }, respondWith: () => { kept2 = true; }, waitUntil() {} }); assert.equal(kept2, false, "asking for the current version must reach the server");
console.log("service worker: pushes shown and sanitised, badge set, taps routed, files kept but never without limit, no data cached (12 checks ok)");

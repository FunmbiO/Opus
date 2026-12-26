import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import { getOutlook, OutlookError, setOutlookSettings, setSubscriptionAccount, simulate, simulateLate } from "./outlookdata.js";
import { dismissInsight, restoreInsight } from "./attention.js";
import { buildOverview } from "./overview.js";
import { existsSync, readFileSync, statSync } from "node:fs";
import { gzipSync } from "node:zlib";
import { extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { config } from "./config.js";
import { all, get, logActivity, nowIso, run } from "./db.js";
import { getContract, saveSettings, updateContract, buildPdf, createContract } from "./contracts.js";
import { decideApproval, revertApproval, runAsk, runTriage, runWebInquiry, undoApproval, type Deps } from "./jobs.js";
import { sendContract, sendDraft, sendInvoice, SendRefused } from "./send.js";
import { buildInvoicePdf, invoicePicture } from "./invoicepdf.js";
import { editInvoice, getInvoice, invoiceTotals, removeInvoice } from "./invoices.js";
import { cancelSend, DraftError, dismissDraft, editDraft, getDraft, queueSend, recipientOf, releaseStuckSends, SEND_DELAY_MS } from "./drafts.js";
import { checkDraft, checkWaiting, draftExists, mailboxAddress, pushDraft } from "./gmailsync.js";
import { forget as forgetSender } from "./senders.js";
import { unlockAttachment, UnlockError } from "./unlock.js";
import { reportIfAuthError } from "./reminders.js";
import { buildState, stateSnapshot } from "./state.js";
import { noteRequest, systemHealth } from "./health.js";
import { deleteClient, setProgress } from "./clients.js";
import { clearPay, PayError, setPay } from "./pay.js";
import { captureAllowed, CaptureError, handleCapture, newCaptureKey } from "./capture.js";
import { clearFeed, refreshCalendar, setFeed } from "./calendar.js";
import { isBriefKind, makeNow, setBriefPrefs } from "./brief.js";
import { setAuto } from "./autoapply.js";
import { runners } from "./changes.js";
import { RouterError, setTier } from "./router.js";
import { UnsafeUrl } from "./netsafe.js";
import { localDate, addShift, checkPayDay, setPayDay, confirmShift, newTrackerToken, onPhoneMessage, rejectShift, setWork, trackerAllowed, WorkError } from "./work.js";
import { clearStubPassword, setStubPassword } from "./paystubs.js";
import { watchWork } from "./workcheck.js";
import { cancelReminder } from "./actions.js";
import { addBill, addGoal, addLine, FinanceError, removeBill, removeGoal, removeLine, setAside, syncBudgetAlerts, undoSetAside, updateGoal, updateLine } from "./finance.js";
import { addRule, checkRule, removeRule, RuleError, updateRule } from "./automations.js";
import { addNote, NoteError, removeNote, setPausedKinds, updateNote } from "./notes.js";
import { BankError, connectDemoBank, createLinkToken, disconnect, finishLink, setCategory, setTracked, syncAll } from "./bank.js";
import { backupNow } from "./backups.js";
import { createHash, timingSafeEqual } from "node:crypto";
import { AuthError, changePassword, createSession, endOtherSessions, endSession, passwordSet, sessionValid, setPassword, verifyPassword } from "./auth.js";
import { notify } from "./notify.js";
import { clearNotifications, getPrefs, learnZone, markRead, raise, setPrefs } from "./notifications.js";
import { setShopRule } from "./moneyalerts.js";
import { addDevice, publicKey, PushError, removeDevice } from "./push.js";
import { Gate, RateLimiter, classify, clientIp, hostAllowed, isDirectLocal, publicMessage, safeJoin, setSecurityHeaders } from "./security.js";
import { cleanName, deleteFile, extOf, MAX_UPLOAD_BYTES, mimeOf, readFile, saveFile, UPLOAD_TYPES } from "./files.js";

const DIST = fileURLToPath(new URL("../../dashboard/dist", import.meta.url));

const MIME: Record<string, string> = {
  ".html": "text/html; charset=utf-8", ".js": "text/javascript", ".css": "text/css",
  ".svg": "image/svg+xml", ".json": "application/json", ".png": "image/png", ".ico": "image/x-icon", ".woff2": "font/woff2", ".webmanifest": "application/manifest+json",
};

const takesGzip = (req: IncomingMessage) => /\bgzip\b/.test(String(req.headers["accept-encoding"] ?? ""));

function json(res: ServerResponse, status: number, body: unknown) {
  const text = JSON.stringify(body);
  const zip = text.length > 2_000 && takesGzip(res.req);
  const out = zip ? gzipSync(text, { level: 5 }) : Buffer.from(text);
  res.writeHead(status, { "content-type": "application/json", "cache-control": "no-store", "content-length": out.length, ...(zip ? { "content-encoding": "gzip", vary: "accept-encoding" } : {}) });
  res.end(out);
}

/** Anything that needs Gmail, with a plain sentence when Gmail does not answer. */
async function fromGmail<T>(fn: () => Promise<T>, then = "Try again in a moment."): Promise<T> {
  try { return await fn(); } catch (e) {
    if (e instanceof DraftError) throw e;
    await reportIfAuthError(e);
    throw new DraftError(`Gmail did not answer. ${then}`);
  }
}

/** The page's regular "anything new?" check. An unchanged answer is a 304 with no body. */
function sendState(req: IncomingMessage, res: ServerResponse) {
  const s = stateSnapshot();
  const base = { "cache-control": "no-store", etag: s.tag, vary: "accept-encoding" };
  if (req.headers["if-none-match"] === s.tag) { res.writeHead(304, base); return res.end(); }
  const zip = takesGzip(req), out = zip ? s.gz : s.body;
  res.writeHead(200, { ...base, "content-type": "application/json", "content-length": out.length, ...(zip ? { "content-encoding": "gzip" } : {}) });
  return res.end(out);
}

// The dashboard's own files, compressed once each. The whole build is well under 2 MB; the cap is only a safety net.
const assets = new Map<string, { mtime: number; raw: Buffer; gz: Buffer | null }>();
function asset(file: string) {
  const mtime = statSync(file).mtimeMs, have = assets.get(file);
  if (have?.mtime === mtime) return have;
  const raw = readFileSync(file);
  const a = { mtime, raw, gz: /\.(html|js|css|svg|json|webmanifest)$/.test(file) && raw.length > 1_000 ? gzipSync(raw, { level: 9 }) : null };
  if (assets.size > 80) assets.clear();
  if (raw.length < 1_500_000) assets.set(file, a);
  return a;
}

async function readJson(req: IncomingMessage, limit = 80_000): Promise<Record<string, unknown>> {
  if (!(req.headers["content-type"] ?? "").includes("application/json")) throw new Error("Send JSON.");
  let size = 0;
  const chunks: Buffer[] = [];
  for await (const c of req) {
    size += (c as Buffer).length;
    if (size > limit) throw new Error("Message too long.");
    chunks.push(c as Buffer);
  }
  return JSON.parse(Buffer.concat(chunks).toString("utf8") || "{}") as Record<string, unknown>;
}

class Bad extends Error {}

const digest = (v: string) => createHash("sha256").update(v).digest();

const sameSecret = (given: string, want: string) => !!want && timingSafeEqual(digest(given), digest(want));
const bearer = (req: IncomingMessage) => String(req.headers.authorization ?? "").replace(/^Bearer /, "");

/**
 * Once a password is set, only a signed-in session works. API_TOKEN then does one job only: letting your website
 * form post an inquiry. Before a password is set, the old token still works so you can get in and set one.
 */
function authorized(req: IncomingMessage, path: string): boolean {
  const given = bearer(req);
  if (passwordSet()) {
    if (path === "/api/inquiries/ingest" && req.method === "POST" && sameSecret(given, config.server.token)) return true;
    return sessionValid(given);
  }
  if (!config.server.token) return true;
  return sameSecret(given, config.server.token);
}

// Slows down guessing: after 10 wrong tokens in a minute from one address, that address waits.
const misses = new Map<string, { n: number; since: number }>();
/** Countdowns for emails you pressed Send on. A restart drops them, and releaseStuckSends then puts those drafts back. */
const sendTimers = new Map<number, ReturnType<typeof setTimeout>>();
function throttled(ip: string): boolean {
  const m = misses.get(ip);
  return !!m && Date.now() - m.since < 60_000 && m.n >= 10;
}
function noteMiss(ip: string) {
  const m = misses.get(ip);
  if (!m || Date.now() - m.since >= 60_000) misses.set(ip, { n: 1, since: Date.now() });
  else m.n += 1;
  if (misses.get(ip)!.n === 10) {
    const who = ip.replace(/^::ffff:/, "");
    logActivity({ kind: "system", job: "security", summary: `Too many wrong sign-in tries from ${who}. It is locked out for a minute.` });
    run(
      `INSERT INTO alerts (id, severity, title, detail, dismissed) VALUES ('security-lockout', 'high', ?, ?, 0)
       ON CONFLICT(id) DO UPDATE SET detail = excluded.detail, dismissed = 0`,
      "Someone keeps guessing your sign-in", `10 wrong tries from ${who} at ${new Date().toLocaleTimeString("en-CA")} - if that wasn't you, change your password in Activity.`,
    );
    void notify(`Opus: 10 wrong sign-in tries from ${who}. It is locked out for a minute.`, { urgent: true, kind: "security", tab: "activity" }).catch(() => {});
  }
  if (misses.size > 500) misses.clear();
}

const METHODS = new Set(["GET", "HEAD", "POST", "PUT", "DELETE"]);

/** A draft changed through chat is changed in Opus. This brings its copy in Gmail up to date too, as saving it on the page does. */
function freshenDrafts(approvals: string[]) {
  const ids = new Set<number>();
  for (const id of approvals) {
    const a = get<{ payload: string }>("SELECT payload FROM approvals WHERE id = ? AND kind = 'draft_edit' AND status IN ('approved', 'undone')", id);
    const draft = a ? Number((JSON.parse(a.payload) as { id?: unknown }).id) : 0;
    if (draft && get("SELECT id FROM drafts WHERE id = ? AND status = 'waiting'", draft)) ids.add(draft);
  }
  for (const id of ids) void pushDraft(id, true).catch((e) => console.warn("[drafts] Gmail copy not updated:", e instanceof DraftError ? e.message : "Gmail did not answer"));
}

export function startServer(deps: Deps) {
  // Jobs you can ask for by name in chat ("check my mail now").
  const mail = config.mock ? null : deps.mailbox;
  Object.assign(runners, {
    mail: async () => { await runTriage(deps); await checkWaiting(); },
    paystubs: () => watchWork(mail, deps.llm, { force: true }),
    bank: () => syncAll(deps.llm),
    calendar: refreshCalendar,
    backup: async () => backupNow("you asked"),
    ...Object.fromEntries((["morning", "evening", "weekly", "monthly"] as const).map((k) => [k, () => makeNow(k, mail)])),
  });
  const limiter = new RateLimiter();
  const aiGate = new Gate(2); // at most two calls to the model at once
  const server = createServer(async (req, res) => {
    setSecurityHeaders(res, req);
    // Cheap checks first, before any parsing. A malformed URL must never be able to throw out of this handler.
    if (!METHODS.has(req.method ?? "")) { res.setHeader("allow", [...METHODS].join(", ")); return json(res, 405, { error: "Method not allowed." }); }
    if ((req.url ?? "").length > 2048) return json(res, 414, { error: "That address is too long." });
    if (!hostAllowed(req.headers.host, config.server.allowedHosts)) return json(res, 421, { error: "Unknown host." });
    let url: URL;
    try { url = new URL(req.url ?? "/", "http://localhost"); } catch { return json(res, 400, { error: "Bad request." }); }
    const path = url.pathname;
    const ip = clientIp(req);
    if (path.startsWith("/api/")) { const t = performance.now(); res.once("finish", () => noteRequest(performance.now() - t)); }

    // Each kind of request has its own budget per caller. Costly ones (the model, sending, uploads) have small ones.
    const route = classify(req.method ?? "GET", path);
    const wait = limiter.take(`${route.name}:${ip}`, route.limit);
    if (wait) { res.setHeader("retry-after", String(wait)); return json(res, 429, { error: `Too many requests. Try again in ${wait} seconds.` }); }
    if (route.ai) {
      const release = aiGate.enter();
      if (!release) { res.setHeader("retry-after", "5"); return json(res, 429, { error: "Opus is already busy with other requests. Try again in a moment." }); }
      res.once("close", release);
    }

    try {
      if (path.startsWith("/api/")) {
        if (req.method === "GET" && path === "/api/auth/status") return json(res, 200, { passwordSet: passwordSet(), hasToken: !!config.server.token });
        if (throttled(ip)) return json(res, 429, { error: "Too many wrong tries. Wait a minute." });

        if (req.method === "POST" && path === "/api/auth/login") {
          let b: Record<string, unknown>;
          try { b = await readJson(req, 2000); } catch { return json(res, 400, { error: "Bad request." }); }
          if (!passwordSet()) return json(res, 409, { error: "No password is set yet." });
          if (!verifyPassword(String(b.password ?? ""))) { noteMiss(ip); return json(res, 401, { error: "Wrong password." }); }
          return json(res, 200, { token: createSession(ip, String(req.headers["user-agent"] ?? "")) });
        }
        if (req.method === "POST" && path === "/api/auth/setup") {
          // First time only. Proves it is you with the old access token (or, if there never was one, from this PC).
          let b: Record<string, unknown>;
          try { b = await readJson(req, 2000); } catch { return json(res, 400, { error: "Bad request." }); }
          if (passwordSet()) return json(res, 409, { error: "A password is already set." });
          const local = isDirectLocal(req);
          const ok = config.server.token ? sameSecret(String(b.token ?? ""), config.server.token) : local;
          if (!ok) { noteMiss(ip); return json(res, 401, { error: config.server.token ? "That access token is wrong." : "Set the first password from the PC Opus runs on, or run npm run password." }); }
          try { setPassword(String(b.password ?? "")); } catch (e) { if (e instanceof AuthError) return json(res, 400, { error: e.message }); throw e; }
          return json(res, 200, { token: createSession(ip, String(req.headers["user-agent"] ?? "")) });
        }

        // OwnTracks on your phone. It has its own key (not your login), can only say "arrived" or "left", and every other
        // field in the message, including where you are, is dropped before anything is stored.
        if (req.method === "POST" && path === "/api/owntracks") {
          if (!trackerAllowed(req.headers.authorization)) { noteMiss(ip); return json(res, 401, { error: "Not allowed." }); }
          let b: Record<string, unknown>;
          try { b = await readJson(req, 4000); } catch { return json(res, 400, { error: "Bad request." }); }
          await onPhoneMessage(b);
          return json(res, 200, []);
        }

        // Quick capture from an iPhone Shortcut. Its own key, which can only hand Opus a note.
        if (req.method === "POST" && path === "/api/capture") {
          if (!captureAllowed(req.headers.authorization)) { noteMiss(ip); return json(res, 401, { error: "Not allowed." }); }
          let b: Record<string, unknown>;
          try { b = await readJson(req, 9_000_000); } catch { return json(res, 400, { error: "Bad request." }); }
          try { const r = await handleCapture(deps, b); return json(res, r.blocked ? 503 : 200, { reply: r.reply }); }
          catch (e) { if (e instanceof CaptureError) return json(res, 400, { error: e.message }); throw e; }
        }

        if (!authorized(req, path)) { noteMiss(ip); return json(res, 401, { error: "Please sign in." }); }

        if (req.method === "POST" && path === "/api/auth/logout") { endSession(bearer(req)); return json(res, 200, { ok: true }); }
        if (req.method === "POST" && path === "/api/auth/logout-others") { endOtherSessions(bearer(req)); return json(res, 200, buildState()); }
        if (req.method === "POST" && path === "/api/auth/password") {
          let b: Record<string, unknown>;
          try { b = await readJson(req, 2000); } catch { return json(res, 400, { error: "Bad request." }); }
          try { changePassword(String(b.current ?? ""), String(b.next ?? ""), bearer(req)); } catch (e) { if (e instanceof AuthError) { if (/wrong/.test(e.message)) noteMiss(ip); return json(res, 400, { error: e.message }); } throw e; }
          return json(res, 200, buildState());
        }

        if (req.method === "GET" && path === "/api/state") { if (url.searchParams.get("tz")) learnZone(url.searchParams.get("tz")); return sendState(req, res); }
        if (req.method === "GET" && path === "/api/system") return json(res, 200, systemHealth());

        if (req.method === "PUT" && path === "/api/auto-apply") {
          let b: Record<string, unknown>;
          try { b = await readJson(req, 1000); } catch { return json(res, 400, { error: "Bad request." }); }
          setAuto(b); return json(res, 200, buildState());
        }
        const revert = /^\/api\/approvals\/([^/]+)\/revert$/.exec(path);
        if (req.method === "POST" && revert) {
          const r = await revertApproval(revert[1]!);
          if (r.ok) freshenDrafts([revert[1]!]);
          return json(res, r.ok ? 200 : 400, r.ok ? buildState() : { error: r.message });
        }
        if (req.method === "PUT" && path === "/api/router") {
          let b: Record<string, unknown>;
          try { b = await readJson(req, 500); } catch { return json(res, 400, { error: "Bad request." }); }
          try { setTier(String(b.job ?? ""), b.tier); } catch (e) { if (e instanceof RouterError) return json(res, 400, { error: e.message }); throw e; }
          return json(res, 200, buildState());
        }
        if (req.method === "POST" && path === "/api/capture/key") { const key = newCaptureKey(); return json(res, 200, { ...buildState(), captureKey: key }); }
        if (req.method === "PUT" && path === "/api/briefs/prefs") {
          let b: Record<string, unknown>;
          try { b = await readJson(req, 2000); } catch { return json(res, 400, { error: "Bad request." }); }
          setBriefPrefs(b); return json(res, 200, buildState());
        }
        if (req.method === "POST" && path === "/api/briefs/make") {
          let b: Record<string, unknown>;
          try { b = await readJson(req, 500); } catch { return json(res, 400, { error: "Bad request." }); }
          await makeNow(isBriefKind(b.kind) ? b.kind : "morning", config.mock ? null : deps.mailbox); return json(res, 200, buildState());
        }
        if (req.method === "PUT" && path === "/api/calendar") {
          let b: Record<string, unknown>;
          try { b = await readJson(req, 2000); } catch { return json(res, 400, { error: "Bad request." }); }
          try { setFeed(String(b.url ?? "")); } catch (e) { if (e instanceof UnsafeUrl) return json(res, 400, { error: e.message }); throw e; }
          const r = await refreshCalendar();
          return json(res, r.ok ? 200 : 400, r.ok ? buildState() : { error: r.error ?? "Could not read that calendar." });
        }
        if (req.method === "POST" && path === "/api/calendar/refresh") { await refreshCalendar(); return json(res, 200, buildState()); }
        if (req.method === "POST" && path === "/api/calendar/clear") { clearFeed(); return json(res, 200, buildState()); }

        // Put a dismissed approval back in the queue. Status change only; nothing is sent or cancelled.
        const undo = /^\/api\/approvals\/([^/]+)\/undo$/.exec(path);
        if (req.method === "POST" && undo) {
          const r = undoApproval(undo[1]!);
          if (r === "missing") return json(res, 404, { error: "No such approval." });
          if (r === "not-dismissed") return json(res, 409, { error: "Only items you said not now to can be put back." });
          if (r === "duplicate") return json(res, 409, { error: "That is already waiting in the queue." });
          return json(res, 200, buildState());
        }

        const m = /^\/api\/(approvals|subscriptions|alerts)\/([^/]+)\/(approve|dismiss|keep|prepare)$/.exec(path);
        if (req.method === "POST" && m) {
          const [, kind, id, action] = m as unknown as [string, string, string, string];
          if (kind === "approvals" && (action === "approve" || action === "dismiss")) {
            await decideApproval(deps, id, action);
            freshenDrafts([id]);
          } else if (kind === "subscriptions" && action === "keep") {
            run("UPDATE subscriptions SET verdict = 'keep', source = 'user', updated_at = ? WHERE id = ?", nowIso(), id);
            const s = get<{ name: string }>("SELECT name FROM subscriptions WHERE id = ?", id);
            logActivity({ kind: "system", job: "subscriptions", summary: `You marked ${s?.name ?? id} as keep` });
          } else if (kind === "subscriptions" && action === "prepare") {
            const sub = get<{ name: string; monthly_equivalent: number | null }>("SELECT name, monthly_equivalent FROM subscriptions WHERE id = ?", id);
            if (!sub) return json(res, 404, { error: "No such subscription." });
            const open = get("SELECT id FROM approvals WHERE subscription_id = ? AND status = 'pending'", id);
            if (!open) {
              run(
                "INSERT INTO approvals (id, kind, title, reason, subscription_id, status, created_at) VALUES (?, 'cancel', ?, ?, ?, 'pending', ?)",
                `ap-${id}-${Date.now()}`, `Prepare cancellation: ${sub.name}`, "You asked for this from the Subscriptions page. Approving makes Opus write the steps. Nothing is cancelled for you.", id, nowIso(),
              );
              logActivity({ kind: "system", job: "subscriptions", summary: `You asked to prepare cancelling ${sub.name}` });
            }
          } else if (kind === "alerts" && action === "dismiss") {
            run("UPDATE alerts SET dismissed = 1 WHERE id = ?", id);
          } else {
            return json(res, 400, { error: "Unsupported action." });
          }
          return json(res, 200, buildState());
        }

        if (req.method === "POST" && path === "/api/ask") {
          let body: Record<string, unknown>;
          try { body = await readJson(req); } catch (e) { return json(res, 400, { error: e instanceof Error ? e.message : "Bad request." }); }
          const message = typeof body.message === "string" ? body.message.trim().slice(0, 2000) : "";
          if (!message) return json(res, 400, { error: "Type a message first." });
          const history = (Array.isArray(body.history) ? body.history : [])
            .filter((h): h is { role: "user" | "assistant"; content: string } => !!h && (h.role === "user" || h.role === "assistant") && typeof h.content === "string")
            .map((h) => ({ role: h.role, content: h.content.slice(0, 3000) }));
          const from = nowIso(), result = await runAsk(deps, message, history);
          freshenDrafts(all<{ id: string }>("SELECT id FROM approvals WHERE kind = 'draft_edit' AND decided_at >= ?", from).map((x) => x.id));
          return json(res, 200, { ...result, state: buildState() });
        }

        // ---- Business: clients, contracts, sending ----------------------
        const body = async () => { try { return await readJson(req); } catch (e) { throw new Bad(e instanceof Error ? e.message : "Bad request."); } };

        let c: RegExpExecArray | null;
        if (req.method === "PUT" && path === "/api/settings/jaded") {
          saveSettings(await body());
          logActivity({ kind: "system", job: "settings", summary: "You updated business pricing and terms" });
          return json(res, 200, buildState());
        }
        if (req.method === "PUT" && (c = /^\/api\/contracts\/(\d+)$/.exec(path))) {
          const edits = await body();
          try { updateContract(Number(c[1]), edits); } catch (e) { return json(res, 409, { error: e instanceof Error ? e.message : "Could not save." }); }
          return json(res, 200, buildState());
        }
        if (req.method === "GET" && (c = /^\/api\/contracts\/(\d+)\/pdf$/.exec(path))) {
          const k = getContract(Number(c[1]));
          if (!k) return json(res, 404, { error: "No such contract." });
          const pdf = await buildPdf(k);
          res.writeHead(200, { "content-type": "application/pdf", "content-disposition": 'inline; filename="agreement.pdf"', "cache-control": "no-store" });
          return res.end(pdf);
        }
        if ((c = /^\/api\/invoices\/(\d+)\/(pdf|picture|paid|send|delete)$/.exec(path))) {
          const v = getInvoice(Number(c[1])), what = c[2]!, read = what === "pdf" || what === "picture";
          if (req.method !== (read ? "GET" : "POST")) return json(res, 405, { error: "Not allowed." });
          if (!v) return json(res, 404, { error: "That invoice is gone." });
          if (read) {
            const pdf = await buildInvoicePdf(v), out = what === "pdf" ? pdf : await invoicePicture(pdf);
            res.writeHead(200, { "content-type": what === "pdf" ? "application/pdf" : "image/png", "content-disposition": `inline; filename="Invoice-${v.number}.${what === "pdf" ? "pdf" : "png"}"`, "cache-control": "no-store" });
            return res.end(out);
          }
          const b = await body();
          if (what === "paid") {
            // Paid: whatever was still due. Not paid after all: back to nothing received on this invoice.
            const yes = b.paid !== false;
            editInvoice(v.id, yes ? { paid: Math.round((v.paid + invoiceTotals(v).due) * 100) / 100, paidAt: localDate(new Date(), getPrefs().tz) } : { paid: 0, paidAt: null });
            logActivity({ kind: "system", job: "invoices", summary: `You marked invoice ${v.number} as ${yes ? "paid" : "not paid"}` });
          } else if (what === "delete") {
            if (b.confirmed !== true) return json(res, 400, { error: "Confirm the delete first." });
            removeInvoice(v.id); logActivity({ kind: "system", job: "invoices", summary: `You deleted invoice ${v.number}` });
          } else {
            // Needs your explicit approval in the request, like a contract.
            if (b.approved !== true || typeof b.to !== "string" || typeof b.version !== "string") return json(res, 400, { error: "Approval is required." });
            try { await sendInvoice({ invoiceId: v.id, to: b.to, version: b.version }); }
            catch (e) { if (e instanceof SendRefused) return json(res, 409, { error: e.message, problems: e.problems }); throw e; }
          }
          return json(res, 200, buildState());
        }
        if (req.method === "POST" && (c = /^\/api\/inquiries\/(\d+)\/contract$/.exec(path))) {
          const b = await body();
          createContract(Number(c[1]), typeof b.packageId === "string" ? b.packageId : "");
          logActivity({ kind: "system", job: "contracts", summary: "You started a contract from the price list" });
          return json(res, 200, buildState());
        }
        if (req.method === "POST" && (c = /^\/api\/inquiries\/(\d+)\/outcome$/.exec(path))) {
          const b = await body();
          const o = b.outcome === "booked" || b.outcome === "declined" ? b.outcome : null;
          run("UPDATE inquiries SET outcome = ? WHERE id = ?", o, Number(c[1]));
          logActivity({ kind: "system", job: "inquiry", summary: o ? `You marked inquiry #${c[1]} as ${o}` : `You reopened inquiry #${c[1]}` });
          return json(res, 200, buildState());
        }
        // ---- email drafts: edit, send (after a 10 second countdown you can cancel), dismiss ----
        if ((c = /^\/api\/drafts\/(\d+)(?:\/(send|unsend|dismiss|gmail|check))?$/.exec(path))) {
          const id = Number(c[1]), act = c[2];
          try {
            if (req.method === "PUT" && !act) {
              const b = await body();
              editDraft(id, { to: typeof b.to === "string" ? b.to : undefined, subject: typeof b.subject === "string" ? b.subject : undefined, body: typeof b.body === "string" ? b.body : undefined });
              void pushDraft(id, true).catch((e) => console.warn("[drafts] Gmail copy not updated:", e instanceof DraftError ? e.message : "Gmail did not answer"));
              return json(res, 200, buildState());
            }
            if (req.method === "POST" && act === "check") {
              await fromGmail(() => pushDraft(id, true));
              return json(res, 200, buildState());
            }
            if (req.method === "POST" && act === "gmail") {
              // "Open in Gmail": save what is on your screen and make the Gmail draft match it, so that is what you find there.
              const b = await body();
              if (typeof b.to !== "string" || typeof b.subject !== "string" || typeof b.body !== "string") return json(res, 400, { error: "The draft is missing." });
              const had = getDraft(id), mine = !!had && (b.to !== recipientOf(had) || b.subject !== had.subject || b.body !== had.body);
              if (mine && (await fromGmail(() => checkDraft(id))) === "changed") throw new DraftError("You also changed this one in Gmail. Close it and open it again to see that version first.");
              if (draftExists(id)) {
                if (mine) editDraft(id, { to: b.to, subject: b.subject, body: b.body });
                await fromGmail(() => pushDraft(id));
                await mailboxAddress().catch(() => "");
              }
              return json(res, 200, buildState());
            }
            if (req.method === "POST" && act === "send") {
              // Your tap, with exactly what was on your screen. The countdown gives you a few seconds to change your mind.
              const b = await body();
              if (b.approved !== true || typeof b.to !== "string" || typeof b.subject !== "string" || typeof b.body !== "string" || typeof b.version !== "string") return json(res, 400, { error: "Approval is required." });
              if ((await fromGmail(() => checkDraft(id), "Nothing was sent.")) === "sent") throw new DraftError("You already sent this one from Gmail, so Opus has not sent it again.");
              if (getDraft(id)?.gmail_files) throw new DraftError("You added something to this one in Gmail that Opus cannot send, such as an attachment or a Cc. Send it from there, so nothing is left out.");
              queueSend(id, { to: b.to, subject: b.subject, body: b.body, version: b.version });
              clearTimeout(sendTimers.get(id));
              sendTimers.set(id, setTimeout(() => {
                sendTimers.delete(id);
                sendDraft(id).catch((e) => console.error("[send]", e instanceof Error ? e.message : e));
              }, SEND_DELAY_MS + 250));
              return json(res, 200, buildState());
            }
            if (req.method === "POST" && act === "unsend") {
              clearTimeout(sendTimers.get(id)); sendTimers.delete(id);
              if (!cancelSend(id)) return json(res, 409, { error: "Too late: it has already gone." });
              return json(res, 200, buildState());
            }
            if (req.method === "POST" && act === "dismiss") {
              const b = await body().catch(() => ({} as Record<string, unknown>));
              dismissDraft(id, { neverFromSender: b.never === true });
              return json(res, 200, buildState());
            }
          } catch (e) {
            if (e instanceof DraftError || e instanceof SendRefused) return json(res, 409, { error: e.message, problems: (e as DraftError).problems });
            throw e;
          }
        }
        if (req.method === "POST" && path === "/api/senders/forget") {
          const b = await body();
          if (typeof b.addr === "string") forgetSender(b.addr.toLowerCase().trim());
          return json(res, 200, buildState());
        }
        if (req.method === "POST" && (c = /^\/api\/contracts\/(\d+)\/send$/.exec(path))) {
          // The one and only way an email leaves Opus. Needs your explicit approval in the request.
          const b = await body();
          if (b.approved !== true || typeof b.to !== "string" || typeof b.version !== "string") return json(res, 400, { error: "Approval is required." });
          try {
            await sendContract({ contractId: Number(c[1]), to: b.to, version: b.version });
          } catch (e) {
            if (e instanceof SendRefused) return json(res, 409, { error: e.message, problems: e.problems });
            throw e;
          }
          return json(res, 200, buildState());
        }
        if (req.method === "POST" && (c = /^\/api\/inquiries\/(\d+)\/delete$/.exec(path))) {
          // Your own action from the dashboard. Opus has no tool that can do this, and Gmail is never touched.
          const b = await body();
          if (b.confirmed !== true) return json(res, 400, { error: "Confirm the delete first." });
          if (!deleteClient(Number(c[1]))) return json(res, 404, { error: "That client is already gone." });
          return json(res, 200, buildState());
        }

        // ---- Notifications: the inbox (the bell) and which phones get pushes ----
        try {
          if (req.method === "GET" && path === "/api/push/key") return json(res, 200, { key: publicKey() });
          if (req.method === "POST" && path === "/api/push/subscribe") { const b = await body(); addDevice(b.subscription as never, b.label); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/push/unsubscribe") { const b = await body(); removeDevice(b.endpoint); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/push/test") {
            const r = await raise({ kind: "system", title: "Opus", body: "Test alert. If you can read this on your phone, notifications work.", tab: "activity", urgent: true });
            if (r.via === "inbox") return json(res, 409, { error: r.why === "no-device" ? "No phone has alerts turned on yet." : "The test landed in the inbox but could not be sent to a phone." });
            return json(res, 200, buildState());
          }
          if (req.method === "POST" && path === "/api/notifications/read") {
            const b = await body();
            markRead(Array.isArray(b.ids) ? b.ids.filter((n): n is number => typeof n === "number").slice(0, 200) : undefined);
            return json(res, 200, buildState());
          }
          // "Never alert me about this shop" / "always" / undo. Your word beats Opus's own judgement.
          if (req.method === "POST" && (c = /^\/api\/notifications\/(\d+)\/shop$/.exec(path))) {
            const b = await body();
            const n = get<{ ref: string | null; ref_label: string | null }>("SELECT ref, ref_label FROM notifications WHERE id = ?", Number(c[1]));
            if (!n?.ref) return json(res, 404, { error: "That alert isn't about a particular shop." });
            if (b.rule !== "never" && b.rule !== "always" && b.rule !== "clear") return json(res, 400, { error: "Choose never, always or clear." });
            setShopRule(n.ref, n.ref_label ?? n.ref, b.rule);
            markRead([Number(c[1])]);
            return json(res, 200, buildState());
          }
          if (req.method === "POST" && path === "/api/notifications/rules/remove") { const b = await body(); setShopRule(String(b.key ?? ""), "", "clear"); return json(res, 200, buildState()); }
          if (req.method === "DELETE" && path === "/api/notifications") { clearNotifications(); return json(res, 200, buildState()); }
          if (req.method === "PUT" && path === "/api/notifications/prefs") { setPrefs(await body()); return json(res, 200, buildState()); }
        } catch (e) {
          if (e instanceof PushError) return json(res, 400, { error: e.message });
          throw e;
        }

        // ---- Budget, bills and savings (you edit these; Opus only reads them) ----
        const afterFinance = () => { syncBudgetAlerts(); return buildState(); };
        try {
          if (req.method === "PUT" && path === "/api/notes/paused") { const b = await body(); setPausedKinds(b.kinds); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/notes") { const b = await body(); addNote(typeof b.text === "string" ? b.text : "", "you", b.kind, b.until); return json(res, 200, buildState()); }
          if (req.method === "PUT" && (c = /^\/api\/notes\/(\d+)$/.exec(path))) { const b = await body(); updateNote(Number(c[1]), { text: b.text, kind: b.kind, until: b.until }, "you"); return json(res, 200, buildState()); }
          if (req.method === "POST" && (c = /^\/api\/notes\/(\d+)\/remove$/.exec(path))) { removeNote(Number(c[1])); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/backup") { backupNow("you asked"); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/budget/lines") { addLine(await body()); return json(res, 200, afterFinance()); }
          if ((c = /^\/api\/budget\/lines\/(\d+)$/.exec(path))) {
            if (req.method === "PUT") { updateLine(Number(c[1]), await body()); return json(res, 200, afterFinance()); }
          }
          if (req.method === "POST" && (c = /^\/api\/budget\/lines\/(\d+)\/remove$/.exec(path))) { removeLine(Number(c[1])); return json(res, 200, afterFinance()); }
          if (req.method === "POST" && path === "/api/budget/goals") { addGoal(await body()); return json(res, 200, afterFinance()); }
          if (req.method === "PUT" && (c = /^\/api\/budget\/goals\/(\d+)$/.exec(path))) { updateGoal(Number(c[1]), await body()); return json(res, 200, afterFinance()); }
          if (req.method === "POST" && (c = /^\/api\/budget\/goals\/(\d+)\/remove$/.exec(path))) { removeGoal(Number(c[1])); return json(res, 200, afterFinance()); }
          if (req.method === "POST" && (c = /^\/api\/budget\/goals\/(\d+)\/setaside$/.exec(path))) { const b = await body(); setAside(Number(c[1]), b.amount); return json(res, 200, afterFinance()); }
          if (req.method === "POST" && (c = /^\/api\/budget\/goals\/(\d+)\/undo$/.exec(path))) { undoSetAside(Number(c[1])); return json(res, 200, afterFinance()); }
          if (req.method === "GET" && path === "/api/outlook") return json(res, 200, getOutlook());
          if (req.method === "POST" && path === "/api/outlook/simulate") return json(res, 200, simulate(await body()));
          if (req.method === "POST" && path === "/api/outlook/late-pay") return json(res, 200, simulateLate((await body()).days));
          if (req.method === "PUT" && path === "/api/outlook/settings") { setOutlookSettings(await body()); return json(res, 200, buildState()); }
          if (req.method === "PUT" && (c = /^\/api\/subscriptions\/([^/]+)\/account$/.exec(path))) { const b = await body(); setSubscriptionAccount(decodeURIComponent(c[1]!), b.accountId); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/pay") { setPay(await body()); return json(res, 200, afterFinance()); }
          if (req.method === "DELETE" && path === "/api/pay") { clearPay(); return json(res, 200, afterFinance()); }
          if (req.method === "POST" && path === "/api/bills") { addBill(await body()); return json(res, 200, afterFinance()); }
          if (req.method === "POST" && (c = /^\/api\/bills\/([^/]+)\/remove$/.exec(path))) { removeBill(decodeURIComponent(c[1]!)); return json(res, 200, afterFinance()); }
        } catch (e) {
          if (e instanceof NoteError || e instanceof OutlookError) return json(res, 400, { error: e.message });
          if (e instanceof FinanceError || e instanceof PayError || (e instanceof Error && /^Enter an amount/.test(e.message))) return json(res, 400, { error: e.message });
          throw e;
        }

        // The attention list: put something away, or bring it back. Only things that are really on the list can be put away.
        if (req.method === "POST" && path === "/api/attention/dismiss") {
          const b = await body(), i = buildOverview().attention.find((x) => x.id === b.id);
          if (!i) return json(res, 404, { error: "That is no longer on the list." });
          if (!i.dismissable) return json(res, 400, { error: "Decide that one with its own buttons." });
          dismissInsight(i);
          return json(res, 200, buildState());
        }
        if (req.method === "POST" && path === "/api/attention/restore") { const b = await body(); if (typeof b.id === "string") restoreInsight(b.id.slice(0, 600)); return json(res, 200, buildState()); }

        // Your rules. The same checks as when Ask makes one.
        if (path === "/api/rules" || path.startsWith("/api/rules/")) {
          try {
            if (req.method === "POST" && path === "/api/rules") { addRule(checkRule(await body())); return json(res, 200, buildState()); }
            if (req.method === "PUT" && (c = /^\/api\/rules\/(\d+)$/.exec(path))) { updateRule(Number(c[1]), await body()); return json(res, 200, buildState()); }
            if (req.method === "POST" && (c = /^\/api\/rules\/(\d+)\/remove$/.exec(path))) { removeRule(Number(c[1])); return json(res, 200, buildState()); }
          } catch (e) { if (e instanceof RuleError) return json(res, 400, { error: e.message }); throw e; }
        }

        // Where a booked job has got to, and when you promised it.
        if (req.method === "PUT" && (c = /^\/api\/inquiries\/(\d+)\/progress$/.exec(path))) {
          const b = await body();
          const r = setProgress(Number(c[1]), b);
          return r ? json(res, 400, { error: r }) : json(res, 200, buildState());
        }

        if (req.method === "POST" && (c = /^\/api\/reminders\/(\d+)\/cancel$/.exec(path))) { cancelReminder(Number(c[1])); return json(res, 200, buildState()); }

        // ---- Hours at work and your paystubs ----
        try {
          if (req.method === "POST" && path === "/api/work/settings") { setWork(await body()); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/work/pay-day") { const b = await body(); setPayDay(String(b.date ?? ""), checkPayDay(b)); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/work/tracker-key") { const key = newTrackerToken(); return json(res, 200, { ...buildState(), trackerKey: key }); }
          if (req.method === "POST" && path === "/api/work/shifts") { addShift(await body()); return json(res, 200, buildState()); }
          if (req.method === "POST" && (c = /^\/api\/work\/shifts\/(\d+)\/confirm$/.exec(path))) { confirmShift(Number(c[1]), await body()); return json(res, 200, buildState()); }
          if (req.method === "POST" && (c = /^\/api\/work\/shifts\/(\d+)\/reject$/.exec(path))) { rejectShift(Number(c[1])); return json(res, 200, buildState()); }
          // The password goes from your browser to here and no further: not to the model, the logs or the state.
          if (req.method === "POST" && path === "/api/work/stub-password") {
            const b = await body();
            try { setStubPassword(typeof b.password === "string" ? b.password : ""); } catch (e) { return json(res, 400, { error: e instanceof Error ? e.message : "Bad request." }); }
            return json(res, 200, buildState());
          }
          if (req.method === "DELETE" && path === "/api/work/stub-password") { clearStubPassword(); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/run/paystubs") { await watchWork(config.mock ? null : deps.mailbox, deps.llm, { force: true }); return json(res, 200, buildState()); }
        } catch (e) {
          if (e instanceof WorkError) return json(res, 400, { error: e.message });
          throw e;
        }

        // ---- Bank: read-only card transactions through Plaid ----
        try {
          if (req.method === "POST" && path === "/api/bank/link-token") {
            const b = await body();
            const t = await createLinkToken(typeof b.itemId === "string" ? b.itemId : undefined);
            return json(res, 200, { linkToken: t.linkToken, mock: t.mock, redirect: !!config.plaid.redirectUri });
          }
          if (req.method === "POST" && path === "/api/bank/exchange") {
            const b = await body();
            await finishLink(String(b.publicToken ?? ""), String(b.institution ?? ""), deps.llm);
            return json(res, 200, buildState());
          }
          if (req.method === "POST" && path === "/api/bank/demo") { await connectDemoBank(deps.llm); return json(res, 200, buildState()); }
          if (req.method === "POST" && path === "/api/bank/sync") { await syncAll(deps.llm); return json(res, 200, buildState()); }
          if (req.method === "POST" && (c = /^\/api\/bank\/accounts\/([^/]+)\/track$/.exec(path))) {
            const b = await body();
            await setTracked(decodeURIComponent(c[1]!), b.tracked === true, deps.llm);
            return json(res, 200, buildState());
          }
          if (req.method === "POST" && (c = /^\/api\/bank\/items\/([^/]+)\/disconnect$/.exec(path))) {
            const b = await body();
            if (b.confirmed !== true) return json(res, 400, { error: "Confirm first." });
            await disconnect(decodeURIComponent(c[1]!));
            return json(res, 200, buildState());
          }
          if (req.method === "POST" && (c = /^\/api\/transactions\/([^/]+)\/category$/.exec(path))) {
            const b = await body();
            setCategory(decodeURIComponent(c[1]!), b.category, b.wholeVendor !== false);
            return json(res, 200, buildState());
          }
        } catch (e) {
          if (e instanceof BankError) return json(res, 400, { error: e.message });
          throw e;
        }

        // ---- Files: what Opus made, and what you attach in chat ----
        if (req.method === "POST" && path === "/api/files/upload") {
          let b: Record<string, unknown>;
          try { b = await readJson(req, Math.ceil(MAX_UPLOAD_BYTES * 1.4)); } catch (e) { return json(res, 400, { error: e instanceof Error ? e.message : "Upload failed." }); }
          const name = cleanName(typeof b.name === "string" ? b.name : "", "attachment");
          const kind = extOf(name);
          if (!UPLOAD_TYPES.includes(kind)) return json(res, 400, { error: `.${kind || "?"} files can't be attached. Use PDF, Word, Excel, CSV, text or an image.` });
          const data = Buffer.from(typeof b.data === "string" ? b.data : "", "base64");
          if (!data.length) return json(res, 400, { error: "That file is empty." });
          if (data.length > MAX_UPLOAD_BYTES) return json(res, 400, { error: "That file is over 15 MB." });
          const f = saveFile(name, data, "upload");
          logActivity({ kind: "system", job: "files", summary: `You attached "${f.name}" in chat` });
          return json(res, 200, { id: f.id, name: f.name, kind: f.kind, state: buildState() });
        }
        if (req.method === "GET" && (c = /^\/api\/files\/(\d+)$/.exec(path))) {
          const f = readFile(Number(c[1]));
          if (!f) return json(res, 404, { error: "That file is gone." });
          // Always a download, never rendered by the browser, so an uploaded HTML file can't run on this page.
          res.writeHead(200, { "content-type": mimeOf(f.row.kind), "content-disposition": `attachment; filename="${f.row.name.replace(/"/g, "")}"`, "x-content-type-options": "nosniff", "cache-control": "no-store" });
          return res.end(f.data);
        }
        if (req.method === "POST" && (c = /^\/api\/files\/(\d+)\/delete$/.exec(path))) {
          deleteFile(Number(c[1]));
          return json(res, 200, buildState());
        }

        if (req.method === "POST" && path === "/api/inquiries/ingest") {
          // For your website form. Requires API_TOKEN, so only your site can post here.
          if (!config.server.token) return json(res, 403, { error: "Set API_TOKEN in .env before letting a website post here." });
          const b = await body();
          const id = await runWebInquiry(deps, {
            name: String(b.name ?? ""), email: String(b.email ?? ""), phone: b.phone ? String(b.phone) : undefined, eventDate: b.eventDate ? String(b.eventDate) : undefined,
            venue: b.venue ? String(b.venue) : undefined, guests: typeof b.guests === "number" ? b.guests : undefined, service: b.service ? String(b.service) : undefined,
            message: b.message ? String(b.message) : undefined,
          });
          return json(res, 200, { ok: true, inquiryId: id });
        }
        if (req.method === "POST" && path === "/api/attachments/unlock") {
          // The password goes from your browser to here and no further: not to the model, the database or the logs.
          const b = await body();
          const n = Number(b.number);
          if (typeof b.threadId !== "string" || !Number.isInteger(n) || typeof b.password !== "string") return json(res, 400, { error: "Bad request." });
          try {
            const { filename } = await unlockAttachment(deps.mailbox, b.threadId.slice(0, 100), n, b.password.slice(0, 200), b.reuse === true);
            return json(res, 200, { ok: true, filename });
          } catch (e) {
            if (e instanceof UnlockError) return json(res, 422, { error: e.message });
            throw e;
          }
        }
        if (req.method === "POST" && path === "/api/run/inquiries") {
          await runTriage(deps, { days: 30 });
          return json(res, 200, buildState());
        }

        if (req.method === "POST" && path === "/api/run/triage") {
          await runTriage(deps);
          return json(res, 200, buildState());
        }
        return json(res, 404, { error: "Not found." });
      }

      // Dashboard files, with single-page-app fallback.
      if (existsSync(DIST)) {
        let file = safeJoin(DIST, path === "/" ? "/index.html" : path);
        const found = !!file && existsSync(file) && !statSync(file).isDirectory();
        // A missing file with an extension is a real 404; anything else is a page the app routes itself.
        if (!found && extname(path)) { res.writeHead(404, { "content-type": "text/plain" }); return res.end("Not found"); }
        if (!found) file = join(DIST, "index.html");
        file = file as string;
        // The service worker and manifest must never be served stale, or updates will not reach the phone.
        const fresh = /(^|[/\\])(sw\.js|manifest\.webmanifest|index\.html)$/.test(file) || extname(file) === ".html";
        // Vite puts a fingerprint in the name of everything under assets/, so those can be kept forever.
        const forever = /[/\\]assets[/\\]/.test(file) && found;
        const a = asset(file), zip = a.gz !== null && takesGzip(req), out = zip ? a.gz! : a.raw;
        res.writeHead(200, { "content-type": MIME[extname(file)] ?? "application/octet-stream", "content-length": out.length, vary: "accept-encoding", ...(zip ? { "content-encoding": "gzip" } : {}), ...(fresh ? { "cache-control": "no-cache" } : forever ? { "cache-control": "public, max-age=31536000, immutable" } : {}) });
        return res.end(out);
      }
      res.writeHead(200, { "content-type": "text/plain" });
      res.end("Opus API is running. Build the dashboard with: cd ../dashboard && npm run build");
    } catch (err) {
      console.error(err);
      if (err instanceof Bad) return json(res, 400, { error: err.message });
      if (reportIfAuthError(err)) return json(res, 502, { error: "Google refused Opus's sign-in or a permission. Run npm run auth on the server, update .env, and restart Opus." });
      json(res, 500, { error: publicMessage(err) });
    }
  });

  // Slow-connection attacks: do not let one client hold a socket open forever.
  server.headersTimeout = 15_000;
  server.requestTimeout = 300_000; // room for a 15 MB upload on a slow phone connection
  server.keepAliveTimeout = 5_000;
  server.maxHeadersCount = 64;

  releaseStuckSends(); // nothing is mid-countdown after a restart
  server.listen(config.server.port, config.server.host, () => {
    console.log(`Opus is running at http://${config.server.host}:${config.server.port}`);
    if (config.server.host !== "127.0.0.1" && !config.server.token) {
      console.warn("WARNING: the server is reachable from the network and API_TOKEN is not set. Set one, and put the server behind Tailscale.");
    }
  });
  return server;
}

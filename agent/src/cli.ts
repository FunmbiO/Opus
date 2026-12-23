import { config } from "./config.js";
import { monthSpend } from "./cost.js";
import type { Server } from "node:http";
import { useZone } from "./clock.js";
import { all, db, get, kvGet, kvSet } from "./db.js";
import { pruneLogs } from "./health.js";
import { savedZone } from "./notifications.js";
import { addJob, stopJobs } from "./scheduler.js";
import { makeMailbox } from "./gmail.js";
import { checkWaiting } from "./gmailsync.js";
import { runSubscriptionScan, runTriage, type Deps } from "./jobs.js";
import { makeLLM } from "./llm.js";
import { initGoogleHealth, reportIfAuthError } from "./reminders.js";
import { seedFromAudit } from "./seed.js";
import { seedBills, syncBudgetAlerts } from "./finance.js";
import { seedPay } from "./pay.js";
import { backupIfDue, encryptOldBackups } from "./backups.js";
import { encryptExistingFiles } from "./files.js";
import { keyDir, keyMode, masterKey } from "./crypto.js";
import { passwordSet } from "./auth.js";
import { startServer } from "./server.js";
import { bankConfigured, syncAll } from "./bank.js";
import { watchMoney } from "./moneywatch.js";
import { watchWork } from "./workcheck.js";
import { fireReminders } from "./actions.js";
import { runBriefs } from "./brief.js";
import { watchAttention } from "./overview.js";
import { runAutomations } from "./automations.js";
import { syncIfStale } from "./calendar.js";

const cmd = process.argv[2];
const usage = `Opus commands:
  triage   sort unread mail and write drafts for anything that needs a reply
  subs     scan receipts and update the subscription list
  seed     load the first inbox audit so the dashboard has data
  serve    start the dashboard and API (set AUTORUN=1 to also run jobs on a schedule)
  demo     run everything on fake data, no keys needed (MOCK=1 is set for you)`;

const money = (n: number) => `$${n.toFixed(4)}`;

function deps(): Deps {
  return { mailbox: makeMailbox(), llm: makeLLM() };
}

const MIN = 60_000;

/** Everything Opus does by itself, in one list. The scheduler makes sure none of it overlaps or piles up. */
function schedule(d: Deps) {
  const mailbox = config.mock ? null : d.mailbox;
  /** A refused Google sign-in is reported to you once, then still counts as a failed run so the job backs off. */
  const google = (fn: () => Promise<unknown>) => async () => { try { await fn(); } catch (e) { reportIfAuthError(e); throw e; } };

  addJob({ name: "reminders", label: "Send reminders that are due", everyMs: MIN, maxWaitMs: 5 * MIN, run: () => fireReminders() });
  addJob({ name: "briefs", label: "Read your calendar and write briefs", everyMs: MIN, firstMs: 30_000, maxWaitMs: 15 * MIN, run: google(async () => { await syncIfStale(); await runBriefs(mailbox); }) });
  // Payday, budget lines, bills due, late pay and the outlook.
  addJob({ name: "money", label: "Check your money for anything worth telling you", everyMs: 15 * MIN, firstMs: 20_000, heavy: true, run: () => watchMoney(d.llm) });
  addJob({ name: "attention", label: "Work out what deserves your attention", everyMs: 10 * MIN, firstMs: 50_000, run: () => watchAttention() });
  addJob({ name: "automations", label: "Check your rules", everyMs: 3 * MIN, firstMs: 40_000, run: () => runAutomations() });
  addJob({ name: "work", label: "Check shifts and paystubs", everyMs: 15 * MIN, firstMs: 40_000, heavy: true, run: google(() => watchWork(mailbox, d.llm)) });
  addJob({ name: "upkeep", label: "Back up and tidy old log lines", everyMs: 60 * MIN, heavy: true, run: () => { backupIfDue(); syncBudgetAlerts(); pruneLogs(); } });

  if (bankConfigured()) {
    const every = Math.max(2, config.plaid.syncEveryMin);
    addJob({ name: "bank", label: "Look for new bank transactions", everyMs: every * MIN, firstMs: 5_000, heavy: true, run: () => (get("SELECT id FROM bank_items LIMIT 1") ? syncAll(d.llm) : undefined) });
    console.log(`Bank sync on (${config.mock ? "demo" : config.plaid.env}): checks every ${every} min once a bank is linked.`);
  } else console.log("Bank sync is off. Add PLAID_CLIENT_ID and PLAID_SECRET to .env to link your card.");

  if (process.env.AUTORUN !== "1") return;
  const everyMin = Math.max(1, Number(process.env.TRIAGE_EVERY_MIN ?? 15) || 15);
  console.log(`Auto-run on: triage every ${everyMin} min, subscription scan Mondays.`);
  addJob({ name: "mail", label: "Sort new mail", everyMs: everyMin * MIN, heavy: true, run: google(async () => { await runTriage(d); await checkWaiting(); }) });
  addJob({ name: "subscriptions", label: "Scan receipts for subscriptions (Mondays)", everyMs: 60 * MIN, heavy: true, run: google(async () => {
    const now = new Date();
    const weekKey = `subs-ran:${now.getUTCFullYear()}-${Math.floor(now.getTime() / 604_800_000)}`;
    if (now.getDay() !== 1 || now.getHours() < 7 || kvGet(weekKey)) return;
    kvSet(weekKey, now.toISOString());
    await runSubscriptionScan(d);
  }) });
}

/** Docker sends SIGTERM and waits ten seconds. Finish what is running, close the database cleanly, then go. */
function stopCleanly(server: Server) {
  let going = false;
  const stop = async (signal: string) => {
    if (going) return;
    going = true;
    console.log(`${signal}: finishing up.`);
    server.close();
    server.closeIdleConnections();
    const clean = await stopJobs(7_000);
    try { db.exec("PRAGMA optimize; PRAGMA wal_checkpoint(TRUNCATE);"); db.close(); } catch { /* already closed */ }
    console.log(clean ? "Stopped." : "Stopped, with a job cut short. It runs again at the next start.");
    process.exit(0);
  };
  process.on("SIGTERM", () => void stop("SIGTERM"));
  process.on("SIGINT", () => void stop("SIGINT"));
}

async function main() {
  useZone(savedZone());
  switch (cmd) {
    case "triage": {
      const r = await runTriage(deps());
      console.log(r);
      break;
    }
    case "subs": {
      await runSubscriptionScan(deps());
      break;
    }
    case "seed": {
      console.log(`Seeded ${seedFromAudit()} subscriptions.`);
      seedBills();
      seedPay();
      break;
    }
    case "serve": {
      console.log("Opus is starting.");
      try {
        masterKey();
        const sealed = encryptExistingFiles() + encryptOldBackups();
        console.log(`Encryption on (${keyMode() === "windows-dpapi" ? "key locked to your Windows login" : "key file"}). Key folder: ${keyDir()}${sealed ? `. Sealed ${sealed} older item${sealed === 1 ? "" : "s"}.` : ""}`);
      } catch (e) { console.warn("Encryption is OFF:", e instanceof Error ? e.message : e); }
      if (!passwordSet()) console.log("No dashboard password yet. Open the dashboard and set one, or run npm run password.");
      const d = deps();
      seedBills();
      seedPay();
      // Google sign-ins no longer expire after 7 days (the app is published). Health comes from real Google answers.
      initGoogleHealth();
      stopCleanly(startServer(d));
      backupIfDue();
      syncBudgetAlerts();
      schedule(d);
      return; // keep the process alive
    }
    case "demo": {
      config.mock || console.log("(demo always runs in mock mode)");
      const d = deps();
      console.log("1. Sorting the fake inbox...");
      console.log("  ", await runTriage(d));
      console.log("2. Scanning fake receipts...");
      await runSubscriptionScan(d);
      console.log("3. Result");
      console.table(all("SELECT category, needs_reply, decided_by, subject FROM threads ORDER BY received_at DESC"));
      console.table(all("SELECT name, amount, cycle, monthly_equivalent AS monthly, verdict FROM subscriptions"));
      console.log("Drafts waiting:", get<{ n: number }>("SELECT COUNT(*) AS n FROM drafts WHERE status = 'waiting'")?.n);
      console.log("Pending approvals:", get<{ n: number }>("SELECT COUNT(*) AS n FROM approvals WHERE status = 'pending'")?.n);
      console.log("Spend this month (mock tokens priced like real ones):", money(monthSpend()));
      console.log(`\nSee it in the dashboard: npm run seed:mock then npm run serve:mock  (database: ${config.dbPath})`);
      break;
    }
    default:
      console.log(usage);
  }
  process.exit(0);
}

main().catch((err) => {
  reportIfAuthError(err);
  console.error(err instanceof Error ? err.message : err);
  process.exit(1);
});

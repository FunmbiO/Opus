import { createServer } from "node:http";
import { createInterface } from "node:readline";
import { auth as googleAuth } from "@googleapis/gmail";
import { openString } from "../src/crypto.js";

/**
 * One-time Google sign-in. Prints a refresh token to paste into .env.
 *
 * Setup first (about 5 minutes):
 *  1. console.cloud.google.com: create a project, enable the Gmail API.
 *  2. OAuth consent screen: External, add yourself as a test user.
 *  3. Credentials: create an OAuth client ID, type "Desktop app".
 *  4. Put GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env, then run `npm run auth`.
 *
 * Scopes: read mail, and manage drafts. Google bundles "create drafts" and
 * "send drafts" into one scope, so the guarantee that Opus never sends comes
 * from the code, not from Google. `npm run safety` checks for that.
 */
const SCOPES = [
  "https://www.googleapis.com/auth/gmail.readonly",
  "https://www.googleapis.com/auth/gmail.compose",
  // Lets Opus add events to your calendar when you ask. It only creates events, and only removes ones it made.
  "https://www.googleapis.com/auth/calendar.events",
];
const PORT = 53682;
const redirect = `http://127.0.0.1:${PORT}/callback`;

const id = process.env.GOOGLE_CLIENT_ID;
// npm run protect seals this value in .env, so it has to be unsealed before Google sees it.
let secret = "";
try { secret = openString(process.env.GOOGLE_CLIENT_SECRET); } catch (e) { console.error("Could not open GOOGLE_CLIENT_SECRET:", e instanceof Error ? e.message : e); process.exit(1); }
if (!id || !secret) {
  console.error("Set GOOGLE_CLIENT_ID and GOOGLE_CLIENT_SECRET in .env first.");
  process.exit(1);
}

const client = new googleAuth.OAuth2(id, secret, redirect);
const url = client.generateAuthUrl({ access_type: "offline", prompt: "consent", scope: SCOPES });

console.log("\nOpen this link in your browser and approve access:\n\n" + url + "\n");
console.log("If your browser ends on a page that cannot load (127.0.0.1:53682), that is fine when Opus runs on another\nmachine. Copy that page's full address from the address bar and paste it here, then press Enter.\n");

let finished = false;
async function exchange(code: string): Promise<boolean> {
  if (finished) return true;
  try {
    const { tokens } = await client.getToken(code);
    finished = true;
    console.log("\nAdd this line to .env:\n\nGOOGLE_REFRESH_TOKEN=" + tokens.refresh_token + "\n");
    if (!tokens.refresh_token) console.log("No refresh token came back. Remove Opus at myaccount.google.com/permissions and run this again.");
    return true;
  } catch (err) {
    console.error("Sign-in failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

const server = createServer(async (req, res) => {
  const u = new URL(req.url ?? "/", redirect);
  if (u.pathname !== "/callback") return void res.end();
  const code = u.searchParams.get("code");
  if (!code) {
    res.end("No code received. Try again.");
    return;
  }
  const ok = await exchange(code);
  res.end(ok ? "Done. You can close this tab and return to the terminal." : "Sign-in failed. See the terminal.");
  rl.close();
  server.close();
  if (ok) process.exit(0);
});
server.listen(PORT, "127.0.0.1");

const rl = createInterface({ input: process.stdin });
rl.on("line", async (line) => {
  const text = line.trim();
  if (!text) return;
  let code: string | null = null;
  try { code = new URL(text).searchParams.get("code"); } catch { /* maybe they pasted only the code */ }
  if (!code && /^4\/[\w-]+$/.test(text)) code = text;
  if (!code) { console.log("That does not look like the address. It should contain code=… Try again."); return; }
  if (await exchange(code)) { server.close(); rl.close(); process.exit(0); }
});

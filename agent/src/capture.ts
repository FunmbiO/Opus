import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { kvGet, kvSet, logActivity, nowIso } from "./db.js";
import { saveFile } from "./files.js";
import { runCapture, type CaptureResult, type Deps } from "./jobs.js";

/**
 * Quick capture from your phone. An iOS Shortcut (Share Sheet or "Hey Siri, tell Opus") posts what you said or shared to
 * Opus with its own key. The key can do one thing: hand Opus a note. It cannot read anything back, and it is not your
 * login. Only a hash of it is stored, and you see it once when you make it.
 */

const sha = (v: string) => createHash("sha256").update(v).digest();

export function newCaptureKey(): string {
  const token = randomBytes(24).toString("base64url");
  kvSet("capture_key", sha(token).toString("hex"));
  logActivity({ kind: "system", job: "capture", summary: "You made a new key for quick capture. The old one stopped working." });
  return token;
}
export const captureSet = () => !!kvGet("capture_key");
export const lastCapture = () => kvGet("capture_last") ?? null;

export function captureAllowed(authorization: string | undefined): boolean {
  const want = kvGet("capture_key");
  if (!want || !authorization?.startsWith("Bearer ")) return false;
  const given = authorization.slice(7).trim();
  if (!given || given.length > 200) return false;
  return timingSafeEqual(sha(given), Buffer.from(want, "hex"));
}

export class CaptureError extends Error {}
const MAX_FILE = 6_000_000;
const OK_TYPES = /\.(pdf|png|jpe?g|heic|txt|csv|docx?|xlsx?)$/i;

/** Checks what the phone sent and hands it to the capture job. */
export async function handleCapture(deps: Deps, body: Record<string, unknown>, via = "shortcut"): Promise<CaptureResult> {
  const text = typeof body.text === "string" ? body.text.replace(/[\u0000-\u0008\u000b\u000c\u000e-\u001f\u007f]+/g, " ").trim().slice(0, 2000) : "";
  let file: { id: number; name: string } | null = null;
  const f = body.file as { name?: unknown; data?: unknown } | undefined;
  if (f && typeof f === "object") {
    const name = typeof f.name === "string" ? f.name.replace(/[^\w .()-]+/g, "").trim().slice(0, 80) : "";
    if (!name || !OK_TYPES.test(name)) throw new CaptureError("That kind of file is not supported. Send a PDF, photo, text, Word or Excel file.");
    if (typeof f.data !== "string" || f.data.length > MAX_FILE * 1.4) throw new CaptureError("That file is too large (6 MB at most).");
    const data = Buffer.from(f.data, "base64");
    if (data.length === 0 || data.length > MAX_FILE) throw new CaptureError("That file is empty or too large (6 MB at most).");
    const row = saveFile(name, data, "upload");
    file = { id: row.id, name: row.name };
  }
  if (!text && !file) throw new CaptureError("Nothing to capture. Send some text or a file.");
  kvSet("capture_last", nowIso());
  return runCapture(deps, text || "Here is a file I want you to look at.", file, via);
}

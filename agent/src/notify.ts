import { raise, type Kind, type Tab } from "./notifications.js";

/**
 * Tell you something. It always lands in the dashboard inbox (the bell), and goes to your phone as a push when you have
 * turned that on, falling back to Telegram if you set that up. Nothing here can throw: a failed alert must never break
 * the job that raised it.
 */
export async function notify(text: string, opts: { urgent?: boolean; kind?: Kind; tab?: Tab; title?: string } = {}) {
  console.log(`[notify] ${opts.urgent ? "[urgent] " : ""}${text}`);
  try {
    await raise({ kind: opts.kind ?? "system", title: opts.title ?? "Opus", body: text.replace(/^Opus: /, ""), tab: opts.tab ?? null, urgent: opts.urgent });
  } catch (err) {
    console.warn("[notify] could not deliver:", err instanceof Error ? err.message : err);
  }
}

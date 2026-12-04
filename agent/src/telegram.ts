import { config } from "./config.js";

/** Optional second channel. Used when no phone has push turned on (or none accepted it). Returns true if Telegram took it. */
export async function telegram(text: string, urgent: boolean): Promise<boolean> {
  const { botToken, chatId } = config.telegram;
  if (!botToken || !chatId || config.mock) return false;
  try {
    const res = await fetch(`https://api.telegram.org/bot${botToken}/sendMessage`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ chat_id: chatId, text: `${urgent ? "[urgent] " : ""}${text}`, disable_notification: !urgent }),
      signal: AbortSignal.timeout(10_000),
    });
    if (!res.ok) console.warn(`[notify] Telegram returned ${res.status}`);
    return res.ok;
  } catch (err) {
    console.warn("[notify] Telegram request failed:", err instanceof Error ? err.message : err);
    return false;
  }
}

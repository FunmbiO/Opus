/**
 * Opus never invents a price or a date. Where it does not know something it leaves a note in the draft, such as
 * [CONFIRM: availability for June 19, 2027]. These helpers find those notes, give each one a short name, and put your
 * answer in its place. The agent refuses to send a message that still has one in it.
 */
const NOTE = /\[CONFIRM:\s*([^\]]*)\]/gi;

export interface Missing { /** The whole note, brackets and all. */ token: string; ask: string; key: string; /** The note is a line of its own, so the answer has to be a sentence. */ alone: boolean }

const KEYS: [RegExp, string][] = [
  [/pric|cost|rate|fee|package|quote|budget|deposit/i, "price"],
  [/availab|\bfree\b|\bdate\b|\bday\b/i, "date"],
  [/\btime\b|\bwhen\b|\bhours?\b|deadline|timeline/i, "time"],
  [/address|location|where|venue|place/i, "place"],
  [/phone|number|email|contact/i, "contact"],
];
/** One or two words for a note: "date", "price", or its own first words when nothing fits. */
export const keyOf = (ask: string) => KEYS.find(([r]) => r.test(ask))?.[1] ?? (ask.toLowerCase().replace(/^(?:that|the|your|whether|if)\s+/, "").split(/\s+/).slice(0, 2).join("_").replace(/[^\w]/g, "") || "detail");

export function missingIn(body: string): Missing[] {
  const out: Missing[] = [];
  for (const line of body.split("\n")) for (const m of line.matchAll(NOTE)) {
    if (out.some((x) => x.token === m[0])) continue;
    const ask = (m[1] ?? "").trim();
    out.push({ token: m[0], ask, key: keyOf(ask), alone: line.trim() === m[0] });
  }
  return out;
}

/** "availability for June 19, 2027" -> "June 19, 2027", when a yes or no would answer it. */
export const dateAsked = (m: Missing) => (m.alone ? /^availability (?:for|on) (.+)$/i.exec(m.ask)?.[1] ?? null : null);

/** The note as a question to you. */
export function question(m: Missing): string {
  const day = dateAsked(m);
  if (day) return `Are you free on ${day}?`;
  const t = m.ask || "A missing detail";
  return `${t[0]!.toUpperCase()}${t.slice(1)}?`;
}

/** What goes in the message for an answer. A bare amount on its own line becomes a sentence; everything else is your words. */
export function phrase(m: Missing, answer: string): string {
  const t = answer.trim();
  if (m.alone && m.key === "price" && /^\$?\d[\d,]*(?:\.\d{1,2})?$/.test(t)) return `The price is $${Number(t.replace(/[$,]/g, "")).toLocaleString("en-CA", { minimumFractionDigits: t.includes(".") ? 2 : 0 })}.`;
  return t;
}

export const fill = (body: string, answers: Record<string, string>) => body.replace(NOTE, (token) => (answers[token]?.trim() ? answers[token]! : token));

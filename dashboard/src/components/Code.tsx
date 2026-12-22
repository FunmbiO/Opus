import { Fragment, type ReactNode } from "react";

/**
 * Small facts, coloured the way an editor colours code: amounts and numbers, dates and anything in quotes, and the few
 * words that say what is going on. It only colours text that is already there, and never turns text into markup.
 */
const MONTH = "(?:Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)(?:uary|ruary|ch|il|e|y|ust|tember|ober|ember)?\\.?";
const RULES: [string, string][] = [
  ["k-str", `"[^"]*"|“[^”]*”`],
  ["k-str", `(?:(?:Mon|Tue|Wed|Thu|Fri|Sat|Sun)(?:day|sday|nesday|rsday|urday)?,? )?${MONTH} \\d{1,2}\\b(?:, \\d{4}\\b)?|\\d{1,2}(?::\\d{2})? ?[ap]\\.?m\\.?(?=\\W|$)`],
  ["k-num", `[-+−]?\\$\\d[\\d,]*(?:\\.\\d+)?|\\b\\d[\\d,]*(?:\\.\\d+)?%?(?![\\w-])`],
  ["k-word", "\\b(?:renews?|failed|late|overdue|due|today|tomorrow|tonight|missing|overlap|twice|reply|lowest|minus|waiting)\\b"],
];
const ALL = new RegExp(RULES.map(([, r]) => `(${r})`).join("|"), "g");

export function code(text: string): ReactNode[] {
  const out: ReactNode[] = [];
  let at = 0;
  for (const m of text.matchAll(ALL)) {
    if (m.index > at) out.push(<Fragment key={at}>{text.slice(at, m.index)}</Fragment>);
    out.push(<span key={`c${m.index}`} className={RULES[m.slice(1).findIndex((x) => x !== undefined)]![0]}>{m[0]}</span>);
    at = m.index + m[0].length;
  }
  if (at < text.length) out.push(<Fragment key={at}>{text.slice(at)}</Fragment>);
  return out;
}

/** The solid block after a headline. Only decoration, so a screen reader never hears about it. */
export const Cursor = () => <span className="cursor" aria-hidden="true" />;

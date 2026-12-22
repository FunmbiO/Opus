import { Fragment, type ReactNode } from "react";

/**
 * Shows an answer with its lists, tables, headings and bold text. It builds plain elements and never HTML from the text,
 * so nothing in an email or a web page Opus read can turn into markup. Links are shown as text for the same reason.
 */
const inline = (t: string): ReactNode[] => t.split(/(\*\*[^*\n]+\*\*|`[^`\n]+`)/).map((x, i) =>
  x.startsWith("**") && x.length > 4 ? <strong key={i}>{x.slice(2, -2)}</strong> : x.startsWith("`") && x.length > 2 ? <code key={i}>{x.slice(1, -1)}</code> : <Fragment key={i}>{x}</Fragment>);
const cells = (l: string) => l.replace(/^\s*\||\|\s*$/g, "").split("|").map((c) => c.trim());

export function RichText({ text }: { text: string }) {
  const lines = text.split("\n"), out: ReactNode[] = [];
  const item = /^\s*(?:[-*•]|(\d{1,2})[.)])\s+/;
  for (let i = 0; i < lines.length;) {
    const l = lines[i]!;
    if (!l.trim()) { i++; continue; }
    if (l.includes("|") && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) {
      const head = cells(l), rows: string[][] = [];
      for (i += 2; i < lines.length && lines[i]!.includes("|"); i++) rows.push(cells(lines[i]!));
      out.push(<div className="rt-scroll" key={i}><table><thead><tr>{head.map((c, k) => <th key={k}>{inline(c)}</th>)}</tr></thead><tbody>{rows.map((r, k) => <tr key={k}>{head.map((_, j) => <td key={j}>{inline(r[j] ?? "")}</td>)}</tr>)}</tbody></table></div>);
      continue;
    }
    const m = item.exec(l);
    if (m) {
      const list: string[] = [], numbered = m[1] !== undefined;
      for (; i < lines.length && item.test(lines[i]!); i++) list.push(lines[i]!.replace(item, ""));
      const li = list.map((x, k) => <li key={k}>{inline(x)}</li>);
      out.push(numbered ? <ol key={i} start={Number(m[1])}>{li}</ol> : <ul key={i}>{li}</ul>);
      continue;
    }
    const h = /^#{1,4}\s+(.*)/.exec(l);
    if (h) { out.push(<p key={i} className="rt-h">{inline(h[1]!)}</p>); i++; continue; }
    const para: string[] = [];
    for (; i < lines.length && lines[i]!.trim() && !item.test(lines[i]!) && !/^#{1,4}\s/.test(lines[i]!); i++) { if (para.length && lines[i]!.includes("|") && /^\s*\|?\s*:?-{2,}/.test(lines[i + 1] ?? "")) break; para.push(lines[i]!); }
    out.push(<p key={`p${i}`}>{para.map((x, k) => <Fragment key={k}>{k > 0 && <br />}{inline(x)}</Fragment>)}</p>);
  }
  return <div className="rt">{out}</div>;
}

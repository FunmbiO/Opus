import { useEffect, useMemo, useRef, useState } from "react";
import { Icon } from "./Icons";
import { useScrollLock } from "../scrollLock";

export interface Command { id: string; label: string; hint?: string; group: string; icon: string; run: () => void }

export function Palette({ commands, understand, onClose, onAsk }: { commands: Command[]; /** Plain requests the page can do itself, such as "test 250". */ understand: (q: string) => Command[]; onClose: () => void; onAsk: (q: string) => void }) {
  useScrollLock();
  const [q, setQ] = useState("");
  const [i, setI] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => { input.current?.focus({ preventScroll: true }); }, []);

  const items = useMemo(() => {
    const needle = q.trim().toLowerCase();
    const words = needle.split(/\s+/);
    const score = (c: Command) => { const l = c.label.toLowerCase(); return l.startsWith(needle) ? 0 : l.includes(needle) ? 1 : 2; };
    // Every word has to appear, in any order. With nothing typed, show places and actions, not every subscription and client.
    const list = needle ? commands.filter((c) => { const t = `${c.label} ${c.group}`.toLowerCase(); return words.every((w) => t.includes(w)); }).sort((a, b) => score(a) - score(b)).slice(0, 40)
      : commands.filter((c) => c.group === "Go to" || c.group === "Do");
    const asks: Command[] = q.trim().length > 2 ? [{ id: "ask-q", label: `Ask Opus: ${q.trim()}`, group: "Ask", icon: "ask", hint: "Enter", run: () => onAsk(q.trim()) }] : [];
    // Something the page can do itself comes first, then matches, then asking the model.
    const own = needle ? understand(q.trim()) : [];
    return [...own, ...(list.length && list.length < 40 && !q.trim().endsWith("?") ? [...list, ...asks] : [...asks, ...list])];
  }, [q, commands, onAsk, understand]);

  useEffect(() => setI(0), [q]);

  const go = (c?: Command) => { if (!c) return; onClose(); c.run(); };
  const key = (e: React.KeyboardEvent) => {
    if (e.key === "ArrowDown") { e.preventDefault(); setI((n) => Math.min(items.length - 1, n + 1)); }
    else if (e.key === "ArrowUp") { e.preventDefault(); setI((n) => Math.max(0, n - 1)); }
    else if (e.key === "Enter") { e.preventDefault(); go(items[i]); }
    else if (e.key === "Escape") onClose();
  };

  useEffect(() => { document.getElementById(`pal-${items[i]?.id}`)?.scrollIntoView({ block: "nearest" }); }, [i, items]);

  let last = "";
  return (
    <div className="scrim" onMouseDown={onClose}>
      <div className="palette" role="dialog" aria-modal="true" aria-label="Search and commands" onMouseDown={(e) => e.stopPropagation()}>
        <div className="pal-input">
          <Icon name="search" size={18} />
          <input ref={input} value={q} onChange={(e) => setQ(e.target.value)} onKeyDown={key} role="combobox" aria-expanded="true" aria-controls="pal-list" aria-activedescendant={items[i] ? `pal-${items[i]!.id}` : undefined} placeholder="Go somewhere, do something, or ask" aria-label="Command" />
          <kbd>Esc</kbd>
        </div>
        <div className="pal-list" role="listbox" id="pal-list" aria-label="Results">
          {items.length === 0 && <div className="pal-empty">Nothing matches. Press Enter on a longer phrase to ask Opus.</div>}
          {items.map((c, n) => {
            const head = c.group !== last ? c.group : null;
            last = c.group;
            return (
              <div key={c.id}>
                {head && <div className="pal-group">{head}</div>}
                <button id={`pal-${c.id}`} role="option" tabIndex={-1} aria-selected={n === i} className={n === i ? "pal-item on" : "pal-item"} onMouseEnter={() => setI(n)} onClick={() => go(c)}>
                  <Icon name={c.icon} size={18} /><span>{c.label}</span>{c.hint && <kbd>{c.hint}</kbd>}
                </button>
              </div>
            );
          })}
        </div>
      </div>
    </div>
  );
}

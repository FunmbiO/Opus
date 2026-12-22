/** The views inside a page. One row that scrolls sideways on a phone rather than wrapping. */
export function SubNav<T extends string>({ label, items, at, go }: { label: string; items: { id: T; label: string }[]; at: T; go: (id: T) => void }) {
  return (
    <nav className="subnav" aria-label={label}>
      {items.map((i) => <button key={i.id} aria-current={at === i.id ? "page" : undefined} className={at === i.id ? "on" : ""} onClick={() => go(i.id)}>{i.label}</button>)}
    </nav>
  );
}

import { useState } from "react";
import type { State } from "../types";
import { req } from "../api";

/** Who Opus has decided never needs a reply, and why. Every one can be put back with a tap. */
export function Senders({ s, onState }: { s: State; onState: (st: State) => void }) {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const live = s.mode === "live";
  const forget = async (addr: string) => {
    setBusy(addr); setErr("");
    try { onState(await req("POST", "senders/forget", { addr })); } catch (e) { setErr(e instanceof Error ? e.message : "That didn't work. Try again."); }
    setBusy("");
  };
  return (
    <section className="panel senders" aria-label="Senders Opus skips">
      <div className="panel-head"><h2>Who Opus won't write replies to</h2>{!live && <span className="sample">Sample</span>}</div>
      <p className="hint">Opus works this out itself from the mail: an unsubscribe link, a no-reply address, someone you have never written to, or drafts you dismissed. Nothing here needs your attention. If it got one wrong, put them back.</p>
      {s.senders.length === 0 && <p className="empty">Nothing yet. Opus will list senders here as it learns.</p>}
      <ul className="rows tight">
        {s.senders.map((x) => (
          <li className="brow" key={x.addr}>
            <div><strong>{x.addr}</strong><small className="soft"> {x.source === "you" ? "You said so." : x.reason}</small></div>
            <button className="btn small" disabled={!live || busy === x.addr} onClick={() => forget(x.addr)}>Draft replies again</button>
          </li>
        ))}
      </ul>
      {err && <p className="lock-err" role="alert">{err}</p>}
    </section>
  );
}

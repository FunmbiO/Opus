import { useState } from "react";
import type { State } from "../types";
import { req } from "../api";

const secs = (ms: number | null) => (ms === null ? "no data" : ms < 1000 ? `${ms} ms` : `${(ms / 1000).toFixed(1)} s`);
const usd = (n: number) => (n === 0 ? "$0" : n < 0.01 ? "under 1¢" : `$${n.toFixed(n < 1 ? 3 : 2)}`);

/** Which model does each job, what it cost this month and how long it takes. Lives in Settings, under System. */
export function Models({ s, onState }: { s: State; onState: (st: State) => void }) {
  const [busy, setBusy] = useState("");
  const [err, setErr] = useState("");
  const m = s.models;
  const live = s.mode === "live";
  const pick = async (job: string, tier: string) => {
    setBusy(job); setErr("");
    try { onState(await req("PUT", "router", { job, tier })); } catch (e) { setErr(e instanceof Error ? e.message : "That didn't work. Try again."); }
    setBusy("");
  };
  return (
    <section className="panel models" aria-label="Models">
      <div className="panel-head"><h2>Models and cost</h2>{!live && <span className="sample">Sample</span>}</div>
      <p className="hint">Sorting and reading use the fast model ({m.fast}); writing and planning use the strong one ({m.strong}). This month so far: {usd(m.totalUsd)}. You can move a job to the other one if a job feels too slow, too costly or not careful enough.</p>
      <details className="more"><summary>Choose a model for each job</summary><div className="mtable" role="table">
        <div className="mrow mhead" role="row"><span role="columnheader">Job</span><span role="columnheader">Model</span><span role="columnheader">Calls</span><span role="columnheader">Average</span><span role="columnheader">Cost</span></div>
        {m.jobs.map((j) => (
          <div className="mrow" role="row" key={j.job}>
            <span role="cell" className="mjob">{j.label}{j.changed && <small className="soft"> changed</small>}</span>
            <span role="cell">
              {j.model === "other" ? "other" : (
                <select className="inp" value={j.tier} disabled={!live || busy === j.job} aria-label={`Model for ${j.label}`} onChange={(e) => pick(j.job, e.target.value)}>
                  <option value="fast">Fast</option><option value="strong">Strong</option>
                </select>
              )}
            </span>
            <span role="cell" data-label="Calls">{j.calls}</span>
            <span role="cell" data-label="Average">{secs(j.avgMs)}</span>
            <span role="cell" data-label="Cost">{usd(j.costUsd)}</span>
          </div>
        ))}
      </div></details>
      {err && <p className="lock-err" role="alert">{err}</p>}
    </section>
  );
}

import { useEffect, useMemo, useRef, useState } from "react";
import type { OutlookData, Trajectory } from "../types";
import { cents } from "../format";

/**
 * Where a balance is heading. Everything after today is a projection, so it is drawn as a dotted line and never as the
 * solid line a page would use for something that has already happened. Point at it, or drag along it, for any day.
 */
interface Point { date: string; v: number; lo?: number; hi?: number }
interface ChartProps {
  points: Point[]; label: string; height: number; small?: boolean;
  limit?: { v: number; name: string } | null; ticks: string[]; marks?: string[];
  tickText: (d: string) => string; dayText: (d: string) => string;
}

const short = (d: string) => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", { month: "short", day: "numeric" });
const compact = (c: number) => {
  const v = Math.abs(c) / 100;
  return (c < 0 ? "-$" : "$") + (v >= 10_000 ? `${Math.round(v / 1000)}K` : Math.round(v).toLocaleString("en-CA"));
};

/** Round steps that give three to five lines. */
function scale(lo: number, hi: number): number[] {
  const raw = (hi - lo || 100) / 3, mag = Math.pow(10, Math.floor(Math.log10(raw)));
  const step = [1, 2, 2.5, 5, 10].map((k) => k * mag).find((v) => v >= raw)!;
  const out: number[] = [], first = Math.floor(lo / step), last = Math.ceil(hi / step);
  for (let k = first; k <= last; k++) out.push(k * step);
  return out;
}

function Projection({ points, label, limit, ticks, tickText, marks = [], height, dayText, small }: ChartProps) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [on, setOn] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setW(Math.round(el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);

  const ys = useMemo(() => {
    const vs = points.flatMap((p) => [p.v, p.lo ?? p.v, p.hi ?? p.v]);
    if (limit) vs.push(limit.v);
    const lo = Math.min(...vs), hi = Math.max(...vs), room = (hi - lo || 100) * 0.08;
    return small ? [lo - room, hi + room] : scale(Math.min(lo, 0), hi);
  }, [points, limit, small]);
  const y0 = ys[0]!, y1 = ys[ys.length - 1]!, end = points.length - 1;
  const left = small ? 6 : 54, right = 8, top = 10, bottom = 24;
  const x = (k: number) => left + (k / Math.max(1, end)) * (w - left - right);
  const y = (v: number) => top + (1 - (v - y0) / (y1 - y0 || 1)) * (height - top - bottom);
  const at = (k: number, v: number) => `${x(k).toFixed(1)} ${y(v).toFixed(1)}`;
  const path = (f: (p: Point) => number) => `M${points.map((p, k) => at(k, f(p))).join("L")}`;
  const band = points.some((p) => p.lo !== undefined);
  const range = () => `${path((p) => p.hi ?? p.v)}L${points.map((p, k) => at(k, p.lo ?? p.v)).reverse().join("L")}Z`;
  const low = points.reduce((a, p, k) => (p.v < points[a]!.v ? k : a), 0);
  // The minimum's name goes at whichever end the balance stays further away from.
  const room = (from: number, to: number) => Math.min(...points.slice(from, to).map((q) => Math.abs(q.v - (limit?.v ?? 0))));
  const third = Math.ceil(points.length / 3), clearRight = !limit || room(points.length - third, points.length) >= room(0, third);
  const indexOf = (d: string) => points.findIndex((p) => p.date === d);

  const move = (e: React.PointerEvent) => {
    const px = e.clientX - box.current!.getBoundingClientRect().left - left;
    setOn(Math.max(0, Math.min(end, Math.round((px / (w - left - right)) * end))));
  };
  const key = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    setOn((k) => Math.max(0, Math.min(end, (k ?? 0) + d)));
  };
  const p = on === null ? null : points[on]!;
  const said = p ?? points[0]!;

  return (
    <div className="chart" ref={box} style={{ height }} tabIndex={0} role="slider" aria-label={label} aria-valuemin={0} aria-valuemax={end} aria-valuenow={on ?? 0}
      aria-valuetext={`${dayText(said.date)}: ${cents(said.v, true)}`}
      onPointerMove={move} onPointerDown={move} onPointerLeave={() => setOn(null)} onPointerCancel={() => setOn(null)} onKeyDown={key} onBlur={() => setOn(null)}>
      {w > 0 && (
        <svg width={w} height={height} aria-hidden="true">
          {!small && ys.map((v) => (
            <g key={v}><line className="c-grid" x1={left} x2={w - right} y1={y(v)} y2={y(v)} /><text className="c-tick" x={left - 8} y={y(v) + 4} textAnchor="end">{compact(v)}</text></g>
          ))}
          {ticks.map((d) => {
            const k = indexOf(d);
            return k < 0 ? null : <text key={d} className="c-tick" x={x(k)} y={height - 6} textAnchor={k === 0 ? "start" : k === end ? "end" : "middle"}>{tickText(d)}</text>;
          })}
          {limit && <line className="c-limit" x1={left} x2={w - right} y1={y(limit.v)} y2={y(limit.v)} />}
          {limit && <text className="c-name" x={clearRight ? w - right : left + 4} y={y(limit.v) - 6} textAnchor={clearRight ? "end" : "start"}>{limit.name}</text>}
          {band && <path className="c-band" d={range()} />}
          <path className="c-line" d={path((q) => q.v)} />
          {marks.map((d) => { const k = indexOf(d); return k < 0 ? null : <path key={d} className="c-pay" d={`M${x(k)} ${height - bottom - 6}l4 7h-8z`} />; })}
          <circle className="c-dot" cx={x(0)} cy={y(points[0]!.v)} r="5" />
          {!band && low > 0 && !p && (
            <><circle className="c-dot hollow" cx={x(low)} cy={y(points[low]!.v)} r="4.5" />
              <text className="c-name strong" x={x(low) < 70 ? x(low) : x(low) - 9} y={y(points[low]!.v) + 17} textAnchor={x(low) < 70 ? "start" : "end"}>{cents(points[low]!.v, true)}</text></>
          )}
          {p && on !== null && <><line className="c-cross" x1={x(on)} x2={x(on)} y1={top} y2={height - bottom} /><circle className="c-dot" cx={x(on)} cy={y(p.v)} r="5" /></>}
        </svg>
      )}
      {p && on !== null && (
        <div className="c-tip" style={{ left: Math.max(0, Math.min(w - 176, x(on) - 88)) }}>
          <b>{cents(p.v, true)}</b><span>{dayText(p.date)}</span>
          {p.lo !== undefined && p.lo !== p.hi && <span>{cents(p.lo, true)} to {cents(p.hi!, true)}</span>}
        </div>
      )}
    </div>
  );
}

/** Chequing over the days ahead, against the minimum you want to keep. Small triangles are paydays. */
export function ProjectionChart({ o, days, small }: { o: OutlookData; days: number; small?: boolean }) {
  const points = useMemo(() => o.series.slice(0, days).map((p) => ({ date: p.date, v: p.expected })), [o.series, days]);
  const pays = useMemo(() => (o.paydays ?? []).map((p) => p.date), [o.paydays]);
  const limit = useMemo(() => (o.minBalanceSet ? { v: o.minBalance, name: `Minimum ${cents(o.minBalance, true)}` } : null), [o.minBalanceSet, o.minBalance]);
  if (points.length < 2) return null;
  const ticks = [0, 1 / 3, 2 / 3, 1].map((f) => points[Math.round((points.length - 1) * f)]!.date);
  return (
    <Projection points={points} small={small} height={small ? 132 : 240} ticks={ticks} marks={pays} limit={limit}
      tickText={(d) => (d === o.today ? "Today" : short(d))} dayText={short}
      label={`Projected chequing balance for the next ${days} days. Lowest in the next month: ${cents(o.low.balance, true)} on ${short(o.low.date)}.`} />
  );
}

const named = (d: string, how: "short" | "long") => new Date(`${d}T12:00:00`).toLocaleDateString("en-CA", how === "short" ? { month: "short" } : { month: "long", year: "numeric" });
/** A year out: the expected path, inside the range your own light and heavy weeks make possible. */
export function YearChart({ t, start, today }: { t: Trajectory; start: number; today: string }) {
  const points = useMemo(() => [{ date: today, v: start, lo: start, hi: start }, ...t.months.map((m) => ({ date: m.date, v: m.expected, lo: m.careful, hi: m.hopeful }))], [t, start, today]);
  return (
    <Projection points={points} height={240} ticks={points.filter((_, k) => k % 3 === 0).map((p) => p.date)} label="Projected chequing balance over the next year"
      tickText={(d) => (d === today ? "Today" : named(d, "short"))} dayText={(d) => (d === today ? "Today" : `End of ${named(d, "long")}`)} />
  );
}

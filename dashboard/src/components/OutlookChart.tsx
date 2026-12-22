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

/** Point at a chart, drag along it, or use the arrow keys: `on` is the day you are on. `at` turns a position into 0..1. */
function useScrub(end: number, at: (px: number, w: number) => number) {
  const box = useRef<HTMLDivElement>(null);
  const [w, setW] = useState(0);
  const [on, setOn] = useState<number | null>(null);
  useEffect(() => {
    const el = box.current!;
    const ro = new ResizeObserver(() => setW(Math.round(el.clientWidth)));
    ro.observe(el);
    return () => ro.disconnect();
  }, []);
  const inside = (k: number) => Math.max(0, Math.min(end, k));
  const move = (e: React.PointerEvent) => setOn(inside(Math.round(at(e.clientX - box.current!.getBoundingClientRect().left, w) * end)));
  const off = () => setOn(null);
  const key = (e: React.KeyboardEvent) => {
    const d = e.key === "ArrowRight" ? 1 : e.key === "ArrowLeft" ? -1 : 0;
    if (!d) return;
    e.preventDefault();
    setOn((k) => inside((k ?? 0) + d));
  };
  const hands = {
    ref: box, tabIndex: 0, role: "slider", "aria-valuemin": 0, "aria-valuemax": end, "aria-valuenow": on ?? 0,
    onPointerMove: move, onPointerDown: move, onPointerLeave: off, onPointerCancel: off, onKeyDown: key, onBlur: off,
  };
  return { w, on, hands };
}

function Projection({ points, label, limit, ticks, tickText, marks = [], height, dayText, small }: ChartProps) {
  const left = small ? 6 : 54, right = 8, top = 10, bottom = 24;
  const { w, on, hands } = useScrub(points.length - 1, (px, w) => (px - left) / (w - left - right));

  const ys = useMemo(() => {
    const vs = points.flatMap((p) => [p.v, p.lo ?? p.v, p.hi ?? p.v]);
    if (limit) vs.push(limit.v);
    const lo = Math.min(...vs), hi = Math.max(...vs), room = (hi - lo || 100) * 0.08;
    return small ? [lo - room, hi + room] : scale(Math.min(lo, 0), hi);
  }, [points, limit, small]);
  const y0 = ys[0]!, y1 = ys[ys.length - 1]!, end = points.length - 1;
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

  const p = on === null ? null : points[on]!;
  const said = p ?? points[0]!;

  return (
    <div className="chart" style={{ height }} aria-label={label} aria-valuetext={`${dayText(said.date)}: ${cents(said.v, true)}`} {...hands}>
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

const BLOCKS = [10, 20, 25, 50, 100, 200, 250, 500, 1000, 2000, 2500, 5000, 10_000, 25_000, 50_000, 100_000].map((d) => d * 100);
const TALLEST = 21;

/**
 * The next 30 days, one column a day, built from blocks of money: count them and you know the balance. The dim blocks at
 * the bottom are the minimum you keep. `less` takes a purchase made today off every day, which is exactly what buying
 * from chequing does.
 */
export function BlockChart({ o, less = 0, small }: { o: OutlookData; less?: number; small?: boolean }) {
  const all = o.series.slice(0, 30), points = all.map((p) => ({ date: p.date, v: p.expected - less }));
  const { w, on, hands } = useScrub(points.length - 1, (px, w) => px / w);
  if (points.length < 2) return null;
  // The block size comes from the balances before the purchase, so testing one never changes the scale.
  const high = Math.max(...all.map((p) => p.expected), 0), deep = Math.max(0, -Math.min(...points.map((p) => p.v)));
  const block = BLOCKS.find((b) => Math.max(high, deep) / b <= TALLEST) ?? Math.max(high, deep) / TALLEST;
  const min = o.minBalanceSet ? o.minBalance : 0, kept = Math.round(min / block);
  const count = (v: number) => (v === 0 ? 0 : Math.max(1, Math.floor(Math.abs(v) / block)));
  const up = Math.max(...all.map((p) => count(Math.max(0, p.expected)))), down = Math.min(TALLEST, count(deep));
  const size = small ? 4 : 5, step = size + 2, top = small ? 4 : 24, base = top + up * step, height = base + down * step + 28;
  const pitch = w / points.length, x = (k: number) => (k + 0.5) * pitch;
  const col = (k: number, from: number, to: number) => (to === from ? "" : `M${x(k).toFixed(1)} ${base - from * step}V${base - to * step}`);
  const low = points.reduce((a, p, k) => (p.v < points[a]!.v ? k : a), 0);
  const d = { kept: "", free: "", low: "", under: "", on: "" };
  points.forEach((p, k) => {
    const n = count(p.v), under = p.v < min || p.v < 0;
    if (k === on) d.on += col(k, 0, p.v < 0 ? -Math.min(n, down) : n);
    else if (under) d.under += col(k, 0, p.v < 0 ? -Math.min(n, down) : n);
    else { const floor = Math.min(kept, n); d.kept += col(k, 0, floor); d[k === low ? "low" : "free"] += col(k, floor, n); }
  });
  const p = on === null ? null : points[on]!, said = p ?? points[0]!, paydays = new Set((o.paydays ?? []).map((q) => q.date));
  const bad = points[low]!.v < min || points[low]!.v < 0, lowX = Math.max(small ? 62 : 100, Math.min(w - 54, x(low)));
  return (
    <div className={small ? "chart blocks small" : "chart blocks"} style={{ height }} {...hands}
      aria-label={`Chequing for each of the next ${points.length} days, one block for every ${cents(block, true)}. Lowest: ${cents(points[low]!.v, true)} on ${short(points[low]!.date)}.${min > 0 ? ` You keep at least ${cents(min, true)}.` : ""}`}
      aria-valuetext={`${said.date === o.today ? "Today" : short(said.date)}: ${cents(said.v, true)}`}>
      {w > 0 && (
        <svg width={w} height={height} aria-hidden="true" strokeWidth={(pitch * 0.76).toFixed(1)} strokeDasharray={`${size} 2`}>
          {(["kept", "free", "under", "low", "on"] as const).map((k) => d[k] && <path key={k} className={`b-${k}`} d={d[k]} />)}
          {down === 0 && points.map((q, k) => paydays.has(q.date) && <path key={q.date} className="c-pay" d={`M${x(k)} ${base + 3}l4 6h-8z`} />)}
          {!small && <text className="b-text" x={w} y="13" textAnchor="end">1 block = {compact(block)}</text>}
          <text className="b-text" x="0" y={height - 3}>today</text>
          <text className={bad ? "b-text bad" : "b-text strong"} x={lowX} y={height - 3} textAnchor="middle">{cents(points[low]!.v, true)} {short(points[low]!.date)}</text>
        </svg>
      )}
      {p && on !== null && <div className="c-tip" style={{ left: Math.max(0, Math.min(w - 132, x(on) - 66)) }}><b>{cents(p.v, true)}</b><span>{p.date === o.today ? "Today" : short(p.date)}{paydays.has(p.date) ? ", payday" : ""}</span></div>}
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

import { SHAPES } from "../opening/shapes";
import { FIT, FULL, SMALL } from "./markPaths";

/**
 * The Opus mark: a snake closing on its own tail (the o) with a half note looped through it (the p). The small weight is plain
 * and heavier, for the menu and other small places. "full" carries the inscription and needs about 90px or more.
 * The shapes come from scripts/mark, the colours from theme.css. The gaps are cut out, so it sits on any background.
 */
export function Mark({ full = false, size = 32, className = "", title = "Opus" }: { full?: boolean; size?: number; className?: string; title?: string }) {
  const m = full ? FULL : SMALL;
  return (
    <svg className={`mark ${className}`} viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={title}>
      <path className="mark-note" d={m.note + m.dot} />
      <path className="mark-snake" d={m.snake} />
      <path className="mark-note" d={m.eye} />
    </svg>
  );
}

const [X0, Y0, X1, Y1] = SHAPES.box as [number, number, number, number];
const [, US_X, US_Y] = SHAPES.usT as [number, number, number];
const [DOT_X, DOT_Y, DOT_R] = SHAPES.dot as [number, number, number];

/** The whole word, exactly as the opening leaves it: the full mark, "us" and a full stop. */
export function Word({ className = "", title = "Opus" }: { className?: string; title?: string }) {
  return (
    <svg className={`mark ${className}`} viewBox={`${X0} ${Y0} ${X1 - X0} ${Y1 - Y0}`} role="img" aria-label={title}>
      <g transform={`scale(${1 / FIT[0]}) translate(${-FIT[1]} ${-FIT[2]})`}>
        <path className="mark-note" d={FULL.note} />
        <path className="mark-snake" d={FULL.snake} />
        <path className="mark-note" d={FULL.eye} />
      </g>
      <g className="mark-snake" transform={`translate(${US_X} ${US_Y})`}>{SHAPES.us.map((d) => <path key={d} d={d} />)}</g>
      <circle className="mark-note" cx={DOT_X} cy={DOT_Y} r={DOT_R} />
    </svg>
  );
}

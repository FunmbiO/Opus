import { useId } from "react";
import { CAR_BOLD, CAR_FULL, CLIP_X, HALO, RING_BOLD, RING_FULL } from "./omarkPaths";

/**
 * The Opus mark: a fine open ring with the Opus car driving through the gap. The car passes in front of the ring's
 * thin side and behind its thick left stroke. "bold" is the heavier version that stays readable at small sizes
 * (nav, favicon). The shapes come from scripts/make-logo.mjs, the colours from theme.css. The car's dark edge uses --mark-knock, so it matches
 * whatever the mark sits on.
 */
export function OMark({ bold = false, size = 32, className = "", title = "Opus" }: { bold?: boolean; size?: number; className?: string; title?: string }) {
  const id = useId().replace(/:/g, "");
  const o = `#o${id}`, v = `#v${id}`;
  return (
    <svg className={`omark ${className}`} viewBox="0 0 100 100" width={size} height={size} role="img" aria-label={title}>
      <defs>
        <clipPath id={`l${id}`}><rect x="0" y="0" width={CLIP_X} height="100" /></clipPath>
        <path id={`o${id}`} d={bold ? RING_BOLD : RING_FULL} />
        <path id={`v${id}`} d={bold ? CAR_BOLD : CAR_FULL} />
      </defs>
      <use href={o} className="omark-ring" />
      <g className="omark-car">
        <use href={v} className="omark-halo" strokeWidth={bold ? HALO.bold : HALO.full} strokeLinejoin="round" />
        <use href={v} className="omark-body" />
      </g>
      <use href={o} className="omark-ring" clipPath={`url(#l${id})`} />
    </svg>
  );
}

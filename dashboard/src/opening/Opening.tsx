import { useEffect, useLayoutEffect, useRef, useState, type RefObject } from "react";
import { useScrollLock } from "../scrollLock";
import { LENGTH, makeFilm, shortAt, type Colours } from "./film";

const SEEN = "opus-opening";
/** The whole film once per device, then the short one. If the browser won't remember, always the short one. */
const seenBefore = () => { try { return localStorage.getItem(SEEN) === "seen"; } catch { return true; } };
const remember = () => { try { localStorage.setItem(SEEN, "seen"); } catch { /* private mode */ } };

/** Canvas can't use light-dark(), so ask the browser what each colour in theme.css comes to right now. */
function coloursFrom(el: HTMLElement): Colours {
  const probe = el.appendChild(document.createElement("i"));
  const read = (name: string) => { probe.style.color = `var(${name})`; return getComputedStyle(probe).color; };
  const found = { ground: read("--paper"), snake: read("--mark-snake"), note: read("--mark-note"), moon: read("--mark-moon") };
  probe.remove();
  return found;
}

/** Keeps a canvas the size of the screen and gives back a function that draws the frame at t seconds. Null if there is no canvas to draw on. */
function useFilm(canvas: RefObject<HTMLCanvasElement | null>, first: number) {
  const show = useRef<((t: number) => void) | null>(null);
  useLayoutEffect(() => {
    const cv = canvas.current, ctx = cv?.getContext("2d");
    if (!cv || !ctx) return;
    const film = makeFilm(ctx, () => coloursFrom(cv.parentElement!));
    let now = first;
    const draw = (t: number) => { now = t; film.paint(cv.width, cv.height, t); };
    const fit = () => {
      const sharp = Math.min(2, window.devicePixelRatio || 1); // beyond 2 the eye gains nothing and the phone works twice as hard
      cv.width = Math.max(1, Math.round(cv.clientWidth * sharp)); cv.height = Math.max(1, Math.round(cv.clientHeight * sharp));
      film.recolour(); draw(now);
    };
    fit();
    window.addEventListener("resize", fit);
    show.current = draw;
    return () => { window.removeEventListener("resize", fit); show.current = null; };
  }, [canvas, first]);
  return show;
}

/** While Opus fetches your numbers: the light, waiting exactly where the launch screen left it and the opening picks it up. */
export function OpeningLight() {
  const canvas = useRef<HTMLCanvasElement>(null);
  useFilm(canvas, 0);
  return <div className="opening waiting" role="status" aria-label="Opening Opus"><canvas ref={canvas} /></div>;
}

/**
 * Plays over the app, then fades to it. A tap or any key skips it. Under "reduce motion" it is one still picture, briefly.
 * `replay` plays the whole film again, whatever this device has seen.
 */
export function Opening({ onDone, replay = false }: { onDone: () => void; replay?: boolean }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  const [still] = useState(() => window.matchMedia("(prefers-reduced-motion: reduce)").matches);
  const [long] = useState(() => replay || !seenBefore());
  const [leaving, setLeaving] = useState(false);
  const show = useFilm(canvas, still ? LENGTH.full : long ? 0 : shortAt(0));
  const leave = useRef(() => {}), skip = useRef(() => {});
  const done = useRef(onDone);
  useScrollLock(!leaving);
  done.current = onDone;

  useEffect(() => {
    let frame = 0, clock = 0, last = 0, gone: ReturnType<typeof setTimeout> | undefined;
    const length = long ? LENGTH.full : LENGTH.short;
    leave.current = () => {
      if (gone) return;
      cancelAnimationFrame(frame); remember(); setLeaving(true);
      gone = setTimeout(() => done.current(), 620);
    };
    const tick = (ms: number) => {
      clock += last ? Math.min(0.1, (ms - last) / 1000) : 0; // a phone that was busy carries on, it doesn't jump
      last = ms;
      try { show.current!(long ? clock : shortAt(clock)); } catch { leave.current(); return; } // never let a picture keep you out of the app
      if (clock >= length) leave.current(); else frame = requestAnimationFrame(tick);
    };
    if (!still) frame = requestAnimationFrame(tick);
    const atMost = setTimeout(() => leave.current(), still ? 900 : (length + 4) * 1000);
    const opened = performance.now();
    skip.current = () => { if (performance.now() - opened > 350) leave.current(); }; // not the tap that opened the app
    const key = () => skip.current();
    window.addEventListener("keydown", key);
    return () => { cancelAnimationFrame(frame); clearTimeout(atMost); clearTimeout(gone); window.removeEventListener("keydown", key); };
  }, [long, still, show]);

  return <div className={leaving ? "opening leaving" : "opening"} data-film={still ? "still" : long ? "full" : "short"} onClick={() => skip.current()} aria-hidden="true"><canvas ref={canvas} /></div>;
}

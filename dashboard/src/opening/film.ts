import { SHAPES as F } from "./shapes";

/*
 * The opening, as a function of time: paint(width, height, t) draws the one frame at t seconds and remembers nothing, so it can
 * be played, skipped or jumped to anywhere.
 *
 * The story: a small light, and a snake that wants it. It misses and closes on its own tail, which makes the o. The light goes
 * round three times and the skin behind it changes (scales, signs, words). The ring says "o", the sound runs on into a half note
 * that loops through the ring, which makes the p, and the light passes under the last two letters and becomes the full stop.
 *
 * Everything is in the drawing's own units: the ring is centred on 72,82 with a radius of 50. The shapes come from scripts/mark.
 */

/** When each beat starts, in seconds. */
const T = { bite: 2.45, shed: 2.6, lap: 1.12, voice: 6.05, write: 6.55, written: 7.6, set: 7.45, land: 9.15, end: 10.4 };
/** The note is solid from here on. */
const SOLID = T.set + 0.75;

/** How long each version lasts, in seconds. */
export const LENGTH = { full: T.end, short: 3.6 };
/** The short version is the same film played faster in places: [seconds on the clock, seconds into the film]. */
const SHORT: [number, number][] = [[0, 0.2], [0.9, 2.45], [1.5, 6.05], [2.25, 7.8], [3.1, 9.2], [3.6, 10.4]];
/** Where the short version is in the film after s seconds. */
export function shortAt(s: number): number {
  let i = 1;
  while (i < SHORT.length - 1 && s > SHORT[i]![0]) i++;
  const [a, b] = [SHORT[i - 1]!, SHORT[i]!];
  return mix(a[1], b[1], seg(s, a[0], b[0]));
}

export interface Colours { ground: string; snake: string; note: string; moon: string }
type Ctx = CanvasRenderingContext2D;
type XY = [number, number];

// ---------------------------------------------------------------- small tools
const TAU = Math.PI * 2, RAD = Math.PI / 180, CX = 72, CY = 82, R = 50;
const cl = (x: number, a = 0, b = 1) => (x < a ? a : x > b ? b : x);
const seg = (t: number, a: number, b: number) => cl((t - a) / (b - a));
const mix = (a: number, b: number, u: number) => a + (b - a) * u;
const smooth = (u: number) => u * u * (3 - 2 * u);
const ease = (u: number) => 0.5 - Math.cos(Math.PI * u) / 2;
const on = (deg: number, r: number): XY => [CX + r * Math.cos(deg * RAD), CY + r * Math.sin(deg * RAD)];
const bezier = (a: XY, b: XY, c: XY, d: XY, u: number): XY => {
  const v = 1 - u, f = (i: 0 | 1) => v * v * v * a[i] + 3 * v * v * u * b[i] + 3 * v * u * u * c[i] + u * u * u * d[i];
  return [f(0), f(1)];
};

// ---------------------------------------------------------------- the snake's way in: the ring itself, then a long bend off the screen
const WAY = (() => {
  const out: [number, number, number][] = [];
  let [x, y] = on(F.neck, R), h = F.neck + 90;
  for (let s = 0; s <= 1200; s++) {
    out.push([x, y, h]);
    const u = cl((s - F.XL) / 150);
    const bend = s < F.XL ? 1 / R : ((1 - u) * (1 - u)) / R + Math.sin((s - F.XL) / 34) * 0.017 * u;
    x -= Math.cos(h * RAD); y -= Math.sin(h * RAD); h -= bend / RAD;
  }
  return out;
})();
/** A point s units behind the closed ring's throat, with the direction of travel. */
const along = (s: number): [number, number, number] => {
  if (s < 0) { const g = F.neck - s / R / RAD; return [...on(g, R), g + 90]; }
  const i = Math.min(1198, Math.floor(s)), u = s - i, p = WAY[i]!, q = WAY[i + 1]!;
  return [mix(p[0], q[0], u), mix(p[1], q[1], u), mix(p[2], q[2], u)];
};
/** How far the head still has to go, and how wide its mouth is open. The second part is a run-up, so it starts out of sight on the tallest phone. */
const toGo = (t: number) => 560 * (1 - Math.pow(ease(seg(t, 0.2, T.bite)), 0.86)) + 130 * Math.pow(1 - seg(t, 0.2, 1.1), 2);
const jaw = (t: number) => (t < T.bite + 0.25 ? 17 * ease(seg(t, 0.9, 1.9)) * (1 - ease(seg(t, 2.05, T.bite + 0.25))) : 0);

// ---------------------------------------------------------------- the light: one point with one unbroken path
const START = -41;
/** Laps of the light so far, 0 to 3, and how far the ring has turned underneath it. */
const laps = (t: number) => { const u = seg(t, T.shed, T.shed + 3 * T.lap); return 3 * mix(u, ease(u), 0.55); };
const spin = (t: number) => 360 * ease(seg(t, T.bite, T.voice + 0.1));
const notePath = F.path as XY[];
const noteAt = (u: number): XY => {
  const x = cl(u) * 150, i = Math.min(149, Math.floor(x)), p = notePath[i]!, q = notePath[i + 1]!;
  return [mix(p[0], q[0], x - i), mix(p[1], q[1], x - i)];
};
const pen = (u: number) => mix(u, u * u, 0.35);
const penBack = (v: number) => { let a = 0, b = 1; for (let i = 0; i < 14; i++) { const m = (a + b) / 2; if (pen(m) < v) a = m; else b = m; } return a; };
const DOT: XY = [F.dot[0]!, F.dot[1]!];

function light(t: number): XY {
  if (t < T.shed) {
    const h = toGo(t) - 84, s = Math.min(262, h) - 5 * Math.exp(-Math.abs(h - 262) / 16), [x, y, d] = along(s), q = ease(seg(t, 1.75, T.shed));
    return s > 0 ? [x, y] : on(mix(d - 90, START, q), R + 18 * q);
  }
  if (t < T.voice) return on(START + laps(t) * 360 + spin(t), 68);
  if (t < T.write) return bezier(on(START, 68), on(-26, 84), [84, 62], notePath[0]!, ease(seg(t, T.voice - 0.02, T.write)));
  if (t < T.written) return noteAt(pen(seg(t, T.write, T.written)));
  const foot = notePath[150]!, u = seg(t, T.written, T.land);
  return bezier(foot, [foot[0], 244], [DOT[0] + 6, 232], DOT, 1 - Math.pow(1 - u, 2) * (1 + 0.95 * u));
}
const LIGHT = 4.4;
const lightSize = (t: number) => (t < T.written ? LIGHT : mix(LIGHT, F.dot[2]!, ease(seg(t, T.written + 0.5, T.land + 0.1))));

// ---------------------------------------------------------------- the voice
const RAYS = 72;
/** The length of ray i of the "o" that goes round the ring. It makes way where the note crosses it. */
function ray(i: number, deg: number, t: number): number {
  const u = i / RAYS;
  const near = (at: number, when: number) => Math.exp(-Math.pow((((deg - at + 540) % 360) - 180) / 20, 2)) * ease(seg(t, when - 0.22, when + 0.05));
  const loud = 1.5 + 17 * Math.pow(Math.sin(Math.PI * Math.pow(cl(u * 0.98 + 0.02), 0.8)), 1.1);
  return loud * Math.pow(Math.sin(Math.PI * seg(t, T.voice + u * 0.55, T.voice + 1.05 + u * 0.55)), 1.3) * (1 - near(30, 6.8)) * (1 - near(-32, 7.2));
}
/** The note, cut edge to edge into slices in the order it is written. Each voice line is one slice, so it can only ever fill the letter. */
const SLICES = (F.sec as number[][]).slice(1).map((b, i) => ({
  corners: [...F.sec[i]!, ...b] as number[], top: Math.min(F.sec[i]![1]!, F.sec[i]![3]!, b[1]!, b[3]!),
  u: (F.su[i]! + F.su[i + 1]!) / 2, when: T.write + (T.written - T.write) * penBack((F.su[i]! + F.su[i + 1]!) / 2),
}));
/** How much of slice s shows: [across the letter, along it, has the light been here]. */
function voice(s: (typeof SLICES)[number], t: number): [number, number, number] {
  const here = ease(seg(t, s.when - 0.02, s.when + 0.32)), set = ease(seg(t, T.set + s.u * 0.25, T.set + 0.5 + s.u * 0.25));
  const loud = s.u < 0.7 ? 0.42 + 0.5 * Math.sin(Math.PI * Math.pow(s.u / 0.7, 0.9)) : 0.42 + 0.12 * Math.sin((s.u - 0.7) * 40);
  return [mix(loud, 1, set) * here, mix(0.4, 1.12, set), here];
}
function traceSlice(c: Ctx, q: number[], across: number, deep: number) {
  const f = (1 - deep) / 2, e = (1 - across) / 2;
  const p = (u: number, v: number): XY => [mix(mix(q[0]!, q[4]!, v), mix(q[2]!, q[6]!, v), u), mix(mix(q[1]!, q[5]!, v), mix(q[3]!, q[7]!, v), u)];
  c.moveTo(...p(e, f)); c.lineTo(...p(1 - e, f)); c.lineTo(...p(1 - e, 1 - f)); c.lineTo(...p(e, 1 - f)); c.closePath();
}

// ---------------------------------------------------------------- the camera: one slow move, no cuts
function camera(t: number, W: number, H: number) {
  const [x0, y0, x1, y1] = F.box as [number, number, number, number];
  const ring = [CX, CY, Math.min(W / 178, H / 200)], both = [97, 104, Math.min(W / 226, H / 250)];
  const word = [(x0 + x1) / 2, (y0 + y1) / 2, Math.min((W * 0.88) / (x1 - x0), (H * 0.62) / (y1 - y0))];
  const u = ease(seg(t, T.voice - 0.1, T.written)), v = ease(seg(t, T.written - 0.55, T.land - 0.45));
  const at = (i: number) => mix(mix(ring[i]!, both[i]!, u), word[i]!, v);
  const zoom = Math.exp(mix(Math.log(mix(ring[2]!, both[2]!, u)), Math.log(word[2]!), v)) * (1 - 0.07 * (1 - ease(seg(t, 0, T.voice))));
  return { x: at(0), y: at(1), zoom };
}

/** Where the light waits before anything moves, on a screen this size. The launch screens are drawn from this (scripts/make-icons.mjs). */
export function lightAtRest(W: number, H: number) {
  const { x, y, zoom } = camera(0, W, H), p = light(0);
  return { x: W / 2 + (p[0] - x) * zoom, y: H / 2 + (p[1] - y) * zoom, r: LIGHT * zoom };
}

/** Sets up the paths and two spare layers once, and returns the function that draws a frame. */
export function makeFilm(ctx: Ctx, colours: () => Colours) {
  const P = (d: string) => new Path2D(d);
  const G = { gillUp: P(F.gu), gillLo: P(F.gl), up: P(F.up), lo: P(F.lo), eye: P(F.eye), note: P(F.p), us: F.us.map(P), scaled: P(F.pat.scaled), symbols: P(F.pat.symbols), engraved: P(F.pat.engraved) };
  const layer = () => { const cv = document.createElement("canvas"); return { cv, c: cv.getContext("2d")! }; };
  const main = layer(), ring = layer();
  let col = colours();

  const wedge = (c: Ctx, a: number, b: number, f: () => void) => { c.save(); c.beginPath(); c.moveTo(CX, CY); c.arc(CX, CY, 400, a * RAD, b * RAD); c.closePath(); c.clip(); f(); c.restore(); };
  const band = (c: Ctx, y0: number, y1: number, f: () => void) => { c.save(); c.beginPath(); c.rect(-600, y0, 1600, y1 - y0); c.clip(); f(); c.restore(); };
  const erase = (c: Ctx, f: () => void) => { c.globalCompositeOperation = "destination-out"; f(); c.globalCompositeOperation = "source-over"; };
  /** Clears a shape and a margin round it, so what is drawn over it later has a clean gap. */
  const clear = (c: Ctx, p: Path2D, width: number) => erase(c, () => { c.lineWidth = width; c.lineJoin = "round"; c.stroke(p); c.fill(p, "evenodd"); });
  const turned = (c: Ctx, deg: number, f: () => void) => { const [x, y] = F.hinge as XY; c.save(); c.translate(x, y); c.rotate(deg * RAD); c.translate(-x, -y); f(); c.restore(); };

  // ---- the snake. One body, drawn by the same code whether it is swimming or closed.
  const profile = (a: number[], x: number) => { const u = cl(x / F.XL) * 120, i = Math.min(119, Math.floor(u)); return mix(a[i]!, a[i + 1]!, u - i); };
  function bodyAt(s: number) {
    const settled = smooth(cl(1 - s / 60));
    const p = (x: number, f: (half: number, x: number) => number): XY => {
      const [px, py, h] = along(s + F.XL - x), n = (h - 90) * RAD, d = profile(F.off, x) * settled + f(profile(F.hw, x), x);
      return [px + d * Math.cos(n), py + d * Math.sin(n)];
    };
    const ribbon = (a: number, b: number, n: number, f: (w: number, x: number) => number, g: (w: number, x: number) => number) => {
      const path = new Path2D(), there: XY[] = [], back: XY[] = [];
      for (let i = 0; i <= n; i++) { const x = mix(a, b, i / n); there.push(p(x, f)); back.push(p(x, g)); }
      there.concat(back.reverse()).forEach((v, i) => (i ? path.lineTo(...v) : path.moveTo(...v)));
      path.closePath();
      return path;
    };
    const xa = F.XL * 0.25, xb = F.XL - 10, line = (w: number) => -w + 2 * w * F.BW, ticks = new Path2D();
    for (let x = xa + 8; x < xb - 4;) {
      const w = 2 * profile(F.hw, x);
      ticks.moveTo(...p(x, (h) => -h - 1)); ticks.lineTo(...p(x + w * 0.09, (h) => -h + 2 * h * (F.BW + 0.02)));
      x += Math.max(2.2, w * 0.27);
    }
    return { body: ribbon(0, F.XL, 150, (w) => w, (w) => -w), belly: ribbon(xa, xb, 130, line, (w, x) => line(w) + 0.95 * Math.min(1, (x - xa) / 16, (xb - x) / 7)), ticks };
  }
  const CLOSED = bodyAt(0);
  function snake(c: Ctx, b: ReturnType<typeof bodyAt>, s: number, open: number, skin?: () => void) {
    c.fillStyle = col.snake; c.fill(b.body);
    erase(c, () => { c.fill(b.belly); c.lineWidth = 0.84; c.lineCap = "butt"; c.stroke(b.ticks); skin?.(); });
    const [x, y, h] = along(s), [nx, ny] = on(F.neck, R);
    c.save(); c.translate(x, y); c.rotate((h - F.neck - 90) * RAD); c.translate(-nx, -ny);
    wedge(c, -134, -30, () => { turned(c, open * 0.45, () => clear(c, G.lo, 3)); turned(c, -open * 0.55, () => clear(c, G.up, 3)); });
    turned(c, open * 0.45, () => { c.fillStyle = col.snake; c.fill(G.lo, "evenodd"); erase(c, () => c.fill(G.gillLo)); });
    turned(c, -open * 0.55, () => { c.fillStyle = col.snake; c.fill(G.up, "evenodd"); erase(c, () => c.fill(G.gillUp)); c.fillStyle = col.note; c.fill(G.eye); });
    c.restore();
  }
  const SKINS = [null, G.scaled, G.symbols, G.engraved];
  /** The pattern on its back: the new one behind the light, the old one ahead of it. */
  function skin(c: Ctx, t: number) {
    const v = laps(t);
    if (v <= 0) return;
    if (v >= 3) { c.fill(G.engraved, "evenodd"); return; }
    const n = Math.floor(v), u = v - n, at = START + u * 360, put = (p?: Path2D | null) => { if (p) c.fill(p, "evenodd"); };
    if (u > 0.001) wedge(c, START, at, () => put(SKINS[n + 1]));
    if (u < 0.999) wedge(c, at, START + 360, () => put(SKINS[n]));
  }

  // ---- the note
  function note(c: Ctx, t: number) {
    c.fillStyle = col.note;
    if (t >= SOLID) { c.fill(G.note); return; }
    c.save(); c.clip(G.note); c.beginPath();
    for (const s of SLICES) { const [across, deep] = voice(s, t); if (across > 0.01) traceSlice(c, s.corners, across, deep); }
    c.fill(); c.restore();
  }
  function noteGap(c: Ctx, t: number) {
    if (t >= SOLID) { clear(c, G.note, 7.6); return; }
    erase(c, () => {
      c.lineJoin = "round";
      for (const s of SLICES) {
        const here = voice(s, t)[2];
        if (here < 0.01 || s.top > CY + 5) continue;
        c.beginPath(); traceSlice(c, s.corners, here, 1); c.lineWidth = 7.6 * here; c.stroke(); c.fill();
      }
    });
  }

  // ---- the light, and a fine line behind it
  function glow(c: Ctx, t: number) {
    const r = lightSize(t), [x, y] = light(t);
    c.fillStyle = c.strokeStyle = col.note;
    if (t > 0.8 && t < T.land + 0.3) {
      c.lineCap = "butt";
      let a = [x, y] as XY;
      for (let n = 1; n < 46; n++) {
        const b = light(Math.max(0.2, t - n * 0.0062));
        c.globalAlpha = 0.75 * Math.pow(1 - n / 46, 1.6); c.lineWidth = Math.min(r, 5) * 1.1 * (1 - n / 46);
        c.beginPath(); c.moveTo(...a); c.lineTo(...b); c.stroke();
        a = b;
      }
      c.globalAlpha = 1;
    }
    c.beginPath(); c.arc(x, y, r, 0, TAU); c.fill();
  }
  /** The last two letters come up as the light passes under them. */
  function lastLetters(c: Ctx, t: number) {
    const [, x, y] = F.usT as [number, number, number];
    c.save(); c.translate(x, y); c.fillStyle = col.snake;
    if (t < T.land + 0.3) {
      const edge = light(t)[0] - x + mix(-14, 60, ease(seg(t, T.written + 0.3, T.land + 0.25))), g = c.createLinearGradient(edge - 46, 0, edge, 0);
      g.addColorStop(0, col.snake); g.addColorStop(1, col.snake.replace(/^rgb\(([^)]+)\)$/, "rgba($1, 0)"));
      c.fillStyle = g;
    }
    for (const p of G.us) c.fill(p);
    c.restore();
  }

  function paint(W: number, H: number, t: number) {
    for (const { cv } of [main, ring]) if (cv.width !== W || cv.height !== H) { cv.width = W; cv.height = H; }
    const cam = camera(t, W, H), reset = (c: Ctx) => c.setTransform(1, 0, 0, 1, 0, 0);
    const view = (c: Ctx) => c.setTransform(cam.zoom, 0, 0, cam.zoom, W / 2 - cam.x * cam.zoom, H / 2 - cam.y * cam.zoom);
    reset(ctx); ctx.fillStyle = col.ground; ctx.fillRect(0, 0, W, H); view(ctx);

    // The bite closes the ring and it fills like a moon. The light takes the red with it as it dives through.
    const moon = ease(seg(t, T.bite - 0.05, T.bite + 0.95)) * (1 - ease(seg(t, T.voice, T.write + 0.25)));
    if (moon > 0) { ctx.fillStyle = col.moon; ctx.globalAlpha = Math.min(1, moon * 2); ctx.beginPath(); ctx.arc(CX, CY, 35.2 * moon, 0, TAU); ctx.fill(); ctx.globalAlpha = 1; }
    if (t > T.voice && t < T.voice + 1.65) {
      ctx.strokeStyle = col.snake; ctx.lineCap = "round"; ctx.lineWidth = 1.25;
      for (let i = 0; i < RAYS; i++) {
        const a = -90 + (i * 360) / RAYS, h = ray(i, a, t);
        if (h < 0.25) continue;
        ctx.beginPath(); ctx.moveTo(...on(a, 65)); ctx.lineTo(...on(a, 65 + h)); ctx.stroke();
      }
    }

    const L = main.c, K = ring.c;
    reset(L); L.clearRect(0, 0, W, H); view(L);
    if (t < T.bite) snake(L, bodyAt(toGo(t)), toGo(t), jaw(t));
    else {
      const linked = t >= T.write;
      // The note goes behind the ring below its middle and in front of it above. The light threads through with it.
      if (linked) band(L, CY, 700, () => { note(L, t); glow(L, t); clear(L, CLOSED.body, 7.6); });
      reset(K); K.clearRect(0, 0, W, H); view(K); K.translate(CX, CY); K.rotate(spin(t) * RAD); K.translate(-CX, -CY);
      snake(K, CLOSED, 0, jaw(t), () => skin(K, t));
      reset(L); L.drawImage(ring.cv, 0, 0); view(L);
      if (linked) { band(L, -600, CY, () => noteGap(L, t)); band(L, -600, CY + 1.2, () => note(L, t)); }
      if (t > T.written) lastLetters(L, t);
    }
    reset(ctx); ctx.drawImage(main.cv, 0, 0); view(ctx);
    if (t < T.write) glow(ctx, t); else band(ctx, -600, CY + 0.4, () => glow(ctx, t));
  }
  return { paint, recolour: () => { col = colours(); } };
}

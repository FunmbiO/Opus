"""
Draws the Opus mark: a snake closing on its own tail (the o) with a half note looped through it (the p).

    pip install -r requirements.txt
    python draw.py                 writes shapes.json next to this file
    cd ../.. && node scripts/make-logo.mjs && node scripts/make-icons.mjs

Only needed to change the drawing. The build never runs it: make-logo.mjs reads the committed shapes.json.

How it works: the snake is drawn straight, lying along an x axis, then bent round a circle. x runs from the tip of the tail
to the throat, y points outwards. Its head, fangs and gills are curves in UP and LO, its lettering is an alphabet of chisel
cuts in LETTERS. The opening animation, the logo and the icons all come from these same shapes, so they cannot drift apart.
Units: the opening is drawn in its own space (the ring is 100 across, centred on 72,82). The logo versions are fitted to 0..100.
"""
import json
import math
from pathlib import Path

import numpy as np
import shapely
from fontTools.pens.boundsPen import BoundsPen
from fontTools.pens.svgPathPen import SVGPathPen
from fontTools.pens.transformPen import TransformPen
from fontTools.ttLib import TTFont
from fontTools.varLib import instancer
from scipy.interpolate import PchipInterpolator
from shapely import affinity
from shapely.geometry import LineString, Point, Polygon, box
from shapely.ops import unary_union

HERE = Path(__file__).parent
FONT = HERE / "../../src/fonts/bricolage.woff2"

# ---------------------------------------------------------------- the numbers to play with
CX, CY, R = 72, 82, 50                # the ring
BELLY = 0.17                          # how much of the body is below the belly line
ZONE = (-10, 199)                     # the part of the back that carries a pattern, in degrees round the ring
# Head to tail: ORIGO (beginning), EN TO PAN (the all is one, the motto written inside the ouroboros by Greek alchemists), FINIS (end).
INSCRIPTION = "ORIGO·EN TO ΠAN·FINIS"
SYMBOLS = "215637948"                 # moon, sun, whole note, pause, fire, sharp, half note, water, imperfect time
NOTE = dict(cx=134, cy=84, rx=50, ry=41, tilt=-25, stroke=16.5, bottom=194)  # one stroke of one width: a loop, then a stem
FULL = dict(kind="full", width=21, taper=((0, 0), (18, 4.6), (45, 7.6), (80, 11), (120, 15), (165, 18.8), (215, 21)), size=1, bite=1.5)
SMALL = dict(kind="small", width=25, taper=((0, 0), (25, 8), (60, 12), (120, 18), (200, 24.6)), size=1.12, bite=2.6)  # reads at 16px


# ---------------------------------------------------------------- helpers
def num(x):
    return ("%.2f" % x).rstrip("0").rstrip(".")


def polygons(g):
    return [p for p in getattr(g, "geoms", [g]) if p.geom_type == "Polygon"]


def path(g):
    out = ""
    for p in polygons(g.simplify(0.012)):
        for r in [p.exterior, *p.interiors]:
            out += "M" + "L".join(f"{num(x)} {num(y)}" for x, y in list(r.coords)[:-1]) + "Z"
    return out


def disc(x, y, r):
    return Point(x, y).buffer(r, quad_segs=48)


def ellipse(x, y, a, b, tilt=0):
    g = affinity.scale(disc(0, 0, 1), a, b, origin=(0, 0))
    return affinity.translate(affinity.rotate(g, tilt, origin=(0, 0)), x, y)


def polar(angle, r):  # 0 is right, clockwise
    t = math.radians(angle)
    return CX + r * math.cos(t), CY + r * math.sin(t)


def bend(g, start):  # straight to round: x runs clockwise from the start angle, y points outwards
    def to_ring(c):
        a = np.radians(start) + c[:, 0] / R
        return np.column_stack([CX + (R + c[:, 1]) * np.cos(a), CY + (R + c[:, 1]) * np.sin(a)])
    return shapely.transform(shapely.segmentize(g, 0.4), to_ring)


def curve(*runs):  # smooth inside a run, a hard point where two runs meet
    out = []
    for run in runs:
        q = [run[0], *run, run[-1]]
        for a, b, c, d in zip(q, q[1:], q[2:], q[3:]):
            for i in range(16):
                t = i / 16
                out.append(tuple(0.5 * (2 * b[m] + (c[m] - a[m]) * t + (2 * a[m] - 5 * b[m] + 4 * c[m] - d[m]) * t * t
                                        + (3 * b[m] - a[m] - 3 * c[m] + d[m]) * t ** 3) for m in (0, 1)))
    return Polygon(out).buffer(0)


# ---------------------------------------------------------------- the alphabet: every stroke is a wedge, thick where the blade goes in
def cut(p0, p1, a=0.2, b=0.09):
    (x0, y0), (x1, y1) = p0, p1
    n = math.hypot(x1 - x0, y1 - y0)
    nx, ny = -(y1 - y0) / n, (x1 - x0) / n
    return Polygon([(x0 + nx * a / 2, y0 + ny * a / 2), (x1 + nx * b / 2, y1 + ny * b / 2),
                    (x1 - nx * b / 2, y1 - ny * b / 2), (x0 - nx * a / 2, y0 - ny * a / 2)])


def letter(w, *strokes, over=0.01):  # width, then strokes in a box one unit high; over is how far a stroke may pass the width
    return w, unary_union([cut(*s) for s in strokes]) & box(-0.01, 0, w + over, 1)


def triangle(up):
    return Polygon([(0, 0.03), (0.8, 0.03), (0.4, 0.97)] if up else [(0, 0.97), (0.8, 0.97), (0.4, 0.03)])


def open_ring(r, w, a0, a1, x, y):
    n = max(8, int(abs(a1 - a0) / 1.5))
    pts = [(x + r * math.cos(math.radians(a0 + (a1 - a0) * k / n)), y + r * math.sin(math.radians(a0 + (a1 - a0) * k / n))) for k in range(n + 1)]
    return LineString(pts).buffer(w / 2, cap_style="flat", quad_segs=24)


LETTERS = {
    "O": (0.74, Polygon([(0.37, 1.04), (0.78, 0.5), (0.37, -0.04), (-0.04, 0.5)]) - Polygon([(0.37, 0.70), (0.56, 0.5), (0.37, 0.30), (0.18, 0.5)])),
    "R": letter(0.6, ((0.09, 1.02), (0.09, -0.04), 0.2, 0.13), ((0.05, 0.98), (0.55, 0.74), 0.17, 0.12), ((0.55, 0.76), (0.1, 0.46), 0.17, 0.1), ((0.16, 0.5), (0.62, -0.03), 0.13, 0.18)),
    "I": letter(0.2, ((0.1, 1.02), (0.1, -0.02), 0.21, 0.13)),
    "G": letter(0.62, ((0.6, 0.98), (0.05, 0.52), 0.13, 0.18), ((0.05, 0.52), (0.56, 0), 0.18, 0.14), ((0.56, -0.02), (0.56, 0.5), 0.16, 0.12), ((0.64, 0.46), (0.34, 0.46), 0.13, 0.09), over=0.04),
    "E": letter(0.54, ((0.09, 1.02), (0.09, -0.02), 0.2, 0.18), ((0.06, 0.93), (0.56, 0.98), 0.17, 0.1), ((0.08, 0.5), (0.46, 0.5), 0.15, 0.09), ((0.06, 0.07), (0.56, 0.02), 0.17, 0.1)),
    "N": letter(0.7, ((0.09, -0.02), (0.09, 1.02), 0.2, 0.13), ((0.07, 1.0), (0.62, 0), 0.2, 0.17), ((0.62, -0.02), (0.62, 1.02), 0.13, 0.18)),
    "T": letter(0.66, ((0, 0.94), (0.66, 0.98), 0.17, 0.13), ((0.33, 0.98), (0.33, -0.04), 0.2, 0.12)),
    "Π": letter(0.7, ((-0.02, 0.95), (0.74, 0.97), 0.17, 0.14), ((0.12, 0.96), (0.1, -0.04), 0.19, 0.12), ((0.58, 0.96), (0.62, -0.04), 0.19, 0.12)),
    "A": letter(0.72, ((0.36, 1.03), (0.04, -0.02), 0.13, 0.18), ((0.36, 1.03), (0.7, -0.02), 0.17, 0.2), ((0.16, 0.36), (0.58, 0.3), 0.13, 0.08)),
    "F": letter(0.52, ((0.09, 1.02), (0.09, -0.04), 0.2, 0.12), ((0.06, 0.93), (0.56, 0.98), 0.17, 0.1), ((0.08, 0.52), (0.46, 0.5), 0.15, 0.08)),
    "S": letter(0.58, ((0.56, 0.96), (0.06, 0.76), 0.18, 0.13), ((0.05, 0.78), (0.54, 0.28), 0.17, 0.17), ((0.55, 0.29), (0.02, 0.02), 0.13, 0.18)),
    "·": (0.24, Polygon([(0.12, 0.68), (0.27, 0.5), (0.12, 0.32), (-0.03, 0.5)])),
    # signs
    "1": (0.9, unary_union([disc(0.45, 0.5, 0.38 + 0.065) - disc(0.45, 0.5, 0.38 - 0.065), disc(0.45, 0.5, 0.12)])),  # sun
    "2": (0.7, disc(0.45, 0.5, 0.48) - disc(0.72, 0.5, 0.44)),  # moon
    "3": (0.8, triangle(True) - affinity.scale(triangle(True), 0.45, 0.45, origin=(0.4, 0.36))),  # fire
    "4": (0.8, triangle(False) - affinity.scale(triangle(False), 0.45, 0.45, origin=(0.4, 0.64))),  # water
    "5": (1.0, affinity.translate(affinity.scale(disc(0, 0, 1), 0.5, 0.36), 0.5, 0.5)  # whole note
          - affinity.translate(affinity.rotate(affinity.scale(disc(0, 0, 1), 0.27, 0.15, origin=(0, 0)), -52, origin=(0, 0)), 0.5, 0.5)),
    "6": (0.96, unary_union([(disc(0.48, 0.28, 0.48) - affinity.translate(affinity.scale(disc(0, 0, 1), 0.4, 0.36, origin=(0, 0)), 0.48, 0.22))
                             & box(-1, 0.28, 2, 2), disc(0.48, 0.3, 0.1)])),  # pause
    "7": (0.74, unary_union([cut((0.2, 0.98), (0.2, 0), 0.1, 0.1), cut((0.52, 1.03), (0.52, 0.05), 0.1, 0.1),
                             cut((0, 0.24), (0.74, 0.36), 0.15, 0.15), cut((0, 0.62), (0.74, 0.74), 0.15, 0.15)])),  # sharp
    "8": (0.72, open_ring(0.36, 0.14, 40, 320, 0.42, 0.5) | disc(0.45, 0.5, 0.1)),  # imperfect time
    "9": (0.62, unary_union([Polygon([(0.3, 0.62), (0.6, 0.31), (0.3, 0), (0, 0.31)]), box(0.25, 0.5, 0.35, 1.05)])),  # half note
}

# ---------------------------------------------------------------- the head, facing right, in two jaws
UP = dict(
    full=[[(-10, -2), (-10, 10.4)], [(-10, 10.4), (-5, 10.6)], [(-5, 10.6), (-14, 15), (-29, 23.5)], [(-29, 23.5), (-12, 21), (2, 18.6), (15, 20)],
          [(15, 20), (24, 16.8), (38, 15.4), (51, 13.8), (60, 9)], [(60, 9), (60.6, 6), (58.4, 4), (55, 4.4)], [(55, 4.4), (53.6, -3), (46.4, -11.6)],
          [(46.4, -11.6), (47.4, -2), (45, 5.6)], [(45, 5.6), (36, 8.2), (24, 7.6), (14, 3.4), (6, -3)]],
    small=[[(-10, -2), (-10, 11)], [(-10, 11), (-4, 11.2), (3, 13), (10, 17.4)], [(10, 17.4), (14, 19.6)], [(14, 19.6), (28, 17.4), (46, 15.6), (60, 9.6)],
           [(60, 9.6), (60, 5.6), (56, 4.2)], [(56, 4.2), (54, -4), (45, -12)], [(45, -12), (46, -2), (43, 6)], [(43, 6), (30, 7.6), (18, 5), (8, -2)]])
LO = dict(
    full=[[(-10, 2), (-10, -10.4)], [(-10, -10.4), (-5, -10.6)], [(-5, -10.6), (-11, -14.4), (-23, -20.6)], [(-23, -20.6), (-8, -18.6), (8, -18.6)],
          [(8, -18.6), (22, -21.4), (36, -21.4), (50, -17)], [(50, -17), (43, -16), (37.6, -13.4)], [(37.6, -13.4), (35.4, -9), (30.6, -4.4)],
          [(30.6, -4.4), (31, -10), (28.4, -13.6)], [(28.4, -13.6), (17, -10.6), (6, -3)]],
    small=[[(-10, 2), (-10, -11)], [(-10, -11), (-3, -11.4), (4, -13.4), (12, -17)], [(12, -17), (26, -20.6), (48, -17.4)],
           [(48, -17.4), (36, -14), (28, -12.6)], [(28, -12.6), (17, -9), (8, -2)]])
EYE = dict(
    full=[[(14, 16.4), (24, 12.6), (36, 10.8)], [(36, 10.8), (26, 9.6), (19, 11)], [(19, 11), (14, 16.4)]],
    small=[[(13, 16), (25, 12.4), (38, 11)], [(38, 11), (26, 8.4), (18, 9.6)], [(18, 9.6), (13, 16)]])
NOSTRIL = [[(50, 10.6), (54, 10.4), (57.4, 8.2)], [(57.4, 8.2), (53, 8.2), (50, 10.6)]]
GILL_UP = [[(-12, 6.6), (0, 5), (12, 7.4)], [(12, 7.4), (0, 8.4), (-12, 6.6)]]
GILL_LO = [[(-10, -7.4), (2, -7.8), (14, -12.6)], [(14, -12.6), (2, -11.4), (-10, -7.4)]]
SNOUT = -74            # where the nose points, in degrees
TAIL_IN_MOUTH = 11     # how far the tail reaches past the throat
TAIL_OFF = -2.6        # the tail tip sits a little inside the ring, between the jaws


def snake(kind, width, taper, size, bite, belly=False, scales=False, text=None):
    """One snake. Everything it carries (belly line, scales, lettering) is cut out of it, so the page shows through."""
    k, s = 180 / math.pi / R, size
    neck = SNOUT - 60 * s * k
    tip = neck + TAIL_IN_MOUTH * s * k
    length = (360 - TAIL_IN_MOUTH * s * k) / k
    fit = PchipInterpolator([a for a, _ in taper] + [900], [w for _, w in taper] + [width])
    wide = lambda x: float(fit(max(0, x) * k))
    half = lambda x: wide(x) / 2
    hold = (60 - TAIL_IN_MOUTH) * s * k * 0.8
    off = lambda x: TAIL_OFF * s * max(0, 1 - max(0, x * k - hold) / 52) ** 2 if x * k > hold else TAIL_OFF * s
    at = lambda x, y: polar(tip + x * k, R + off(x) + y)

    def strip(x0, x1, inner, outer, n=300):
        xs = [x0 + (x1 - x0) * i / n for i in range(n + 1)]
        return Polygon([at(x, outer(x)) for x in xs] + [at(x, inner(x)) for x in reversed(xs)]).buffer(0)

    middle = length * 0.45
    tail = strip(0, middle, lambda x: -half(x), half)
    body = strip(middle - 1, length + 0.5, lambda x: -half(x), half)
    on_head = lambda runs: bend(affinity.scale(curve(*runs), s, s, origin=(0, 0)), neck)
    up, lo, eye = on_head(UP[kind]), on_head(LO[kind]), on_head(EYE[kind])
    head = unary_union([up, lo])
    gills = [on_head(NOSTRIL), on_head(GILL_UP), on_head(GILL_LO)] if kind == "full" else []
    cuts, pattern = list(gills), []

    if belly:
        xa, xb, line = length * 0.25, length - 10, lambda x: -half(x) + wide(x) * BELLY
        cuts.append(strip(xa, xb, line, lambda x: line(x) + 0.95 * min(1, (x - xa) / 16, (xb - x) / 7)))
        x = xa + 8
        while x < xb - 4:
            w = wide(x)
            p, q = at(x, -w / 2 - 1), polar(tip + (x + w * 0.09) * k, R + off(x) - w / 2 + w * (BELLY + 0.02))
            cuts.append(LineString([p, q]).buffer(0.42, cap_style="flat"))
            x += max(2.2, w * 0.27)

    x0, x1 = ((a - tip) / k for a in ZONE)
    if scales:
        x, low = x0, BELLY + 0.045 if belly else -0.05
        while x < x1:
            w = wide(x)
            d = w * 0.34
            on = lambda dx, y: polar(tip + (x + dx) * k, R + off(x) + y)
            v = LineString([on(-d / 2, w / 2 + 1), on(d / 2, -w / 2 + w * (low + 1) / 2), on(-d / 2, -w / 2 + w * low)])
            pattern.append(v.buffer(0.34 + w * 0.026, cap_style="flat", join_style="mitre"))
            x += w * 0.4

    if text:  # reads from the head to the tail, upright along the bottom, so it is laid from the tail and each letter turned over
        def lay(scale, extra=0.0):
            x, out = x0, []
            for c in reversed(text):
                if c == " ":
                    x += wide(x) * 0.58 * scale * 0.42 + extra
                    continue
                w, g = LETTERS[c]
                h = wide(x + wide(x) * 0.2) * 0.58 * scale
                out.append((x, h, g))
                x += w * h + 0.2 * h * 1.25 + extra
            return out, x - 0.2 * wide(x) * 0.58 * scale - extra

        lo_, hi_ = 0.3, 1.0                    # the biggest letters that fit
        for _ in range(26):
            m = (lo_ + hi_) / 2
            lo_, hi_ = (lo_, m) if lay(m)[1] > x1 else (m, hi_)
        lo_ = max(lo_, hi_ - 1e-6) if hi_ >= 0.9999 else lo_
        e0, e1 = 0, 30                         # then open the spacing until the line is full
        for _ in range(26):
            m = (e0 + e1) / 2
            e0, e1 = (e0, m) if lay(lo_, m)[1] > x1 else (m, e1)
        letters, end = lay(lo_, e0)
        for x, h, g in letters:
            g = affinity.rotate(g, 180, origin=((g.bounds[0] + g.bounds[2]) / 2, 0.5))
            y = -h / 2 + off(x) + wide(x) * (BELLY / 2 if belly else 0)
            pattern.append(bend(affinity.translate(affinity.scale(g, h, h, origin=(0, 0)), x + (x1 - end) / 2, y), tip))

    gone = unary_union(cuts) if cuts else Polygon()
    pat = unary_union(pattern) if pattern else Polygon()
    socket = eye.buffer(0.75, join_style="mitre")
    front = unary_union([body.buffer(0.1), head.buffer(0.1)]).buffer(-0.35, join_style="mitre", mitre_limit=8).buffer(0.35, join_style="mitre", mitre_limit=8)
    return dict(
        tail=(tail - head.buffer(bite, join_style="mitre", mitre_limit=2.2) - gone) - pat, front=(front - gone) - pat - socket, eye=eye,
        whole=unary_union([tail, body, head]), pattern=pat,
        up=(up - gone) - socket, lo=lo - gone, gills=gills, neck=neck, tip=tip, length=length,
        half=[half(length * i / 120) for i in range(121)], off=[off(length * i / 120) for i in range(121)], hinge=polar(neck + 5 * s * k, R - 2 * s))


# ---------------------------------------------------------------- the note
def loop(n):  # the centre line of the loop, from its leftmost point: round the bottom, right, over the top, back
    c = list(ellipse(n["cx"], n["cy"], n["rx"] - n["stroke"] / 2, n["ry"] - n["stroke"] / 2, n["tilt"]).exterior.coords)[:-1]
    i = min(range(len(c)), key=lambda j: c[j][0])
    c = c[i:] + c[:i]
    if c[len(c) // 4][1] < c[0][1]:
        c = [c[0]] + c[:0:-1]
    return c + [c[0]]


def note(n):
    c, h = loop(n), n["stroke"] / 2
    x, y = c[0]
    hidden = Point(CX, CY).buffer(41, quad_segs=48) & box(x + h, y, x + h + 60, 200)  # the join sits behind the ring; inside it only the stem shows
    stem = Polygon([(x - h, y), (x + h, y), (x + h, n["bottom"] - n["stroke"] * 1.05), (x - h, n["bottom"])])
    return (LineString(c).buffer(h, quad_segs=48) - hidden) | stem


def slices(n, step=2.6):
    """The note cut edge to edge, in the order it is written: the loop, then the stem. The voice in the opening is these slices."""
    c, h = loop(n), n["stroke"] / 2
    line, nib = LineString(c), n["stroke"] * 1.05
    left, y0 = c[0][0] - h, c[0][1]
    right, total = c[0][0] + h, line.length

    def across(s):
        a, b, q = line.interpolate(s - 0.05 if s > 0.05 else total - 0.05 + s), line.interpolate((s + 0.05) % total), line.interpolate(s)
        d = math.hypot(b.x - a.x, b.y - a.y)
        nx, ny = (b.y - a.y) / d * h, -(b.x - a.x) / d * h
        return (q.x + nx, q.y + ny), (q.x - nx, q.y - ny)

    out, count = [], round(total / step)
    for k in range(count + 1):
        a, b = across(min(total - 1e-6, total * k / count)) if k < count else ((right, y0), (left, y0))
        if k < count / 2:
            if max(a[0], b[0]) <= right + 0.02:
                continue  # still inside the stem
            if min(a[0], b[0]) < right:  # trim it to the edge of the stem
                u = (right - a[0]) / (b[0] - a[0])
                w = (right, a[1] + (b[1] - a[1]) * u)
                a, b = (a, w) if a[0] > b[0] else (w, b)
        out.append((a, b))
    down = n["bottom"] - y0
    count = round(down / step)
    for k in range(1, count + 1):  # the cuts lean over until the last one is the slanted foot
        u = k / count
        v = max(0, (u - 0.45) / 0.55)
        v = v * v * (3 - 2 * v)
        y = y0 + u * (down - nib / 2)
        out.append(((right, y - nib / 2 * v), (left, y + nib / 2 * v)))
    return out


# ---------------------------------------------------------------- the last two letters
def letters_us(top=43, base=125, x=196, dot=11.8, track=-4.5):
    """'us' in the heaviest Bricolage, standing on the same lines as the loop of the note, then the full stop."""
    font = instancer.instantiateVariableFont(TTFont(FONT), {"wght": 800, "opsz": 96})
    glyphs, names, unit = font.getGlyphSet(), font.getBestCmap(), font["head"].unitsPerEm

    def bounds(c):
        pen = BoundsPen(glyphs)
        glyphs[names[ord(c)]].draw(pen)
        return pen.bounds
    s = (base - top) / bounds("u")[3]
    out, pos, right = [], 0.0, 0.0
    for c in "us":
        g, pen = glyphs[names[ord(c)]], SVGPathPen(glyphs, ntos=num)
        g.draw(TransformPen(pen, (s, 0, 0, -s, pos, 0)))
        out.append(pen.getCommands())
        right = pos + s * bounds(c)[2]
        pos += s * g.width + track
    x0 = x - s * bounds("u")[0]
    return out, (x0, base), (x0 + right + dot * 1.75, base - dot, dot)


# ---------------------------------------------------------------- the finished marks
def mark(look, n, gap, dot=(178, 122), **carries):
    """The flat logo, fitted to 0..100: the note passes over the ring above the middle and behind it below, with a clear gap each time."""
    s = snake(**look, **carries)
    p, near = note(n), lambda g: g.buffer(gap, join_style="round")
    above, below = box(-90, -90, 400, CY), box(-90, CY, 400, 400)
    clear = near(p) & above
    tail, front = s["tail"] - clear, s["front"] - clear
    p = unary_union([q for q in polygons(p - (near(s["whole"]) & below)) if q.area > 30])
    tidy = lambda g: unary_union([q for q in polygons(g) if q.area > 1.2])
    x, y = dot
    diamond = Polygon([(x, y - 12.5), (x + 10, y), (x, y + 12.5), (x - 10, y)])
    parts = dict(note=p, dot=diamond, snake=[tidy(tail), tidy(front)], eye=s["eye"])
    b = unary_union([p, diamond, *parts["snake"], s["eye"]]).bounds
    z = 94 / max(b[2] - b[0], b[3] - b[1])
    ox, oy = 50 - (b[0] + b[2]) / 2 * z, 50 - (b[1] + b[3]) / 2 * z
    fit = lambda g: path(affinity.affine_transform(g, [z, 0, 0, z, ox, oy]))
    return {**{k: "".join(fit(g) for g in v) if isinstance(v, list) else fit(v) for k, v in parts.items()}, "fit": [round(z, 5), round(ox, 4), round(oy, 4)]}


def opening():
    """Everything the opening animation needs, in its own units."""
    plain = snake(**FULL, belly=True)
    skins = dict(scaled=snake(**FULL, belly=True, scales=True), symbols=snake(**FULL, belly=True, text="·".join(SYMBOLS)),
                 engraved=snake(**FULL, belly=True, text=INSCRIPTION))
    d = lambda g: path(g.simplify(0.03))
    r2 = lambda xs: [round(v, 2) for v in xs]
    p, cuts = note(NOTE), slices(NOTE)
    tiles = unary_union([Polygon([a[0], b[0], b[1], a[1]]).buffer(0.01) for a, b in zip(cuts, cuts[1:])])
    missing = p.difference(tiles).area / p.area
    assert missing < 0.002, f"the slices leave {missing:.2%} of the note empty"
    mid = [((a[0] + b[0]) / 2, (a[1] + b[1]) / 2) for a, b in cuts]
    line, along = LineString(mid), [0.0]
    for a, b in zip(mid, mid[1:]):
        along.append(along[-1] + math.hypot(b[0] - a[0], b[1] - a[1]))
    us, us_at, dot = letters_us()
    b = unary_union([skins["engraved"]["whole"], p]).bounds
    return dict(
        pat={k: d(v["pattern"]) for k, v in skins.items()}, BW=BELLY, gu=d(plain["gills"][1]), gl=d(plain["gills"][2]), up=d(plain["up"]), lo=d(plain["lo"]), eye=d(plain["eye"]),
        neck=plain["neck"], tip=plain["tip"], XL=plain["length"], hw=r2(plain["half"]), off=r2(plain["off"]), hinge=r2(plain["hinge"]),
        p=d(p), sec=[r2(v for q in e for v in q) for e in cuts], su=[round(v / along[-1], 4) for v in along],
        path=[r2(line.interpolate(i / 150, normalized=True).coords[0]) for i in range(151)],
        us=us, usT=[round(v, 3) for v in (1, *us_at)], dot=r2(dot), box=r2([b[0], b[1], dot[0] + dot[2], b[3]]))


if __name__ == "__main__":
    shapes = dict(full=mark(FULL, NOTE, 3.8, belly=True, text=INSCRIPTION), small=mark(SMALL, NOTE | dict(cx=132, stroke=18, bottom=196), 5), opening=opening())
    out = HERE / "shapes.json"
    out.write_text(json.dumps(shapes, separators=(",", ":"), ensure_ascii=False) + "\n", encoding="utf-8")
    print(f"wrote {out.name}: " + ", ".join(f"{k} {len(json.dumps(v)) // 1024 or 1} KB" for k, v in shapes.items()))

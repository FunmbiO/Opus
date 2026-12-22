// Regenerates the app icons and the iPhone launch screens. Needs Playwright installed (it is a dev tool, not a dependency).
//   node scripts/make-icons.mjs
// Icons are the small weight of the mark from scripts/mark/shapes.json: the inscription would blur on a home screen.
import { mkdirSync, readFileSync } from "node:fs";
import { createRequire } from "node:module";
import { createServer } from "vite";
const { chromium } = createRequire(import.meta.url)("playwright");

const { small } = JSON.parse(readFileSync(new URL("./mark/shapes.json", import.meta.url), "utf8"));
const mark = `<g fill-rule="evenodd"><path fill="#ffa53d" d="${small.note}${small.dot}"/><path fill="#ffe6e6" d="${small.snake}"/><path fill="#ffa53d" d="${small.eye}"/></g>`;

// Android "maskable" icons are cropped to a circle or squircle, so the mark stays inside the central 60%.
const jobs = [
  { out: "icon-512.png", size: 512, scale: 0.74, at: 13 },
  { out: "icon-192.png", size: 192, scale: 0.74, at: 13 },
  { out: "apple-touch-icon.png", size: 180, scale: 0.74, at: 13 },
  { out: "icon-maskable-512.png", size: 512, scale: 0.6, at: 20 },
];

const browser = await chromium.launch();
for (const j of jobs) {
  const page = await browser.newPage({ viewport: { width: j.size, height: j.size } });
  await page.setContent(
    `<body style="margin:0;background:#140608"><svg viewBox="0 0 100 100" width="${j.size}" height="${j.size}">` +
    `<rect width="100" height="100" fill="#140608"/><g transform="translate(${j.at} ${j.at}) scale(${j.scale})">${mark}</g></svg></body>`,
  );
  await page.screenshot({ path: new URL(`../public/${j.out}`, import.meta.url).pathname });
  await page.close();
  console.log("wrote", j.out);
}
await browser.close();

// iPhone launch screens: shown while the home-screen app starts. One per common screen size (CSS px, pixel ratio).
// Only the light, exactly where the opening animation picks it up, so the one runs into the other.
const vite = await createServer({ server: { middlewareMode: true }, appType: "custom", logLevel: "error" });
const { lightAtRest } = await vite.ssrLoadModule("/src/opening/film.ts");
await vite.close();
const phones = [
  { w: 440, h: 956, r: 3 }, // 16 Pro Max, 17 Pro Max
  { w: 402, h: 874, r: 3 }, // 16 Pro, 17, 17 Pro
  { w: 430, h: 932, r: 3 }, // 14 Pro Max, 15 Plus, 15 Pro Max
  { w: 393, h: 852, r: 3 }, // 14 Pro, 15, 15 Pro
  { w: 390, h: 844, r: 3 }, // 12, 13, 14
  { w: 375, h: 812, r: 3 }, // 13 mini, X, XS, 11 Pro
  { w: 414, h: 896, r: 2 }, // XR, 11
  { w: 375, h: 667, r: 2 }, // SE, 8
];
mkdirSync(new URL("../public/splash/", import.meta.url), { recursive: true });
const b2 = await chromium.launch();
for (const d of phones) {
  const page = await b2.newPage({ viewport: { width: d.w, height: d.h }, deviceScaleFactor: d.r });
  const { x, y, r } = lightAtRest(d.w, d.h);
  await page.setContent(`<body style="margin:0;background:#140608"><svg width="${d.w}" height="${d.h}" style="display:block"><circle cx="${x}" cy="${y}" r="${r}" fill="#ffa53d"/></svg></body>`);
  const name = `${d.w * d.r}x${d.h * d.r}.png`;
  await page.screenshot({ path: new URL(`../public/splash/${name}`, import.meta.url).pathname });
  await page.close();
  console.log("wrote splash/" + name);
}
await b2.close();

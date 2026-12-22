import { useEffect, useState } from "react";
import { DEMO_BUILD, EMBED } from "./mode";

// A phone resumes a home-screen app where it left off instead of loading it again, so after the server is updated an
// open Opus would keep running the old version. When you come back to it, it asks the server which version is current.

const entry = (html: string) => /\/assets\/index-[\w-]+\.js/.exec(html)?.[0] ?? null;
const running = () => { const el = document.querySelector<HTMLScriptElement>('script[type="module"][src*="/assets/"]'); return el ? new URL(el.src).pathname : null; };

/** Loading again would lose something: words you typed, a chat, or a drawer you are in the middle of. */
let typed = false;
const busy = () => typed || !!document.querySelector('[role="dialog"], .msg');

const TRIED = "opus-update-tried";
/** True the first time for each version, so a server that keeps handing out an old page cannot cause a reload loop. */
function firstTry(version: string): boolean {
  try { if (sessionStorage.getItem(TRIED) === version) return false; sessionStorage.setItem(TRIED, version); return true; } catch { return false; }
}

/** Loads a new version by itself when nothing would be lost. Otherwise returns true, so the page can offer it. */
export function useUpdate(): boolean {
  const [ready, setReady] = useState(false);
  useEffect(() => {
    const now = running();
    if (!now || DEMO_BUILD || EMBED) return; // the dev server and the demo have nothing to compare
    let last = Date.now(), stop = false;
    const note = () => { typed = true; };
    const check = async () => {
      if (document.visibilityState !== "visible" || Date.now() - last < 2000) return;
      last = Date.now();
      try {
        const res = await fetch("/index.html", { cache: "no-store" });
        const next = res.ok ? entry(await res.text()) : null;
        if (stop || !next || next === now) return;
        if (!busy() && firstTry(next)) location.reload(); else setReady(true);
      } catch { /* offline: ask again next time */ }
    };
    const every = setInterval(() => void check(), 10 * 60_000);
    document.addEventListener("input", note, true);
    document.addEventListener("visibilitychange", check);
    window.addEventListener("pageshow", check);
    return () => { stop = true; clearInterval(every); document.removeEventListener("input", note, true); document.removeEventListener("visibilitychange", check); window.removeEventListener("pageshow", check); };
  }, []);
  return ready;
}

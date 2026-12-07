import { useEffect } from "react";

/**
 * On a phone the on-screen keyboard covers the bottom of the page. While a field is focused and the visible area has
 * shrunk a lot, set data-kb on <html> so the tab bar steps aside and the composer stops being pinned.
 */
export function useKeyboard() {
  useEffect(() => {
    const vv = window.visualViewport;
    if (!vv) return;
    const root = document.documentElement;
    const check = () => {
      const el = document.activeElement;
      const typing = !!el && /^(INPUT|TEXTAREA|SELECT)$/.test(el.tagName) && (el as HTMLInputElement).type !== "checkbox";
      const shrunk = window.innerHeight - vv.height > 140;
      if (typing && shrunk) root.setAttribute("data-kb", ""); else root.removeAttribute("data-kb");
    };
    vv.addEventListener("resize", check);
    document.addEventListener("focusin", check);
    document.addEventListener("focusout", () => setTimeout(check, 50));
    return () => { vv.removeEventListener("resize", check); document.removeEventListener("focusin", check); root.removeAttribute("data-kb"); };
  }, []);
}

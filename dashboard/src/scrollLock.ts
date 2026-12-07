import { useEffect } from "react";

/**
 * Holds the page still while a drawer, the palette or a sheet is open, so scrolling over (or at the end of) the overlay
 * never moves the page behind it. Counted, so two overlays at once release correctly. The scrollbar space is reserved
 * (see scrollbar-gutter in styles.css), so locking does not make the layout jump sideways.
 */
let locks = 0;
export function useScrollLock(active = true) {
  useEffect(() => {
    if (!active) return;
    const root = document.documentElement;
    if (locks++ === 0) root.dataset.locked = "1";
    return () => { if (--locks === 0) delete root.dataset.locked; };
  }, [active]);
}

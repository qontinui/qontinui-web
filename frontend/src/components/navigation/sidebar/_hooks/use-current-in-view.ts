import { useEffect, useRef, type RefObject } from "react";
import { usePathname } from "next/navigation";

const VIEWPORT = "[data-radix-scroll-area-viewport]";
/** The whole menu, its scrollbar too. */
const MENU = "[data-slot=scroll-area]";
/** Its group is still opening (200 ms), and the menu itself can arrive late. */
const GIVE_UP_MS = 4000;
/** Kept free above and below the entry, so its neighbours show too. */
const MARGIN_PX = 48;
const OPERATOR_INPUT = ["wheel", "touchstart", "pointerdown", "keydown"];

/**
 * Brings the menu entry of the current page into view: once for each page,
 * by scrolling the menu alone. Focus stays where it is, and from the moment the
 * operator touches the menu it is theirs until the next page.
 *
 * `layout` names what rebuilds the menu (folded to icons, mounted).
 */
export function useCurrentInView(
  navRef: RefObject<HTMLElement | null>,
  layout: string
) {
  const pathname = usePathname();
  const settledFor = useRef<string | null>(null);
  const question = `${layout}:${pathname}`;

  useEffect(() => {
    const nav = navRef.current;
    const viewport = nav?.closest<HTMLElement>(VIEWPORT);
    if (!nav || !viewport || settledFor.current === question) return;
    let frame = 0;
    const menu = viewport.closest<HTMLElement>(MENU) ?? viewport;
    let before = "";
    const started = performance.now();
    const stop = () => {
      settledFor.current = question;
      cancelAnimationFrame(frame);
      for (const type of OPERATOR_INPUT) menu.removeEventListener(type, stop);
    };
    const look = () => {
      const entry = nav.querySelector<HTMLElement>("[aria-current]");
      if (entry) {
        const box = viewport.getBoundingClientRect();
        const at = entry.getBoundingClientRect();
        const top = at.top - box.top + viewport.scrollTop;
        // A group that is still opening moves the entry, or leaves the menu too
        // short to scroll that far: act once both stand still.
        const now = `${top}:${viewport.scrollHeight}`;
        if (now === before && at.height > 0) {
          const below = at.bottom - (box.bottom - MARGIN_PX);
          const above = at.top - (box.top + MARGIN_PX);
          if (below > 0 || above < 0) {
            viewport.scrollTop += below > 0 ? below : above;
          }
          stop();
          return;
        }
        before = now;
      }
      if (performance.now() - started > GIVE_UP_MS) {
        stop();
        return;
      }
      frame = requestAnimationFrame(look);
    };
    for (const type of OPERATOR_INPUT)
      menu.addEventListener(type, stop, { passive: true });
    frame = requestAnimationFrame(look);
    return () => {
      cancelAnimationFrame(frame);
      for (const type of OPERATOR_INPUT) menu.removeEventListener(type, stop);
    };
  }, [navRef, question]);
}

import { useEffect, useRef } from "react";

import { passFocusOn } from "@/lib/pass-focus-on";

/**
 * For a page that shows one thing in place of another, as a run in place of the
 * list it was chosen from: what was pressed goes with the old one, so the focus
 * goes to `target`, the heading of what has come. A page that has just been
 * opened leaves the focus alone.
 *
 * `shown` names what the page shows; it is `null` while that is still read.
 */
export function useFocusOnChange(
  shown: string | null,
  target: () => HTMLElement | null
) {
  const before = useRef(shown);
  const newestTarget = useRef(target);
  useEffect(() => {
    newestTarget.current = target;
  });
  useEffect(() => {
    if (shown === null || shown === before.current) return;
    const isFirst = before.current === null;
    before.current = shown;
    if (isFirst) return;
    passFocusOn(() => newestTarget.current());
  }, [shown]);
}

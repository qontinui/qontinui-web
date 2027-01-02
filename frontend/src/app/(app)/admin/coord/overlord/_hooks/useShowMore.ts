import { useCallback, useState } from "react";

const STEP = 50;

/** How many of `total` are shown: the first ones, then more each time you ask. */
export function useShowMore(total: number, first: number) {
  const [extra, setExtra] = useState(0);
  const shown = Math.min(total, first + extra);
  const rest = total - shown;
  const step = Math.min(rest, STEP);
  const more = useCallback(() => setExtra((n) => n + STEP), []);
  return {
    shown,
    /** What the button says; null when everything is shown. */
    label:
      rest === 0
        ? null
        : rest > step
          ? `Show ${step} more of ${rest.toLocaleString("en-GB")}`
          : `Show ${step} more`,
    more,
  };
}

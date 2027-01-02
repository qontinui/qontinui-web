"use client";

import { useEffect, useState } from "react";

/** A scroll bar takes up to this much. What opens on a wide page can bring one,
 *  and the page must not fold it up again for that. */
const SCROLL_BAR = 40;

/**
 * Is the element at least `from` pixels wide inside? The same width that a
 * container query reads, for what a style alone cannot do: how many lines show
 * and which parts are open. Once wide, it stays so until it has lost more than
 * a scroll bar.
 */
export function useWide(from: number): {
  wide: boolean;
  ref: (node: HTMLElement | null) => void;
} {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (node === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry?.contentRect.width ?? 0;
      setWide((was) => width >= (was ? from - SCROLL_BAR : from));
    });
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, from]);
  return { wide, ref: setNode };
}

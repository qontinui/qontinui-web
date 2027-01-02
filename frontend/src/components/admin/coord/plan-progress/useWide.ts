"use client";

import { useEffect, useState } from "react";

/**
 * Is the element at least `from` pixels wide inside? The same width that a
 * container query reads, for what a style alone cannot do: how many lines show
 * and which parts are open.
 */
export function useWide(from: number): {
  wide: boolean;
  ref: (node: HTMLElement | null) => void;
} {
  const [node, setNode] = useState<HTMLElement | null>(null);
  const [wide, setWide] = useState(false);
  useEffect(() => {
    if (node === null || typeof ResizeObserver === "undefined") return;
    const observer = new ResizeObserver(([entry]) =>
      setWide((entry?.contentRect.width ?? 0) >= from)
    );
    observer.observe(node);
    return () => observer.disconnect();
  }, [node, from]);
  return { wide, ref: setNode };
}

"use client";

import { useCallback, useEffect, useRef, useState } from "react";

/** Milliseconds. Whoever has gone on reading by then is not moved any more. */
const PATIENCE = 3000;

/**
 * Scrolls to an element by its id, once it is there: a change of the address draws
 * it some renders after the jump is asked for.
 */
export function useJump(): (id: string) => void {
  const target = useRef<{ id: string; until: number } | null>(null);
  const [, draw] = useState(0);
  // Without dependencies: any render may be the one that draws the element.
  useEffect(() => {
    if (target.current === null) return;
    const { id, until } = target.current;
    const element = document.getElementById(id);
    if (element === null && performance.now() < until) return;
    target.current = null;
    element?.scrollIntoView?.({ block: "start" });
  });
  return useCallback((id: string) => {
    target.current = { id, until: performance.now() + PATIENCE };
    draw((renders) => renders + 1);
  }, []);
}

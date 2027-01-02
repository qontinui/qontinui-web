"use client";

import { useEffect, useRef } from "react";
import type { RefObject } from "react";
import { writesOutside } from "./writesOutside";

/**
 * The element that gets the focus when a form or a question closes, or when what
 * you did brought you here: the button that you pressed is gone then.
 */
export function useFocusBack(
  /** A form or a question is open, and has the focus. */
  working: boolean,
  brought: boolean
): RefObject<HTMLDivElement | null> {
  const next = useRef<HTMLDivElement>(null);
  const worked = useRef(brought);
  useEffect(() => {
    if (worked.current && !working && !writesOutside(next.current)) {
      next.current?.focus({ preventScroll: true });
    }
    worked.current = working;
  }, [working]);
  return next;
}

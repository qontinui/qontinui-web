"use client";

import { useEffect, useId, useRef } from "react";
import type { ReactNode } from "react";
import { writesOutside } from "./writesOutside";

/**
 * A form, a question or an answer that opens in place. It takes the focus, so that
 * the keyboard goes on from there, and scrolls into view. Drawn anew while you type
 * elsewhere, as by a search, it does neither.
 */
export function Panel({
  heading,
  "data-testid": testId,
  children,
}: {
  heading: string;
  "data-testid"?: string;
  children: ReactNode;
}) {
  const id = useId();
  const panel = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (writesOutside(panel.current)) return;
    panel.current?.focus({ preventScroll: true });
    panel.current?.scrollIntoView?.({ block: "nearest" });
  }, []);
  return (
    <div
      ref={panel}
      role="group"
      aria-labelledby={id}
      tabIndex={-1}
      className="scroll-my-4 space-y-3 outline-none"
      data-testid={testId}
    >
      <h3 id={id} className="text-sm font-semibold">
        {heading}
      </h3>
      {children}
    </div>
  );
}

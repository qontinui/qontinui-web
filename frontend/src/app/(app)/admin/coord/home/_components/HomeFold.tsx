"use client";

/**
 * The home page's one way to shorten a list: the first rows, then a button
 * that names how many more there are. While presenting the whole list shows,
 * as it always did.
 */

import { useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import { usePresentationMode } from "@/components/presentation";

export function useFold<T>(
  items: readonly T[],
  limit: number
): { shown: T[]; hidden: number; open: boolean; toggle: () => void } {
  const { presenting } = usePresentationMode();
  const [open, setOpen] = useState(false);
  // One row behind a button costs as much space as the row.
  const fits = presenting || items.length <= limit + 1;
  return {
    shown: fits || open ? [...items] : items.slice(0, limit),
    hidden: fits ? 0 : items.length - limit,
    open,
    toggle: () => setOpen((o) => !o),
  };
}

export function FoldButton({
  fold,
  noun,
  testId,
}: {
  fold: { hidden: number; open: boolean; toggle: () => void };
  /** What the hidden rows are, e.g. "repositories". */
  noun: string;
  testId: string;
}): ReactNode {
  if (fold.hidden === 0) return null;
  return (
    <Button
      type="button"
      variant="ghost"
      size="sm"
      onClick={fold.toggle}
      aria-expanded={fold.open}
      data-testid={testId}
      data-ui-bridge-id={testId}
    >
      {fold.open ? "Show fewer" : `Show ${fold.hidden} more ${noun}`}
    </Button>
  );
}

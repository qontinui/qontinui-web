"use client";

import { NAVIGATION_ONLY_PROPS } from "@/components/console";
import { cn } from "@/lib/utils";
import type { ListName } from "../_lib/lists";

/** The lists of the page, one below the other; the open one is marked. */
export function HeadingList({
  names,
  open,
  onOpen,
}: {
  names: readonly ListName[];
  /** Null while the search takes the place of the lists. */
  open: string | null;
  onOpen: (key: string) => void;
}) {
  return (
    <nav aria-label="Headings" className="sticky top-4 space-y-0.5">
      {names.map(({ key, title, count }) => (
        <button
          {...NAVIGATION_ONLY_PROPS}
          key={key}
          type="button"
          aria-current={key === open ? "true" : undefined}
          onClick={() => onOpen(key)}
          className={cn(
            "flex min-h-8 w-full items-baseline gap-2 rounded-md px-3 py-1.5 text-left text-[13px] leading-5 text-muted-foreground outline-none hover:bg-accent/60 hover:text-foreground focus-visible:ring-2 focus-visible:ring-ring",
            key === open && "bg-accent/60 font-medium text-foreground"
          )}
          data-testid={`overlord-rules-heading-${key}`}
        >
          <span className="min-w-0 flex-1 break-words">{title}</span>
          {count !== null && (
            <span className="tabular-nums text-foreground">{count}</span>
          )}
        </button>
      ))}
    </nav>
  );
}

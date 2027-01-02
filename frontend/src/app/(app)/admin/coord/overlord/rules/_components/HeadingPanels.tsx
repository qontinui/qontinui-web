"use client";

import type { ReactNode } from "react";
import { NAVIGATION_ONLY_PROPS } from "@/components/console";
import { OpensMark } from "../../_shared/OpensMark";
import type { ListName } from "../_lib/lists";

/** The lists of the page on a narrow screen: each one opens below its own name. */
export function HeadingPanels({
  names,
  open,
  onOpen,
  children,
}: {
  names: readonly ListName[];
  open: string | null;
  /** Null closes the one that is open. */
  onOpen: (key: string | null) => void;
  /** What stands in the open list. */
  children: ReactNode;
}) {
  return (
    <div className="space-y-1">
      {names.map(({ key, title, count }) => (
        <section key={key}>
          <h2>
            <button
              {...NAVIGATION_ONLY_PROPS}
              type="button"
              aria-expanded={key === open}
              onClick={() => onOpen(key === open ? null : key)}
              className="flex min-h-10 w-full items-center gap-2 rounded-md border border-border px-3 py-2 text-left text-sm leading-5 outline-none hover:bg-accent/60 focus-visible:ring-2 focus-visible:ring-ring"
              data-testid={`overlord-rules-heading-${key}`}
            >
              <OpensMark open={key === open} />
              <span className="min-w-0 flex-1 break-words">{title}</span>
              {count !== null && <span className="tabular-nums">{count}</span>}
            </button>
          </h2>
          {key === open && <div className="py-3">{children}</div>}
        </section>
      ))}
    </div>
  );
}

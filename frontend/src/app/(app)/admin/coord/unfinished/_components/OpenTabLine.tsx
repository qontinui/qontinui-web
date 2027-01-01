"use client";

import type { ReactNode } from "react";
import { rowAccentProps } from "@/components/console";
import { cn } from "@/lib/utils";

/**
 * One session whose tab is open: what it is, what is said about it, and what
 * the reader can do.
 *
 * What is said is never cut short. Below a 45rem list the three parts stand
 * under each other.
 */
export function OpenTabLine({
  name,
  facts = [],
  needsReader,
  children,
  action,
  "data-testid": testId,
}: {
  name: string;
  /** Short parts under the name. */
  facts?: readonly string[];
  /** Nothing but the reader ends what holds it. */
  needsReader: boolean;
  /** What is said about it. */
  children: ReactNode;
  action?: ReactNode;
  "data-testid"?: string;
}) {
  return (
    <li
      {...rowAccentProps(
        { attention: needsReader ? "author" : "none" },
        cn(
          "grid gap-x-4 gap-y-1 py-1 pr-1 pl-3 text-xs @min-[45rem]/open-tabs:grid-cols-[minmax(0,2fr)_minmax(0,3fr)_7rem]",
          facts.length > 0 ? "items-start" : "items-center",
          // As wide as the accent, so that all names stand in one column.
          !needsReader && "border-l-2 border-l-transparent"
        )
      )}
      data-testid={testId}
    >
      <div className="min-w-0">
        <p className="m-0 truncate font-medium" title={name}>
          {name}
        </p>
        {facts.length > 0 && (
          <p className="m-0 text-muted-foreground">{facts.join(" · ")}</p>
        )}
      </div>
      <div className="min-w-0">{children}</div>
      <div className="@min-[45rem]/open-tabs:text-right">{action}</div>
    </li>
  );
}

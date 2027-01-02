"use client";

import type { ReactNode } from "react";
import { NAVIGATION_ONLY_PROPS, rowAccentProps } from "@/components/console";
import type { Attention } from "@/components/console";
import { cn } from "@/lib/utils";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { OpensMark } from "../../_shared/OpensMark";
import { entryElement } from "../_lib/place";

/**
 * One rule in one line, which opens in place. Its title is the rule, so it is
 * never cut: one that does not fit goes on in a second line.
 */
export function EntryRow({
  entry,
  mark,
  attention,
  open,
  onToggle,
  children,
}: {
  entry: Entry;
  /** The one thing to know about it beside its title. */
  mark: string;
  attention: Attention;
  open: boolean;
  onToggle: () => void;
  /** The opened rule, where it stands in the list. */
  children?: ReactNode;
}) {
  return (
    <li id={entryElement(entry.id)} className="scroll-mt-8">
      <div
        {...rowAccentProps(
          { attention },
          cn(
            "relative rounded-md border border-border bg-card/30 transition-colors hover:bg-accent/60",
            open && "bg-accent/60",
            children && "rounded-b-none"
          )
        )}
      >
        <button
          {...NAVIGATION_ONLY_PROPS}
          type="button"
          aria-expanded={open}
          onClick={onToggle}
          className="flex min-h-9 w-full min-w-0 cursor-pointer items-center gap-2 rounded-md px-3 py-[3px] text-left text-[13px] leading-4 outline-none focus-visible:ring-2 focus-visible:ring-ring"
          data-testid={`overlord-rules-row-${entry.id}`}
        >
          <OpensMark open={open} />
          <span className="min-w-0 flex-1 items-center gap-4 @2xl/rules:flex">
            <span className="block min-w-0 flex-1 break-words">
              {entry.title}
            </span>{" "}
            <span className="block text-[11px] break-words text-muted-foreground @2xl/rules:max-w-[45%]">
              {mark}
            </span>
          </span>
        </button>
      </div>
      {children}
    </li>
  );
}

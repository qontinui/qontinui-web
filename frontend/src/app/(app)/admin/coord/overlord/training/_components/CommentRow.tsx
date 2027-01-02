"use client";

import type { ReactNode } from "react";
import { NAVIGATION_ONLY_PROPS, rowAccentProps } from "@/components/console";
import { cn } from "@/lib/utils";
import { dateInWords } from "../../_rules/_lib/dates";
import type { Entry } from "../../_rules/_lib/ruleModel";
import { lastSaid } from "../../_rules/_lib/yourWords";
import { OpensMark } from "../../_shared/OpensMark";
import { wordsInRow } from "../_lib/commentFacts";
import { whoActs } from "../_lib/commentMarks";
import { commentElement } from "../_lib/place";

const COLUMNS =
  "@4xl/lines:grid @4xl/lines:grid-cols-[minmax(0,1fr)_minmax(0,1fr)_9rem_5rem] @4xl/lines:items-center @4xl/lines:gap-3";

/** What the columns hold, where the rows stand as a table. */
export function RowHeadings() {
  return (
    <div
      className={cn("hidden px-3 text-xs text-muted-foreground", COLUMNS)}
      data-testid="overlord-training-headings"
    >
      <span className="pl-5">What it should do</span>
      <span>Your words</span>
      <span />
      <span className="text-right">Said</span>
    </div>
  );
}

/**
 * One comment: its title, which is never cut, your words, what is special about it,
 * and when you last said it. What happened and what is right stand in the opened
 * comment. A table line where there is room, else a few lines one below the other.
 */
export function CommentRow({
  comment,
  mark,
  now,
  open,
  onToggle,
  children,
}: {
  comment: Entry;
  /** What is special about it, or "". */
  mark: string;
  now: number;
  open: boolean;
  onToggle: () => void;
  /** The opened comment, where it stands in the list. */
  children?: ReactNode;
}) {
  const words = wordsInRow(comment);
  return (
    <li
      id={commentElement(comment.id)}
      className="scroll-mt-4 max-md:scroll-mt-14"
    >
      <div
        {...rowAccentProps(
          { attention: whoActs(comment) },
          cn(
            "rounded-md border border-border bg-card/30 transition-colors hover:bg-accent/60",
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
          className={cn(
            "block min-h-9.5 w-full min-w-0 cursor-pointer rounded-md px-3 py-[3px] text-left text-[13px] leading-4 outline-none focus-visible:ring-2 focus-visible:ring-ring",
            COLUMNS
          )}
          data-testid={`overlord-training-row-${comment.id}`}
        >
          <span className="flex min-w-0 items-start gap-1.5 font-medium">
            <OpensMark open={open} />
            <span className="min-w-0 break-words">{comment.title}</span>
          </span>
          <span
            className="line-clamp-1 break-words text-muted-foreground @max-4xl/lines:pl-5 @max-4xl/lines:empty:hidden @4xl/lines:line-clamp-2"
            title={words}
          >
            {words}
          </span>
          <span className="flex items-center gap-2 text-xs leading-4 text-muted-foreground @max-4xl/lines:pl-5 @4xl/lines:contents">
            <span className="order-last min-w-0 break-words @4xl/lines:order-none">
              {mark}
            </span>
            <span className="shrink-0 @4xl/lines:text-right">
              {dateInWords(lastSaid(comment), new Date(now))}
            </span>
          </span>
        </button>
      </div>
      {children}
    </li>
  );
}

"use client";

/**
 * InboxRow — the one-line row of `/admin/coord/questions`.
 *
 * Not `<RecordRow>`: that row is ONE button whose text is cut at the row's
 * edge, and here the text is the thing to read and the answer is one click
 * away. So the line holds a toggle and, beside it, a link — siblings, because
 * a link inside a button is invalid. The row is its own named container
 * (`@container/inbox-row`): from 45rem everything is on one line, and below
 * that the question takes up to three lines with its age and the link under
 * it. Row states, accent and keys follow `<RecordRow>`.
 */

import type { ReactNode } from "react";
import { ChevronDown, ChevronRight } from "lucide-react";
import { rowAccentClass } from "@/components/console";
import type { Attention } from "@/components/console/attention";

export function InboxRow({
  rowKey,
  text,
  title,
  aside,
  time,
  action,
  attention,
  statusKind,
  expanded,
  onToggle,
  className,
  children,
  "data-testid": testId,
}: {
  rowKey: string;
  text: string;
  /** Hover text, when it says more than `text`. */
  title?: string;
  /** What the row is about or why it stands; cut first when room is short. */
  aside?: ReactNode;
  time: ReactNode;
  /** The row's link. Rendered beside the toggle, never in it. */
  action?: ReactNode;
  attention: Attention;
  statusKind?: string;
  expanded: boolean;
  onToggle: () => void;
  className?: string;
  children?: ReactNode;
  "data-testid"?: string;
}) {
  const Chevron = expanded ? ChevronDown : ChevronRight;
  return (
    <div
      data-testid={testId}
      data-row-key={rowKey}
      className={["@container/inbox-row", className].filter(Boolean).join(" ")}
    >
      <div
        data-console-row=""
        data-attention={attention}
        data-status-kind={statusKind}
        className={[
          "flex flex-wrap items-center gap-x-3 border border-border rounded-md bg-card/30 hover:bg-accent/60 transition-colors text-sm @min-[45rem]/inbox-row:flex-nowrap",
          rowAccentClass({ attention }),
          expanded ? "rounded-b-none bg-accent/60" : "",
        ]
          .filter(Boolean)
          .join(" ")}
      >
        <button
          type="button"
          onClick={onToggle}
          aria-expanded={expanded}
          data-testid={testId && `${testId}-toggle`}
          className="flex min-w-0 basis-full grow items-start gap-2 px-3 pt-2 pb-1 text-left @min-[45rem]/inbox-row:basis-0 @min-[45rem]/inbox-row:items-center @min-[45rem]/inbox-row:py-2"
        >
          <Chevron className="mt-0.5 h-3.5 w-3.5 shrink-0 text-muted-foreground @min-[45rem]/inbox-row:mt-0" />
          <span className="flex min-w-0 grow flex-col gap-x-3 @min-[45rem]/inbox-row:flex-row @min-[45rem]/inbox-row:items-center">
            <span
              className="min-w-0 grow break-words line-clamp-3 @min-[45rem]/inbox-row:basis-0 @min-[45rem]/inbox-row:line-clamp-1"
              title={title ?? text}
            >
              {text}
            </span>
            {aside && (
              <span className="flex min-w-0 items-center gap-2 text-xs text-muted-foreground @min-[45rem]/inbox-row:max-w-[16rem] @min-[45rem]/inbox-row:shrink-0">
                {aside}
              </span>
            )}
          </span>
        </button>
        <span className="flex grow items-center justify-between gap-3 pb-2 pl-8 pr-3 @min-[45rem]/inbox-row:grow-0 @min-[45rem]/inbox-row:py-1 @min-[45rem]/inbox-row:pl-0">
          {time}
          {action}
        </span>
      </div>
      {expanded && children}
    </div>
  );
}

"use client";

/**
 * One library document, opened to be READ: its text, rendered, straight under
 * the row. Everything else the library knows about it (kind, versions, links)
 * is the full record, one press away.
 *
 * The text scrolls in a box of its own. At full height the return digest of
 * 2026-12-30 is 92,000 px tall (224,000 px on a phone), which puts Close and
 * the rest of the page out of reach.
 *
 * The text is written by agents, so it goes through `MarkdownView`, which
 * escapes HTML and loads no remote images.
 */

import { useEffect, useLayoutEffect, useRef, type MouseEvent } from "react";
import { Copy, History } from "lucide-react";
import { toast } from "sonner";
import { RecordDetail, absoluteTime, relativeTime } from "@/components/console";
import { Button } from "@/components/ui/button";
import { PlanText } from "../../plans/PlanText";
import { kindLabel, type WorkArtifactDetail } from "../types";

/** The anchor GitHub gives a heading, which is what report writers link to. */
export function headingAnchor(text: string): string {
  return text
    .trim()
    .toLowerCase()
    .replace(/[^\p{L}\p{N}\s_-]/gu, "")
    .replace(/\s/g, "-");
}

/** The heading `#anchor` names; a repeated heading counts `-1`, `-2`, … */
function findHeading(root: HTMLElement, anchor: string): HTMLElement | null {
  const seen = new Map<string, number>();
  for (const heading of root.querySelectorAll<HTMLElement>(
    "h1,h2,h3,h4,h5,h6"
  )) {
    const base = headingAnchor(heading.textContent ?? "");
    const n = seen.get(base) ?? 0;
    seen.set(base, n + 1);
    if ((n === 0 ? base : `${base}-${n}`) === anchor) return heading;
  }
  return null;
}

function decoded(fragment: string): string {
  try {
    return decodeURIComponent(fragment);
  } catch {
    return fragment;
  }
}

async function copyText(text: string) {
  try {
    await navigator.clipboard.writeText(text);
    toast.success("Text copied.");
  } catch {
    toast.error("The text could not be copied.");
  }
}

export function ArtifactReader({
  detail,
  inRow,
  onShowRecord,
  onClose,
  className,
}: {
  detail: WorkArtifactDetail;
  /** Opened under its own row, which already shows the title. */
  inRow: boolean;
  onShowRecord: () => void;
  onClose: () => void;
  className?: string;
}) {
  const rootRef = useRef<HTMLDivElement>(null);
  const textRef = useRef<HTMLDivElement>(null);
  const { id, body } = detail;

  // Opened away from the row or link that was pressed: bring it into view, or
  // the press looks as if it did nothing. A row whose text already shows stays
  // put; on a phone the text would start under the fold, so its row moves up.
  useEffect(() => {
    // Another document in the same box starts at its own top.
    if (textRef.current) textRef.current.scrollTop = 0;
    if (!inRow) {
      rootRef.current?.scrollIntoView?.({ block: "start" });
      return;
    }
    const top = textRef.current?.getBoundingClientRect().top ?? 0;
    rootRef.current
      ?.closest("[data-row-key]")
      ?.querySelector("[data-console-row]")
      ?.scrollIntoView?.({
        block: top > window.innerHeight * 0.6 ? "start" : "nearest",
      });
  }, [id, inRow]);

  // A link to another site opens beside the report, not over it. Before the
  // text is painted: there is no moment in which a press would leave the page.
  useLayoutEffect(() => {
    for (const a of textRef.current?.querySelectorAll<HTMLAnchorElement>(
      "a[href]"
    ) ?? []) {
      if (!/^https?:\/\//i.test(a.getAttribute("href") ?? "")) continue;
      a.target = "_blank";
      a.rel = "noopener noreferrer";
    }
  }, [id, body]);

  const followAnchor = (e: MouseEvent<HTMLDivElement>) => {
    const href = (e.target as Element).closest("a")?.getAttribute("href");
    const box = textRef.current;
    if (!href?.startsWith("#") || box === null) return;
    const heading = findHeading(box, decoded(href.slice(1)));
    if (heading === null) return;
    e.preventDefault();
    heading.tabIndex = -1;
    // The text moves; the page only when the top of the box is out of view.
    box.scrollTop +=
      heading.getBoundingClientRect().top -
      box.getBoundingClientRect().top -
      12;
    heading.scrollIntoView?.({ block: "nearest" });
    heading.focus({ preventScroll: true });
  };

  /** Closing leaves the reader at the row it was opened from. */
  const closeToRow = () => {
    const row = rootRef.current?.closest<HTMLElement>("[data-row-key]");
    onClose();
    requestAnimationFrame(() => {
      row?.scrollIntoView?.({ block: "nearest" });
      row
        ?.querySelector<HTMLElement>("[data-console-row]")
        ?.focus({ preventScroll: true });
    });
  };

  const rewritten = detail.current_version > 1;

  return (
    <div ref={rootRef}>
      <RecordDetail
        data-testid="artifact-reader"
        className={className}
        why={
          <div className="space-y-0.5">
            {!inRow && (
              <h3 className="break-words text-sm font-semibold">
                {detail.title || detail.slug}
              </h3>
            )}
            <p className="text-xs text-muted-foreground">
              {kindLabel(detail.kind)} ·{" "}
              {rewritten ? "last written" : "written"}{" "}
              {absoluteTime(detail.updated_at)} (
              {relativeTime(detail.updated_at)})
            </p>
          </div>
        }
        actions={
          <div className="flex flex-wrap items-center gap-2">
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={() => void copyText(body)}
              disabled={body === ""}
              data-testid="artifact-reader-copy"
            >
              <Copy className="size-3.5" aria-hidden />
              Copy text
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={onShowRecord}
              data-testid="artifact-reader-record"
            >
              <History className="size-3.5" aria-hidden />
              Versions and links
            </Button>
            <Button
              type="button"
              variant="outline"
              size="sm"
              onClick={closeToRow}
            >
              Close
            </Button>
          </div>
        }
        history={
          <div
            ref={textRef}
            onClick={followAnchor}
            className="max-h-[65vh] overflow-y-auto rounded-md border border-border bg-background/40 px-3 py-3 sm:px-4"
            tabIndex={0}
            role="region"
            aria-label={`Text of ${detail.title || detail.slug}`}
            data-testid="artifact-reader-text"
          >
            {body.trim() === "" ? (
              <p className="text-sm text-muted-foreground">
                This document has no text.
              </p>
            ) : (
              <PlanText
                body={body}
                title={detail.title}
                // Only plans carry the agents' checking record.
                fold={detail.kind === "plan"}
              />
            )}
          </div>
        }
      />
    </div>
  );
}

"use client";

/** A plan that waits for the operator: what it asks, and the way to answer. */

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { askVerb, askWords } from "./asks";
import { askHref, planHref } from "./links";
import { asksOf } from "./planLine";
import { readPlanRow } from "./readPlanRow";
import type { PlanRow } from "./types";
import { askedWords, spanWords } from "./words";

/** As much of a question as two lines hold. */
const MOST_ASKED = 220;

export function NeedsYouEntry({ row, now }: { row: PlanRow; now: number }) {
  const asks = asksOf(row);
  if (asks === null) return null;
  const { title } = readPlanRow(row, now);
  const open = askWords(asks.first);
  const waited = [
    open.since === null ? null : `waiting for ${spanWords(now - open.since)}`,
    asks.more > 0 ? `${asks.more} more` : null,
  ].filter((s) => s !== null);
  return (
    <li
      className="flex flex-wrap items-start gap-x-4 gap-y-2 px-3 py-2"
      data-testid="coord-plan-needs-you"
    >
      <div className="min-w-0 flex-1 basis-56 space-y-0.5">
        <Link
          href={planHref(row.slug)}
          title={title}
          className="line-clamp-2 text-sm font-medium underline-offset-2 [overflow-wrap:anywhere] hover:underline"
        >
          {title}
        </Link>
        <p
          className="line-clamp-2 text-[13px] text-foreground/90 [overflow-wrap:anywhere]"
          title={open.text}
        >
          {askedWords(open.text, MOST_ASKED)}
        </p>
        {waited.length > 0 && (
          <p className="text-xs text-muted-foreground">{waited.join(" · ")}</p>
        )}
      </div>
      <Button asChild size="sm" variant="outline">
        <Link href={askHref(asks.first)}>{askVerb(open)}</Link>
      </Button>
    </li>
  );
}

"use client";

/** A plan that waits for the operator: what it asks, and the way to answer. */

import Link from "next/link";
import { Button } from "@/components/ui/button";
import { askVerb, askWords } from "./asks";
import { askHref, planHref } from "./links";
import { asksOf } from "./planLine";
import { readPlanRow } from "./readPlanRow";
import type { Ask, PlanRow } from "./types";
import { askedWords, spanWords } from "./words";

/** As much of a question as two lines hold. */
const MOST_ASKED = 220;

export function NeedsYouEntry({ row, now }: { row: PlanRow; now: number }) {
  const asks = asksOf(row);
  const { title } = readPlanRow(row, now);
  // Coord counts it, so it must be seen.
  if (asks === null)
    return (
      <li className="px-3 py-2" data-testid="coord-plan-needs-you">
        <Link
          href={planHref(row.slug)}
          className="text-sm font-semibold underline-offset-2 [overflow-wrap:anywhere] hover:underline"
        >
          {title}
        </Link>
        <p className="text-sm text-foreground/90">
          What it asks could not be read.
        </p>
      </li>
    );
  return (
    <AskEntry
      plan={{ slug: row.slug, title }}
      ask={asks.first}
      more={asks.more}
      now={now}
    />
  );
}

export function AskEntry({
  plan,
  ask,
  more,
  now,
}: {
  /** The plan that asks it; null when that is not known. */
  plan: { slug: string; title: string } | null;
  ask: Ask;
  /** How many more things it asks. */
  more: number;
  now: number;
}) {
  const open = askWords(ask);
  const waited = [
    open.since === null ? null : `waiting for ${spanWords(now - open.since)}`,
    more > 0 ? `${more} more` : null,
  ].filter((s) => s !== null);
  return (
    <li
      className="flex flex-wrap items-start gap-x-4 gap-y-2 px-3 py-2"
      data-testid="coord-plan-needs-you"
    >
      <div className="min-w-0 flex-1 basis-56 space-y-0.5">
        {plan !== null && (
          <Link
            href={planHref(plan.slug)}
            title={plan.title}
            className="line-clamp-2 text-sm font-semibold underline-offset-2 [overflow-wrap:anywhere] hover:underline"
          >
            {plan.title}
          </Link>
        )}
        <p
          className="line-clamp-2 text-sm text-foreground/90 [overflow-wrap:anywhere]"
          title={open.text}
        >
          {askedWords(open.text, MOST_ASKED)}
        </p>
        {waited.length > 0 && (
          <p className="text-xs text-muted-foreground">{waited.join(" · ")}</p>
        )}
      </div>
      <Button asChild size="sm" variant="outline">
        <Link
          href={askHref(ask)}
          aria-label={`${askVerb(open)}: ${plan?.title ?? askedWords(open.text, 60)}`}
        >
          {askVerb(open)}
        </Link>
      </Button>
    </li>
  );
}

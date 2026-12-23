"use client";

/**
 * BilledFigure — the ONLY component on a lens surface that may render money a
 * provider actually billed (plan
 * `2026-10-04-ci-dashboard-in-the-dev-ops-console` Phase 5b).
 *
 * The sibling of `CostFigure`, for the opposite kind of number. `CostFigure`
 * renders a per-task equivalent and says beside it "list-price equivalent, not
 * your bill"; that label on an invoiced amount would be false. This renders
 * the billed amount, optionally over the limit it is measured against, and
 * keeps the rule the two share (plan `2026-10-23-console-presentation-spaces`
 * D3.1): in PRESENTATION mode, or while the mode is unresolved, there is no
 * figure in the DOM at all, not even in an attribute.
 *
 * An amount nobody could establish is UNKNOWN, never $0: pass `null`. The
 * caller says WHY it is unknown, in its own words beside this.
 *
 * `src/test/costRenderScan.ts` knows this component by name and module, as it
 * knows `CostFigure`, but only in the files it lists (`BILLED_FIGURE_FILES`),
 * so a per-task cost cannot shed its label by coming through here.
 */

import { cn } from "@/lib/utils";
import { COST_WITHHELD_TEXT, formatCostAmount } from "./CostFigure";
import { usePresentationMode } from "./PresentationModeProvider";

const MICROS_PER_UNIT = 1_000_000;

export interface BilledFigureProps {
  /** Billed so far, in millionths of `currency`. `null` → UNKNOWN. */
  amountMicros: number | null;
  /** The limit it is measured against, same unit. `null` → none is shown. */
  limitMicros?: number | null;
  /** ISO 4217. Default `"USD"`, as `CostFigure`'s. */
  currency?: string;
  className?: string;
  "data-testid"?: string;
}

/** A bill can net below zero (credits over usage), which a cost cannot. */
function formatBilled(
  micros: number | null | undefined,
  currency: string
): string | null {
  if (micros === null || micros === undefined) return null;
  const text = formatCostAmount(Math.abs(micros) / MICROS_PER_UNIT, currency);
  if (text === null || micros >= 0) return text;
  // A credit too small to state sits just ABOVE the smallest stated credit.
  return text.startsWith("<") ? `>-${text.slice(1)}` : `-${text}`;
}

export function BilledFigure({
  amountMicros,
  limitMicros,
  currency = "USD",
  className,
  "data-testid": testId,
}: BilledFigureProps) {
  const { presenting } = usePresentationMode();
  if (presenting) {
    return (
      <span
        className={cn("text-muted-foreground italic", className)}
        data-testid={testId}
        data-cost-figure="withheld"
      >
        {COST_WITHHELD_TEXT}
      </span>
    );
  }
  const amount = formatBilled(amountMicros, currency) ?? "UNKNOWN";
  const limit = formatBilled(limitMicros, currency);
  return (
    <span className={className} data-testid={testId} data-cost-figure="figure">
      {limit === null ? amount : `${amount} / ${limit}`}
    </span>
  );
}

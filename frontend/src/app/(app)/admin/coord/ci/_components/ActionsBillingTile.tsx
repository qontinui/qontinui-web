"use client";

/**
 * One tile: GitHub Actions spend this month against its ceiling, linking to
 * the Costs page, which is the source of record (plan
 * `2026-10-04-ci-dashboard-in-the-dev-ops-console` Phase 5b).
 *
 * A failed re-read shows UNKNOWN rather than the previous amount, the rule the
 * Costs page's own spend reads follow (`useSpend`). Mount it with the active
 * project as its `key`, so one project's spend is never shown under another;
 * with `hold` until the project list has resolved (see `useOverviewProject`),
 * and `holdError` when it failed, so the tile says that and not "not read yet";
 * and inside `OperatorOnly`: presentation mode shows no cost and reads none.
 */

import { useCallback, useState } from "react";
import Link from "next/link";
import { ExternalLink } from "lucide-react";
import { RowTime, StatCluster } from "@/components/console";
import { BilledFigure } from "@/components/presentation";
import { useSingleFlightPoll } from "@/components/operations/useSingleFlightPoll";
import { fetchSpendSummary } from "@/app/(app)/overview/_lib/spend-api";
import { deriveActionsBilling, type BillingRead } from "../_lib/actionsBilling";

/** The collector imports GitHub's figures at most hourly; this has to notice. */
export const BILLING_POLL_MS = 600_000;

/** The first day of the current billing (UTC) month. */
function monthStart(now: Date): string {
  return `${now.toISOString().slice(0, 7)}-01`;
}

export function ActionsBillingTile({
  hold,
  holdError,
}: {
  hold: boolean;
  /** Why the project list failed; `null` when it has not. */
  holdError: string | null;
}) {
  const [read, setRead] = useState<BillingRead>({ state: "loading" });
  const poll = useCallback(
    async (isCurrent: () => boolean) => {
      if (hold) return;
      try {
        const summary = await fetchSpendSummary({
          groupBy: "product",
          from: monthStart(new Date()),
        });
        if (!isCurrent()) return;
        if (
          !Array.isArray(summary?.vendors) ||
          !Array.isArray(summary.series)
        ) {
          setRead({ state: "error", message: "the answer carried no figures" });
          return;
        }
        setRead({ state: "ready", summary });
      } catch (err) {
        if (!isCurrent()) return;
        setRead({
          state: "error",
          message: err instanceof Error ? err.message : String(err),
        });
      }
    },
    [hold]
  );
  useSingleFlightPoll(poll, BILLING_POLL_MS);

  const billing = deriveActionsBilling(
    holdError === null
      ? read
      : { state: "error", message: `the project list: ${holdError}` }
  );
  return (
    <div
      className="flex flex-wrap items-center gap-2 text-xs text-muted-foreground"
      data-testid="ci-actions-spend"
      data-known={billing.known}
    >
      <StatCluster
        stats={[
          {
            key: "actions-spend-mtd",
            label: "Actions spend MTD",
            value: (
              <BilledFigure
                amountMicros={billing.amountMicros}
                limitMicros={billing.limitMicros}
                currency={billing.currency}
              />
            ),
            tone: billing.tone,
            title: billing.title,
            "data-testid": "ci-actions-spend-stat",
          },
        ]}
      />
      <span data-testid="ci-freshness-actions-spend" className="shrink-0">
        <RowTime
          at={billing.fetchedAt}
          verb="GitHub billing fetched"
          absent={{
            label: "freshness unknown",
            title:
              "GitHub billing fetched: no successful fetch is known, so how current this figure is is unknown",
          }}
        />
      </span>
      <Link
        href="/overview/financials"
        className="inline-flex items-center gap-0.5 font-medium text-foreground underline underline-offset-2 hover:no-underline"
        data-testid="ci-actions-spend-link"
      >
        Overview → Costs
        <ExternalLink className="h-3 w-3" />
      </Link>
    </div>
  );
}

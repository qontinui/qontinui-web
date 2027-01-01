"use client";

/**
 * The baseline estimate's labour beside the time actually logged, phase by
 * phase. Every figure and every difference is the server's
 * (`GET /overview/costs/estimate-comparison`): money is compared only where
 * both sides are known in full, and the page says why where it is not.
 */

import { Skeleton } from "@/components/ui/skeleton";
import { LoadFailure } from "@/components/overview/LoadFailure";
import {
  formatDecimal,
  formatMicros,
  toNumber,
} from "@/components/overview/money";
import { useOverviewPin } from "@/components/overview/view-context";
import { useLoad } from "../../_hooks/useLoad";
import {
  fetchEstimateComparison,
  type ComparisonFigures,
  type NoCostReason,
} from "../../_lib/effort-api";

const WHY_NO_COST: Record<NoCostReason, string> = {
  labour_not_billed:
    "This project doesn't bill labour, so logged time has no cost to compare.",
  labour_fixed_fee:
    "Labour is a fixed fee on this project, so logged time has no cost of its own to compare.",
  estimate_not_priced:
    "Some of the planned work has no day rate, so its cost can't be compared.",
  time_not_priced:
    "Some of the logged time has no day rate, so its cost isn't known in full.",
  mixed_currencies:
    "The planned work and the logged time are priced in more than one currency, so their costs aren't compared.",
};

const NUMBER = "whitespace-nowrap px-2 py-1.5 text-right tabular-nums";

function signed(text: string | null, value: number | null): string {
  if (text === null || value === null) return "—";
  return value > 0 ? `+${text}` : text;
}

interface Cells {
  planned: string;
  logged: string;
  difference: string;
  plannedCost: string;
  loggedCost: string;
  costDifference: string;
}

export function EstimateComparison({
  projectId,
  hold,
  refreshToken,
}: {
  projectId: string | null;
  hold: boolean;
  /** Moves after any write on the page. */
  refreshToken: number;
}) {
  const pin = useOverviewPin();
  const read = useLoad(
    () => fetchEstimateComparison({ pin }),
    [refreshToken],
    hold,
    projectId,
    pin
  );
  if (read.state === "loading")
    return (
      <Skeleton
        className="h-32 w-full"
        data-ui-bridge-id="overview.costs.comparison.loading"
      />
    );
  if (read.state === "error")
    return (
      <LoadFailure
        what="the comparison with the estimate"
        message={read.message}
        uiBridgeId="overview.costs.comparison.error"
        announce={false}
      />
    );
  const { data } = read;
  if (data.estimate_id === null || data.total === null)
    return (
      <p
        className="text-sm text-muted-foreground"
        data-ui-bridge-id="overview.costs.comparison.none"
      >
        No estimate is marked as the baseline yet, so there is nothing to
        compare with. Mark one on the Team page.
      </p>
    );

  const money = (micros: number | null) =>
    formatMicros(micros, data.currency) ?? "—";
  const days = (value: string) => formatDecimal(value, 1) ?? "—";
  const cells = (f: ComparisonFigures): Cells => ({
    planned: days(f.planned_person_days),
    logged: days(f.logged_person_days),
    difference: signed(
      formatDecimal(f.difference_person_days, 1),
      toNumber(f.difference_person_days)
    ),
    plannedCost: money(f.planned_fee_micros),
    loggedCost: money(f.logged_cost_micros),
    costDifference: signed(
      formatMicros(f.difference_micros, data.currency),
      f.difference_micros
    ),
  });
  const unplanned = (u: typeof data.no_phase): Cells => ({
    planned: "—",
    logged: days(u.logged_person_days),
    difference: "—",
    plannedCost: "—",
    loggedCost: money(u.logged_cost_micros),
    costDifference: "—",
  });
  const hasTime = (u: typeof data.no_phase) =>
    (toNumber(u.logged_hours) ?? 0) > 0;
  const rows: { key: string; name: string; cells: Cells }[] = [
    ...data.phases.map((p) => ({
      key: p.phase_id,
      name: `${p.code} ${p.name}`,
      cells: cells(p),
    })),
    ...(hasTime(data.no_phase)
      ? [{ key: "none", name: "No phase", cells: unplanned(data.no_phase) }]
      : []),
    ...(hasTime(data.other_estimates)
      ? [
          {
            key: "other",
            name: "Phases of other estimates",
            cells: unplanned(data.other_estimates),
          },
        ]
      : []),
  ];
  const showCost = data.labour_billing === "day_rates";
  const why = data.total.no_cost_reason;
  const clientHours = toNumber(data.client_side_hours) ?? 0;

  const row = (name: string, c: Cells) => (
    <>
      <th scope="row" className="px-2 py-1.5 text-left font-normal">
        {name}
      </th>
      <td className={NUMBER}>{c.planned}</td>
      <td className={NUMBER}>{c.logged}</td>
      <td className={NUMBER}>{c.difference}</td>
      {showCost && (
        <>
          <td className={NUMBER}>{c.plannedCost}</td>
          <td className={NUMBER}>{c.loggedCost}</td>
          <td className={NUMBER}>{c.costDifference}</td>
        </>
      )}
    </>
  );

  return (
    <div
      className={`space-y-2 ${read.refreshing ? "opacity-60" : ""}`}
      aria-busy={read.refreshing === true}
      data-ui-bridge-id="overview.costs.comparison"
    >
      <div className="overflow-x-auto rounded-md border border-border">
        <table className="w-full min-w-[36rem] border-collapse text-sm">
          <caption className="px-2 py-2 text-left text-xs text-muted-foreground">
            Against “{data.estimate_name}”. Work is in days of one person.
          </caption>
          <thead>
            <tr className="border-b border-border text-muted-foreground">
              <th scope="col" className="px-2 py-2 text-left font-medium">
                Phase
              </th>
              {[
                "Planned days",
                "Logged days",
                "Difference",
                ...(showCost
                  ? ["Planned cost", "Logged cost", "Cost difference"]
                  : []),
              ].map((label) => (
                <th
                  key={label}
                  scope="col"
                  className="px-2 py-2 text-right font-medium"
                >
                  {label}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {rows.map((r) => (
              <tr key={r.key} className="border-b border-border/60">
                {row(r.name, r.cells)}
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr
              className="font-medium text-foreground"
              data-ui-bridge-id="overview.costs.comparison.total"
            >
              {row("Total", cells(data.total))}
            </tr>
          </tfoot>
        </table>
      </div>
      {why && (
        <p
          className="text-xs text-muted-foreground"
          data-ui-bridge-id="overview.costs.comparison.why"
        >
          {WHY_NO_COST[why]}
        </p>
      )}
      {clientHours > 0 && (
        <p
          className="text-xs text-muted-foreground"
          data-ui-bridge-id="overview.costs.comparison.client"
        >
          Leaves out {formatDecimal(data.client_side_hours)} hours logged by the
          client’s own people, whom the estimate doesn’t bill.
        </p>
      )}
    </div>
  );
}

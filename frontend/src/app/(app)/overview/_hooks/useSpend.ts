"use client";

/**
 * Everything the provider-reported spend sections read. Each read reports
 * `loading`, `error` or its data on its own, so one failing never blanks the
 * others (or the Costs ledger above them), and no failure is shown as an
 * empty — let alone a $0 — project.
 *
 * Nothing is read while `hold` is true — the active-project header comes from
 * the project list, and an earlier read could answer for the wrong project.
 * `projectId` re-runs every read from scratch when the project changes;
 * `refreshToken` re-runs them in place after a write on the Costs page,
 * since the spend figures read the same ledger.
 */

import { useOverviewPin } from "@/components/overview/view-context";
import {
  fetchRenewals,
  fetchSpendSummary,
  type Renewal,
  type SpendSummary,
} from "../_lib/spend-api";
import { useLoad } from "./useLoad";

export type BreakdownBy = "scope" | "sku";

export function useSpend({
  projectId,
  hold,
  refreshToken,
  breakdownBy,
  breakdownVendor,
}: {
  projectId: string | null;
  hold: boolean;
  refreshToken: number;
  breakdownBy: BreakdownBy;
  breakdownVendor: string | null;
}) {
  const pin = useOverviewPin();
  const summary = useLoad<SpendSummary>(
    () => fetchSpendSummary({ groupBy: "day" }, { pin }),
    [refreshToken],
    hold,
    projectId,
    pin
  );
  const breakdown = useLoad<SpendSummary>(
    () =>
      fetchSpendSummary(
        { groupBy: breakdownBy, vendor: breakdownVendor },
        { pin }
      ),
    [refreshToken, breakdownBy, breakdownVendor],
    hold,
    projectId,
    pin
  );
  const renewals = useLoad<Renewal[]>(
    () => fetchRenewals(60, { pin }),
    [refreshToken],
    hold,
    projectId,
    pin
  );
  return { summary, breakdown, renewals };
}

/**
 * Wire-shaped spend fixtures (the generated `SpendSummary` types) shared by
 * the spend rules' tests and the Costs page's.
 */

import type { SpendSummary, SpendVendor, UnattributedSpend } from "./spend-api";

export function vendor(over: Partial<SpendVendor> = {}): SpendVendor {
  return {
    id: "gh",
    name: "GitHub",
    category: "source_hosting",
    connector: "github_billing",
    status: "ok",
    status_reason: null,
    last_ok_at: "2026-10-03T06:10:00Z",
    newest_complete_day: "2026-10-02",
    oldest_covered_day: null,
    uncovered_days: null,
    awaiting_amount_days: [],
    foreign_currency_days: [],
    expected_lag_hours: 24,
    provenance: "as reported by GitHub billing usage API",
    month_to_date_micros: 997_790_000,
    ceiling_micros: 750_000_000,
    ceiling_pct: 133,
    ceiling_basis_micros: 997_790_000,
    ceiling_product_filter: ["actions"],
    today_micros: 249_124_000,
    yesterday_micros: 359_446_000,
    last_month_micros: 3_867_340_000,
    balance_micros: null,
    connector_status: null,
    credential_status: null,
    warnings: [],
    ...over,
  };
}

export const workspace = vendor({
  id: "gw",
  name: "Google Workspace",
  connector: null,
  status: "manual",
  provenance: "entered on the Costs page",
  newest_complete_day: null,
  last_ok_at: null,
  month_to_date_micros: 36_000_000,
  ceiling_micros: null,
  ceiling_pct: null,
  ceiling_basis_micros: null,
  ceiling_product_filter: null,
  today_micros: 1_200_000,
  yesterday_micros: 1_200_000,
  last_month_micros: 36_000_000,
});

export function bucket(
  over: Partial<UnattributedSpend> = {}
): UnattributedSpend {
  return {
    status_reason: null,
    awaiting_amount_days: [],
    foreign_currency_days: [],
    month_to_date_micros: 5_000_000,
    today_micros: 0,
    yesterday_micros: 0,
    last_month_micros: 0,
    ...over,
  };
}

export function summary(over: Partial<SpendSummary> = {}): SpendSummary {
  return {
    currency: "USD",
    view: "charged",
    from: "2026-10-01",
    to: "2026-10-03",
    generated_at: "2026-10-03T07:00:00Z",
    vendors: [vendor(), workspace],
    unattributed: bucket(),
    series: [],
    totals: { net_micros: 0, partial: false, unknown_vendors: [] },
    alerts: [],
    ...over,
  };
}

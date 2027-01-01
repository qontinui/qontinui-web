/**
 * The provider-reported spend read, client side (plan
 * `2026-10-03-provider-reported-spend-collection-alerts-and-mobile`, Phase 4):
 * `GET /overview/spend/summary` and `GET /overview/spend/renewals`
 * (`backend/app/spend/summary.py`).
 *
 * The wire shapes are the GENERATED ones (`SpendSummary`, `RenewalsRead`, …
 * from the backend's response models via the OpenAPI snapshot), so a backend
 * change to them is a type error here rather than a silent drift.
 *
 * Every amount is the provider's own statement, or money entered on this
 * Costs page, as integer micros. A figure the server could not establish is
 * `null` — never 0 — and nothing here turns one into the other.
 */

import type { components } from "@/lib/api-client/generated-types";
import {
  OVERVIEW_API,
  type RequestOptions,
} from "@/components/overview/editing/api";
import { pinned } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";

type Schemas = components["schemas"];

export type SpendSummary = Schemas["SpendSummary"];
export type SpendVendor = Schemas["VendorSummary"];
export type UnattributedSpend = Schemas["UnattributedSummary"];
export type SpendSeriesRow = Schemas["SeriesPoint"];
export type SpendAlert = Schemas["AlertOut"];
export type Renewal = Schemas["Renewal"];
type RenewalsRead = Schemas["RenewalsRead"];

export type SpendGroupBy = "day" | "month" | "scope" | "sku" | "product";

const SPEND_API = `${OVERVIEW_API}/spend`;

export interface SummaryQuery {
  groupBy: SpendGroupBy;
  vendor?: string | null;
  from?: string;
  to?: string;
}

export function fetchSpendSummary(
  query: SummaryQuery,
  { pin }: RequestOptions = {}
): Promise<SpendSummary> {
  const qs = new URLSearchParams({ group_by: query.groupBy });
  if (query.vendor) qs.set("vendor", query.vendor);
  if (query.from) qs.set("from", query.from);
  if (query.to) qs.set("to", query.to);
  return httpClient.get<SpendSummary>(
    `${SPEND_API}/summary?${qs.toString()}`,
    pinned(pin)
  );
}

export async function fetchRenewals(
  days = 60,
  { pin }: RequestOptions = {}
): Promise<Renewal[]> {
  const body = await httpClient.get<RenewalsRead>(
    `${SPEND_API}/renewals?days=${days}`,
    pinned(pin)
  );
  return body.renewals;
}

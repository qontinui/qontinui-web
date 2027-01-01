/**
 * Logged time, the ledger and the estimate comparison, client side (plan
 * `2026-09-20-overview-authoring-layer` Phase 5).
 *
 * `effort_entries` is a resource on the overview authoring contract, read and
 * written through the kit. The ledger and the comparison are reads beyond it
 * (`backend/app/overview/cost_ledger.py`): the server orders, converts and
 * compares, and nothing here adds anything up.
 *
 * The shapes are the GENERATED ones, so a backend change to them is a type
 * error here. Money is integer micros; `null` is not known, never 0. Hours and
 * person-days are decimal strings.
 */

import type { components } from "@/lib/api-client/generated-types";
import {
  OVERVIEW_API,
  fetchLedgerFile,
  listResource,
  type RequestOptions,
} from "@/components/overview/editing/api";
import { pinned } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import type { PhaseChoice, RoleChoice } from "./effort";
import { ESTIMATES, fetchRollup, type EstimateRecord } from "./estimate-api";

type Schemas = components["schemas"];

/** Registry name and route segment. */
export const EFFORT_ENTRIES = "effort_entries";
export const EFFORT_ENTRIES_PATH = "costs/effort-entries";

export type EffortEntry = Schemas["EffortEntryRead"];
export type LedgerPage = Schemas["LedgerPage"];
export type LedgerRow = Schemas["LedgerRow"];
export type LedgerKind = LedgerRow["kind"];
export type EstimateComparison = Schemas["EstimateComparison"];
export type ComparisonFigures = Schemas["ComparisonFigures"];
export type NoCostReason = NonNullable<ComparisonFigures["no_cost_reason"]>;

/** What time can be logged against. */
export interface TimeChoices {
  roles: RoleChoice[];
  phases: PhaseChoice[];
}

/** The roles and phases of the baseline estimate, the one that prices time;
 *  none when no estimate is marked as it. */
export async function fetchTimeChoices({
  pin,
}: RequestOptions = {}): Promise<TimeChoices> {
  const { items } = await listResource<EstimateRecord>(ESTIMATES, undefined, {
    pin,
  });
  const baseline = items.find((e) => e.is_baseline);
  if (!baseline) return { roles: [], phases: [] };
  const { roles, phases } = await fetchRollup(baseline.id, { pin });
  return {
    roles: roles.map(({ code, name }) => ({ code, name })),
    phases: phases.map(({ id, code, name }) => ({ id, code, name })),
  };
}

/** The most rows one CSV carries (`MAX_EXPORT_ROWS` on the server). */
export const MAX_CSV_ROWS = 50_000;

export interface LedgerFilter {
  /** Empty for every kind. */
  kind: LedgerKind | "";
  /** An id, `none`, or empty for any. */
  categoryId: string;
  phaseId: string;
  /** `YYYY-MM-DD`, or empty for no bound. */
  from: string;
  to: string;
}

export const NO_FILTER: LedgerFilter = {
  kind: "",
  categoryId: "",
  phaseId: "",
  from: "",
  to: "",
};

export function ledgerParams(filter: LedgerFilter): Record<string, string> {
  return {
    ...(filter.kind ? { kind: filter.kind } : {}),
    ...(filter.categoryId ? { category_id: filter.categoryId } : {}),
    ...(filter.phaseId ? { phase_id: filter.phaseId } : {}),
    ...(filter.from ? { from: filter.from } : {}),
    ...(filter.to ? { to: filter.to } : {}),
  };
}

export function fetchLedger(
  filter: LedgerFilter,
  limit: number,
  { pin }: RequestOptions = {}
): Promise<LedgerPage> {
  const qs = new URLSearchParams({
    ...ledgerParams(filter),
    limit: String(limit),
  });
  return httpClient.get<LedgerPage>(
    `${OVERVIEW_API}/costs/ledger?${qs.toString()}`,
    pinned(pin)
  );
}

/** Every matching row as a spreadsheet file, not only the ones on screen. */
export function fetchLedgerCsv(
  filter: LedgerFilter,
  { pin }: RequestOptions = {}
): Promise<Blob> {
  return fetchLedgerFile(ledgerParams(filter), { pin });
}

export function fetchEstimateComparison({
  pin,
}: RequestOptions = {}): Promise<EstimateComparison> {
  return httpClient.get<EstimateComparison>(
    `${OVERVIEW_API}/costs/estimate-comparison`,
    pinned(pin)
  );
}

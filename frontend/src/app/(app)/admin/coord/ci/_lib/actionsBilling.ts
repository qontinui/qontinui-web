/**
 * What the "Actions spend MTD" tile on /admin/coord/ci says, derived from the
 * spend collector's own read (`GET /overview/spend/summary`).
 *
 * Plan `2026-10-04-ci-dashboard-in-the-dev-ops-console` Phase 5b. The source
 * of record is `/overview/financials` (`success_metric/github-actions-monthly-spend`),
 * and the ceiling is the GitHub rule's own, never a constant here. The amount
 * is the sum of the Actions lines in the SKU series, so it is the Actions share
 * whatever products the rule counts. Amounts leave this module as numbers for
 * `BilledFigure` to render.
 *
 * **A ceiling of zero is a ceiling**: any spend is over it, and $0 is not.
 *
 * **Unknown is not zero.** A figure the server could not establish, a read
 * that failed, and a month GitHub has reported no Actions line for are all
 * UNKNOWN.
 */

import type { StatTone } from "@/components/console";
import {
  isOwnerUnknown,
  meterTone,
  monthKey,
} from "@/app/(app)/overview/_lib/spendStatus";
import type {
  SpendSummary,
  SpendVendor,
} from "@/app/(app)/overview/_lib/spend-api";

/** The connector key of the vendor that carries GitHub Actions billing. */
export const GITHUB_BILLING_CONNECTOR = "github_billing";

export type BillingRead =
  | { state: "loading" }
  | { state: "error"; message: string }
  | { state: "ready"; summary: SpendSummary };

export interface ActionsBilling {
  /** Whether the amount is known; `false` = `amountMicros` is `null`. */
  known: boolean;
  /** Billed this month, in millionths of `currency`; `null` = UNKNOWN. */
  amountMicros: number | null;
  /** The monthly ceiling that covers Actions; `null` when none is known to. */
  limitMicros: number | null;
  /** As the server sent it; absent when no summary was read. */
  currency?: string;
  tone: StatTone;
  title: string;
  /** When GitHub's figures were last fetched; `null` when that is unknown. */
  fetchedAt: string | null;
}

/** The product key the GitHub connector stores Actions usage under. */
const ACTIONS_PRODUCT = "actions";

/** `wider`: the ceiling counts Actions and other GitHub products too. */
type CeilingScope = "actions" | "wider" | "not-actions";

/** What the ceiling counts, seen from Actions. No filter counts everything. A
 *  server that does not send the filter has not said what it counts. */
function ceilingScope(vendor: SpendVendor): CeilingScope {
  const products = vendor.ceiling_product_filter;
  if (products === undefined) return "not-actions";
  if (products === null || products.length === 0) return "wider";
  if (!products.includes(ACTIONS_PRODUCT)) return "not-actions";
  return products.every((p) => p === ACTIONS_PRODUCT) ? "actions" : "wider";
}

/** The Actions lines GitHub reported in the read's window. The read is grouped
 *  by SKU (`Actions Linux`); an `actions_linux` spelling matches too. */
function actionsLines(
  summary: SpendSummary,
  vendor: SpendVendor
): SpendSummary["series"] {
  return summary.series.filter(
    (row) =>
      row.vendor_id === vendor.id &&
      row.source === "connector" &&
      /^actions(?![a-z])/i.test(row.key)
  );
}

function sumNet(lines: SpendSummary["series"]): number {
  return lines.reduce((net, row) => net + row.net_micros, 0);
}

/** Whether `spent` is at or past `limit`. Nothing spent is within a limit of
 *  zero; anything spent is over it. */
function isOver(spent: number | null, limit: number | null): boolean {
  if (spent === null || limit === null) return false;
  return limit === 0 ? spent > 0 : spent >= limit;
}

/** Why the figure cannot be stated, or `null` when it can. */
function unknownReason(
  summary: SpendSummary,
  vendor: SpendVendor,
  lines: SpendSummary["series"]
): string | null {
  const said = vendor.status_reason?.trim();
  if (isOwnerUnknown(vendor)) {
    return said || `the GitHub billing import reads "${vendor.status}"`;
  }
  if (
    vendor.month_to_date_micros === null &&
    vendor.awaiting_amount_days.length > 0
  ) {
    return said || "a GitHub charge this month is awaiting its amount";
  }
  if (vendor.month_to_date_micros === null) {
    return said || "GitHub's figures do not cover every day of this month yet";
  }
  // The figures above are for the server's current month; the lines are for the
  // window this browser asked for. They agree unless its clock is in another month.
  if (monthKey(summary.from) !== monthKey(summary.to)) {
    return "the answer covers more than this month";
  }
  if (lines.length === 0) {
    return "GitHub has reported no Actions usage for this month yet";
  }
  // The server counts Actions by product, this by SKU name. Where both state
  // the same thing they must agree, or one of them missed a line.
  if (
    ceilingScope(vendor) === "actions" &&
    vendor.ceiling_basis_micros !== null &&
    vendor.ceiling_basis_micros !== sumNet(lines)
  ) {
    return "the Actions lines GitHub reported do not come to what the ceiling counted";
  }
  return null;
}

function unknownBilling(
  reason: string,
  stated: Partial<ActionsBilling> = {}
): ActionsBilling {
  return {
    known: false,
    amountMicros: null,
    limitMicros: null,
    tone: "warning",
    title: `Actions spend this month is unknown, not zero: ${reason}`,
    fetchedAt: null,
    ...stated,
  };
}

export function deriveActionsBilling(read: BillingRead): ActionsBilling {
  if (read.state === "loading") {
    return unknownBilling("it has not been read yet", { tone: "muted" });
  }
  if (read.state === "error") {
    return unknownBilling(`the read failed (${read.message})`);
  }
  const { summary } = read;
  const [vendor, ...others] = summary.vendors.filter(
    (v) => v.connector === GITHUB_BILLING_CONNECTOR
  );
  if (!vendor) {
    return unknownBilling("this project has no GitHub billing source");
  }
  if (others.length > 0) {
    return unknownBilling(
      "this project has several GitHub billing sources, and one of them is not the whole"
    );
  }
  const scope = ceilingScope(vendor);
  const limit = scope === "not-actions" ? null : vendor.ceiling_micros;
  const stated = {
    limitMicros: limit,
    currency: summary.currency,
    fetchedAt: vendor.last_ok_at,
  };
  const lines = actionsLines(summary, vendor);
  const reason = unknownReason(summary, vendor, lines);
  if (reason !== null) return unknownBilling(reason, stated);

  const amount = sumNet(lines);
  const notes = [
    "Net GitHub Actions spend this month, as GitHub billing reports it: every charge whose SKU is named Actions.",
    limit === null
      ? "No monthly ceiling is known to cover it."
      : scope === "wider"
        ? "The monthly ceiling beside it also counts other GitHub products."
        : "The monthly ceiling beside it counts Actions alone.",
  ];
  if (vendor.newest_complete_day) {
    notes.push(`Complete through ${vendor.newest_complete_day}.`);
  }
  // The server's percentage is rounded, so "over" is read off the amounts.
  const over = isOver(amount, limit);
  const near =
    limit !== null &&
    !over &&
    meterTone(vendor, summary.alerts, monthKey(summary.to)) !== "normal";
  if (over) notes.push("At or over the ceiling.");
  if (near) {
    notes.push(
      isOver(vendor.ceiling_basis_micros, limit)
        ? "What the ceiling counts is at or over it; Actions alone is not."
        : "Close to the ceiling, or past a warning threshold."
    );
  }
  return {
    ...stated,
    known: true,
    amountMicros: amount,
    tone: over ? "attention" : near ? "warning" : "default",
    title: notes.join(" "),
  };
}

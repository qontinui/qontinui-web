/**
 * What the "Actions spend MTD" tile on /admin/coord/ci says, derived from the
 * spend collector's own read (`GET /overview/spend/summary`).
 *
 * Plan `2026-10-04-ci-dashboard-in-the-dev-ops-console` Phase 5b. The source
 * of record is `/overview/financials` (`success_metric/github-actions-monthly-spend`),
 * so nothing here computes an amount: it is the server's
 * `ceiling_basis_micros` (GitHub's reported net, through the ceiling rule's
 * product filter) and the ceiling is the rule's own, never a constant here.
 * Amounts leave this module as numbers for `BilledFigure` to render.
 *
 * **Unknown is not zero.** A figure the server could not establish, a read
 * that failed, a ceiling that is not known to count Actions alone, and a month
 * GitHub has reported no Actions line for are all UNKNOWN. The last one needs
 * the series: the server sums an empty month to
 * 0, which the amount alone cannot tell from a reported zero.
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
  /** The monthly ceiling; `null` when none is known. */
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

/** Whether the ceiling counts Actions and nothing else. A server that does
 *  not send the filter has not said so. */
function countsOnlyActions(vendor: SpendVendor): boolean {
  const products = vendor.ceiling_product_filter ?? [];
  return products.length > 0 && products.every((p) => p === ACTIONS_PRODUCT);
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

/** Why the figure cannot be stated, or `null` when it can. */
function unknownReason(
  summary: SpendSummary,
  vendor: SpendVendor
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
  if (vendor.ceiling_micros === null || vendor.ceiling_basis_micros === null) {
    return "no monthly ceiling is set for GitHub, and the Actions share is reported only against one";
  }
  if (!countsOnlyActions(vendor)) {
    return "the GitHub ceiling is not known to count Actions alone";
  }
  // The amount is for the server's current month; the lines are for the window
  // this browser asked for. They agree unless its clock is in another month.
  if (monthKey(summary.from) !== monthKey(summary.to)) {
    return "the answer covers more than this month";
  }
  if (vendor.ceiling_basis_micros === 0) {
    const lines = actionsLines(summary, vendor);
    if (lines.length === 0) {
      return "GitHub has reported no Actions usage for this month yet";
    }
    // Lines that do not come to the zero total: the filter missed some.
    if (lines.reduce((net, row) => net + row.net_micros, 0) !== 0) {
      return "GitHub reported Actions charges that the ceiling did not count";
    }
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
  const stated = {
    limitMicros: vendor.ceiling_micros,
    currency: summary.currency,
    fetchedAt: vendor.last_ok_at,
  };
  const reason = unknownReason(summary, vendor);
  if (reason !== null) return unknownBilling(reason, stated);

  const meter = meterTone(vendor, summary.alerts, monthKey(summary.to));
  const notes = [
    "Net GitHub Actions spend this month, as GitHub billing reports it, against the monthly ceiling.",
  ];
  if (vendor.newest_complete_day) {
    notes.push(`Complete through ${vendor.newest_complete_day}.`);
  }
  // The server's percentage is rounded, so "over" is read off the amounts.
  const over =
    vendor.ceiling_basis_micros !== null &&
    vendor.ceiling_micros !== null &&
    vendor.ceiling_basis_micros >= vendor.ceiling_micros;
  const near = !over && meter !== "normal";
  if (over) notes.push("At or over the ceiling.");
  if (near) notes.push("Close to the ceiling, or past a warning threshold.");
  return {
    ...stated,
    known: true,
    amountMicros: vendor.ceiling_basis_micros,
    tone: over ? "attention" : near ? "warning" : "default",
    title: notes.join(" "),
  };
}

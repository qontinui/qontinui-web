/**
 * How a provider's billing source is doing, apart from what it billed: no
 * amount is read or formatted here. Its own module so a console surface can
 * apply the Costs page's rules without loading its money formatting, which no
 * lens page may do (`src/test/costRenderScan.ts`).
 */

import type { SpendAlert, SpendVendor } from "./spend-api";

/** True when an owner's figures cannot be relied on right now. */
export function isOwnerUnknown(owner: { status: string }): boolean {
  return (
    owner.status === "stale" ||
    owner.status === "failed" ||
    owner.status === "never"
  );
}

export type MeterTone = "normal" | "warning" | "over";

/**
 * The meter's colour. It turns warning-coloured once a month-to-date
 * threshold alert has fired for this vendor this month (the thresholds are
 * the tenant's own rule, so the alert is the only honest signal that one was
 * crossed), and "over" at or past the ceiling.
 */
export function meterTone(
  vendor: SpendVendor,
  alerts: readonly SpendAlert[],
  month: string
): MeterTone {
  if (vendor.ceiling_pct !== null && vendor.ceiling_pct >= 100) return "over";
  const crossed = alerts.some(
    (a) =>
      a.rule === "mtd_threshold" &&
      a.vendor_id === vendor.id &&
      a.period_key === month
  );
  return crossed ? "warning" : "normal";
}

/** The first day of `day`'s month as `YYYY-MM`. */
export function monthKey(day: string): string {
  return day.slice(0, 7);
}

/**
 * What a delivery verdict says about the work: the badge on the Delivery tab,
 * and the first sentence beside it.
 *
 * The drift class alone does not say "landed". coord also sends no class for
 * work that has not shipped and does not claim to, and for work replaced or
 * dropped, so a class of `none` is read with its sub-class and with coord's
 * delivery predicate, `all_merged` (coord `delivery_view.rs`). The pending
 * class likewise holds work whose changes landed before the record said so.
 */

import type { DeliveryComponents, DriftVerdict } from "./types";
import type { DeliveryOutcome } from "./words/types";

export function deliveryOutcome(
  verdict: Pick<DriftVerdict, "drift_class" | "drift_subclass" | "components">
): DeliveryOutcome {
  const components = verdict.components as DeliveryComponents | undefined;
  switch (verdict.drift_class) {
    case "none":
    case "ok":
    case "in_sync":
      if (verdict.drift_subclass === "delivery:terminal_status") {
        return "closed";
      }
      if (typeof components?.all_merged !== "boolean") return "unknown";
      return components.all_merged ? "landed" : "not-landed";
    case "pending":
    case "in_flight":
      return verdict.drift_subclass === "delivery:merged_but_unstamped"
        ? "landed-not-recorded"
        : "in-flight";
    case "active_negation":
      return "disagreement";
    case "divergent":
      return "diverged";
    case "unknown":
      return verdict.drift_subclass === "delivery:plan_not_registered"
        ? "not-on-record"
        : "unknown";
    default:
      return "unclassified";
  }
}

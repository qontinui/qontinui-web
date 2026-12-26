import type { Runner } from "@qontinui/shared-types";

/**
 * The one definition of a reachable ("Online") runner.
 *
 * Every surface that says a runner is online reads it from here, so a badge, a
 * count and a filter over the same row cannot disagree. `wsConnected` needs no
 * arm of its own: the backend derives `healthy` from it.
 */
const REACHABLE_STATUSES = [
  "healthy",
  "degraded",
  "starting",
] as const satisfies readonly Runner["derivedStatus"][];

const reachable: ReadonlySet<Runner["derivedStatus"]> = new Set(
  REACHABLE_STATUSES
);

/** `GET /api/v1/devices?status=` value selecting the reachable runners. */
export const ONLINE_STATUS_FILTER = REACHABLE_STATUSES.join(",");

export function isReachable(runner: Pick<Runner, "derivedStatus">): boolean {
  return reachable.has(runner.derivedStatus);
}

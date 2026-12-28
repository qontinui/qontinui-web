import type { Runner } from "@qontinui/shared-types";
import type { DeviceDerivedStatus } from "@/types/runner";

/**
 * The one definition of a reachable ("Online") runner.
 *
 * The `/runners` page and the realtime connections read it from here, so a
 * badge, a count and a filter over the same row cannot disagree. A surface that
 * sends work to a runner needs a live socket and keeps its own, stricter rule. `wsConnected` needs no
 * arm of its own: the backend derives `healthy` from it.
 */
const REACHABLE_STATUSES = [
  "healthy",
  "degraded",
  "starting",
] as const satisfies readonly Runner["derivedStatus"][];

const reachable: ReadonlySet<DeviceDerivedStatus> = new Set(REACHABLE_STATUSES);

/** `GET /api/v1/devices?status=` value selecting the reachable runners. */
export const ONLINE_STATUS_FILTER = REACHABLE_STATUSES.join(",");

/** Narrows too: a reachable runner's status is never `unknown`. */
export function isReachable<T extends { derivedStatus: DeviceDerivedStatus }>(
  runner: T
): runner is T & Pick<Runner, "derivedStatus"> {
  return reachable.has(runner.derivedStatus);
}

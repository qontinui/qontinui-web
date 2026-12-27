/**
 * Pressure-stop rows, pure (plan
 * `2026-11-24-pressure-stops-record-box-stats-in-coord` Phase 4).
 *
 * A pressure stop is one runner resource-guard refusal or deferral, recorded in
 * coord's `coord.resource_pressure_stop_events` and served by
 * `GET /fleet/resource-stops`. This module owns the wire types and the wording
 * rules `FleetResourceStopsSection` renders through.
 *
 * ## The honesty rules
 *
 * - **Null is unknown, never zero.** `session_count_*`, `active_ci_runners` and
 *   `ci_jobs_queued` are null when the runner could not read them at refusal
 *   time. A `0` here would read as an idle box at the moment it refused work.
 * - **`table_present: false` is "not available", never "no stops".** Coord
 *   answers it while its migration has not applied; an empty list then means
 *   nothing was READ.
 * - **A lane or pool this build does not know keeps its raw token.** Coord's
 *   CHECK vocabularies can grow ahead of the web build; a quiet fallback to
 *   the nearest known word would be a different claim.
 */

import { formatBytes } from "./fleetResources";

/** One stored stop, exactly as coord serves it (nullables stay null). */
export interface ResourceStopRow {
  event_id: string;
  device_id: string;
  client_event_id: string;
  observed_at: string;
  recorded_at: string | null;
  stop_kind: string;
  /** The metric class that refused: `memory_free_commit` | `thread_pressure`. */
  lane: string;
  /** The pool that refused: `host` | `wsl` | `threads`. */
  guard_lane: string | null;
  severity: string;
  /** An allowlisted token (`terminal_spawn`, `ci_job`, …), never a command line. */
  what_class: string;
  observed: number | null;
  limit_value: number | null;
  reason: string | null;
  session_count_terminal: number | null;
  session_count_live_claude: number | null;
  active_ci_runners: number | null;
  ci_jobs_queued: number | null;
  calibration: Record<string, unknown> | null;
  fleet_calibration: Record<string, unknown> | null;
  suppressed_count: number;
  dropped_before: number;
  box_stats: Record<string, unknown> | null;
}

/** `GET /fleet/resource-stops`, as coord serves it and the proxy passes it. */
export interface ResourceStopsResponse {
  /** `false`: the coord table does not exist yet, so `stops` is UNKNOWN. */
  table_present: boolean;
  count: number;
  stops: ResourceStopRow[];
  /** `true` when `limit` truncated the page. */
  bounded: boolean;
  limit: number;
  limit_clamped: boolean;
  summary: unknown;
}

/** The headline words for the metric lane — the ones the guard dialog names. */
export function stopLaneLabel(lane: string): string {
  switch (lane) {
    case "memory_free_commit":
      return "Low memory";
    case "thread_pressure":
      return "High thread count";
    default:
      return lane;
  }
}

/** The pool that refused. `null` (an older runner) is unknown, not "host". */
export function guardLaneLabel(guardLane: string | null): string {
  switch (guardLane) {
    case null:
      return "unknown";
    case "host":
      return "host";
    case "wsl":
      return "WSL";
    case "threads":
      return "threads";
    default:
      return guardLane;
  }
}

/** A recorded count: null is `unknown`, never `0`. */
export function formatStopCount(n: number | null | undefined): string {
  return n == null || !Number.isFinite(n) ? "unknown" : String(n);
}

/**
 * The reading against its limit. Memory is bytes (free commit against the
 * floor); threads are counts. Either side null is `unknown` — a half reading
 * would invite the operator to compare against a number that is not there.
 */
export function formatObservedVsLimit(row: ResourceStopRow): string {
  const { observed, limit_value: limit } = row;
  // `== null`: an omitted field (undefined) is as unknown as an explicit null.
  if (observed == null || limit == null) return "unknown";
  if (row.lane === "memory_free_commit") {
    return `${formatBytes(observed)} free / floor ${formatBytes(limit)}`;
  }
  if (row.lane === "thread_pressure") {
    return `${observed} / ${limit} threads`;
  }
  return `${observed} / ${limit}`;
}

/** Session counts in one cell: terminal-hosted and live claude, each possibly unknown. */
export function formatSessions(row: ResourceStopRow): string {
  return `${formatStopCount(row.session_count_terminal)} terminal / ${formatStopCount(
    row.session_count_live_claude
  )} claude`;
}

/** The runner's word for where a thread limit comes from, in plain words. */
const LIMIT_ORIGIN = new Map<string, string>([
  ["local", "set by hand on this machine"],
  ["scaled", "this machine's default, sized from its cores and memory"],
  ["floor", "built-in default"],
  ["fleet", "set for the whole fleet"],
  ["clamp_min", "raised to the lowest limit this machine can still work with"],
  ["clamp_max", "cut to the highest limit allowed"],
  ["ladder", "raised to the warning limit"],
  [
    "census_misread",
    "built-in default, because the thread count and the session count did not match",
  ],
]);

function isObject(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** Where the limit of this row comes from; `reason` says why that is unknown. */
function limitOrigin(row: ResourceStopRow): {
  effective: string;
  reason?: string;
} {
  const { calibration } = row;
  if (calibration == null || Object.keys(calibration).length === 0) {
    return { effective: "none recorded" };
  }
  const unread = (block: Record<string, unknown>) => ({
    effective: "unknown",
    reason:
      typeof block.reason === "string"
        ? block.reason
        : "the machine gave no reason",
  });
  if (calibration.state === "unknown") return unread(calibration);
  // The runner records no origin for a memory limit.
  if (row.lane === "memory_free_commit") {
    return { effective: "not recorded for memory limits" };
  }
  const ceilings =
    row.lane === "thread_pressure" ? calibration.thread_ceilings : null;
  const threads = isObject(ceilings) ? ceilings : {};
  if (threads.state === "unknown") return unread(threads);
  const word = isObject(threads.provenance)
    ? threads.provenance[row.severity]
    : undefined;
  if (typeof word !== "string") {
    return {
      effective: "unknown",
      reason: "the machine did not say where this limit comes from",
    };
  }
  const label = LIMIT_ORIGIN.get(word);
  return label === undefined
    ? {
        effective: "unknown",
        reason: `this page does not know the word "${word}"`,
      }
    : { effective: label };
}

/**
 * Where the limit comes from, and the fleet tuning at refusal time.
 *
 * `calibration` is always recorded by the runner; an empty object is "none
 * recorded", not a calm box. `fleet_calibration` is null until the
 * fleet-calibration collector ships, and the runner writes a typed
 * `{"state":"unknown"}` meanwhile — both render as unknown, never as zero or
 * blank.
 */
export function calibrationSummary(row: ResourceStopRow): {
  effective: string;
  reason?: string;
  fleet: string;
} {
  const fleetState = row.fleet_calibration?.state;
  const fleet =
    row.fleet_calibration == null
      ? "unknown"
      : typeof fleetState === "string"
        ? fleetState
        : "recorded";
  return { ...limitOrigin(row), fleet };
}

/**
 * The coalescing markers on a row: how many identical refusals were folded
 * into it (`suppressed_count`) and how many the runner dropped before it
 * (`dropped_before`). Zero adds nothing to say; an omitted count is
 * `unknown`, never `0`. Returns null when there is nothing to show.
 */
export function suppressionNote(row: ResourceStopRow): string | null {
  const parts: string[] = [];
  const sc = row.suppressed_count as number | null | undefined;
  const db = row.dropped_before as number | null | undefined;
  if (sc == null || !Number.isFinite(sc)) parts.push("suppressed: unknown");
  else if (sc > 0) parts.push(`${sc} suppressed`);
  if (db == null || !Number.isFinite(db)) parts.push("dropped before: unknown");
  else if (db > 0) parts.push(`${db} dropped before`);
  return parts.length > 0 ? parts.join(", ") : null;
}

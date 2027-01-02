/**
 * runnerDatabasePool — is the runner's database POOL full, and for how long?
 *
 * Plan `2026-12-29-devops-a-saturated-runner-database-pool-reads-ok-to-coord`
 * D3 / Phase 4. Coord serves this verdict beside the runner-database one
 * (`runner_database.pool`) and never folds the two: a runner whose pool is
 * full has a closed breaker and a database that is up, so the older verdict
 * reads `ok` (or `unknown`, when the runner's own probe got no connection)
 * while its callers wait and then fail.
 *
 * This module turns the served `pool` into a {@link DatabasePoolView} and its
 * words. Which single state the card shows is decided in
 * `runnerReportStatus.ts` `resolveRunnerDatabase`, where both verdicts meet.
 *
 * A coord predating the field serves no `pool` key. That is "not served" —
 * never `ok`.
 */

import { absoluteTime } from "@/components/console/time";
import type {
  RunnerDatabasePoolUnknownReason,
  RunnerDatabaseServed,
} from "@/lib/api/operations/coordFleet";
import { formatDurationSecs } from "./fleetReadout";

/** Coord's reason for a runner build that does not measure a full pool. */
export const REASON_POOL_NOT_MEASURED =
  "not_measured" satisfies RunnerDatabasePoolUnknownReason;
/** Coord's reason while the breaker refuses callers before they reach the pool. */
export const REASON_POOL_BREAKER_OPEN =
  "breaker_open" satisfies RunnerDatabasePoolUnknownReason;
/** This module's reason when coord served no `pool` at all. */
export const REASON_POOL_NOT_SERVED =
  "coord does not report whether the pool is full";
/** A `pool` whose verdict this build has no label for, or that is not an object. */
export const REASON_POOL_UNRECOGNISED =
  "coord served a pool verdict this build has no label for";
/** An `unknown` pool verdict that came with a `null` reason. */
export const REASON_POOL_NO_REASON = "coord named no reason for the pool";

/**
 * How long an episode lasts before coord warns the dev-ops agent: the default
 * of coord's `COORD_ALERT_RUNNER_DATABASE_SATURATION_SUSTAIN_SECS`. Coord does
 * not serve the value it runs with, and {@link POOL_RESPONSE} states the same
 * ten minutes.
 */
export const POOL_ALERT_SUSTAIN_MS = 600_000;

/** What a full pool does. The plan's sentence. */
export const POOL_EFFECT =
  "Its database calls wait 5 seconds and then fail. The database itself is up. What this does to the sessions on it is not measured.";
/**
 * Whose move it is. It claims only what a full pool does: a drained machine,
 * or one whose role takes no work, is sent none for its own reason.
 */
export const POOL_RESPONSE =
  "A full pool does not stop it being sent new work. Coord warns the dev-ops agent once this lasts 10 minutes. Restarting the runner is not the fix.";
/** Added to {@link POOL_RESPONSE} below the sustain. */
export const POOL_BELOW_SUSTAIN =
  "This episode is not yet long enough to raise an alert.";

/** The episode that ended last; the runner keeps it until it restarts. */
export interface EndedPoolEpisode {
  endedAt: string | null;
  forMs: number | null;
}

export type DatabasePoolView =
  | {
      state: "saturated";
      /** The runner's wall clock: for display only, never compared. */
      since: string | null;
      /** Onset to the last failure, on the runner's monotonic clock. */
      forMs: number | null;
      events: number | null;
    }
  | { state: "ok"; lastEpisode: EndedPoolEpisode | null }
  | {
      state: "unknown";
      reason: string;
      /** Failed calls since the runner started, where its build sends them. */
      failedCalls: number | null;
      lastEpisode: EndedPoolEpisode | null;
    };

const finite = (v: unknown): number | null =>
  typeof v === "number" && Number.isFinite(v) ? v : null;
const text = (v: unknown): string | null => (typeof v === "string" ? v : null);

/** Resolve the served `pool`. Pure; an absent or `null` one is "not served". */
export function resolveDatabasePool(
  served: RunnerDatabaseServed | null | undefined
): DatabasePoolView {
  const pool = served?.pool;
  if (pool === undefined || pool === null) {
    return {
      state: "unknown",
      reason: REASON_POOL_NOT_SERVED,
      failedCalls: null,
      lastEpisode: null,
    };
  }
  const lastEpisode = pool.last_episode
    ? {
        endedAt: text(pool.last_episode.ended_at),
        forMs: finite(pool.last_episode.for_ms),
      }
    : null;
  if (pool.verdict === "saturated") {
    return {
      state: "saturated",
      since: text(pool.since),
      forMs: finite(pool.for_ms),
      events: finite(pool.episode_events),
    };
  }
  if (pool.verdict === "ok") return { state: "ok", lastEpisode };
  return {
    state: "unknown",
    reason:
      pool.verdict === "unknown"
        ? (pool.reason ?? REASON_POOL_NO_REASON)
        : REASON_POOL_UNRECOGNISED,
    failedCalls: finite(pool.wait_timeouts?.events),
    lastEpisode,
  };
}

const count = (n: number) => n.toLocaleString("en-US");

const lasted = (forMs: number | null) =>
  forMs === null ? "an unknown time" : formatDurationSecs(forMs / 1000);

/** "Since T, for D, N failed calls" — D ends at the last failure. */
export function poolTimingText(
  v: Extract<DatabasePoolView, { state: "saturated" }>
): string {
  const since = v.since ? absoluteTime(v.since) : "an unknown time";
  const calls =
    v.events === null
      ? "an unknown number of failed calls"
      : `${count(v.events)} failed ${v.events === 1 ? "call" : "calls"}`;
  return `Since ${since}, for ${lasted(v.forMs)}, ${calls}`;
}

/** The response, saying so while the episode is too short to alert. */
export function poolResponseText(forMs: number | null): string {
  return forMs !== null && forMs < POOL_ALERT_SUSTAIN_MS
    ? `${POOL_RESPONSE} ${POOL_BELOW_SUSTAIN}`
    : POOL_RESPONSE;
}

/** "Ended T, lasted D", after the words that say what ended. */
export function poolEndedText(e: EndedPoolEpisode): string {
  const at = e.endedAt ? absoluteTime(e.endedAt) : "at an unknown time";
  return `The pool was full earlier. Ended ${at}, lasted ${lasted(e.forMs)}`;
}

/**
 * The line for a runner build that does not measure a full pool. The raw
 * count is cumulative, so it cannot say whether calls fail now; a zero or
 * missing count adds nothing.
 */
export function poolNotMeasuredText(failedCalls: number | null): string {
  const base = "this runner build does not measure a full pool";
  return failedCalls !== null && failedCalls > 0
    ? `${base} — ${count(failedCalls)} failed ${failedCalls === 1 ? "call" : "calls"} since it started, cannot tell whether it is still happening`
    : base;
}

/**
 * `/operations/fleet/*` — coord's fleet reads, and the wire shapes they serve.
 *
 * Part of the typed `/operations` client (plan
 * `2026-10-04-web-coord-operator-pages-are-monolith-components-with-hand-typed-urls`
 * D5). Named `coordFleet`, not `fleet`, because `lib/api/fleet.ts` already
 * serves a different router (`/api/v1/fleet`).
 *
 * `GET /fleet/health` is coord's device liveness read
 * (`backend/app/api/v1/endpoints/operations/__init__.py` `get_fleet_health`, proxying coord's
 * `/coord/fleet/health`, `fleet_health.rs`). {@link fetchFleetHealth} is the
 * ONE reader of it in the web app: `useFleetHealth`, `useFleetAlarmBadge`,
 * the conditions runner hint and the spawn modal's device roster all call it,
 * so the URL and the request policy live in exactly one place (D3, Phase 6).
 *
 * The devices this returns are the SPINE of every fleet surface built on it:
 * a device that reports health but publishes no resource sample, and a device
 * that appears in no runner inventory, must both still render — as `unknown`,
 * never as absent and never as healthy (`[policy: silent-empty-is-unknown]`).
 *
 * The same body also carries coord's `conditions` rollup — which open
 * conditions no agent is handling, what is waiting on the operator, and which
 * deliberate settings are in effect — see `FleetHealthConditions`. It is
 * declared here because every field this type omits is silently discarded,
 * which is how an earlier rollup on this same body (the alert severity counts)
 * stayed invisible on `/admin/coord/devops` while coord published it on every
 * poll. Coord still serves those severity counts (`alerts`,
 * `alerts_scrape_up`) for API consumers; this type no longer declares them
 * because nothing in the web app reads them since the Conditions panel
 * replaced the severity badges (plan
 * `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
 * Phase 8).
 */

import type { DeviceCredentialDark } from "@/components/operations/coordCredentialStatus";
import type { ResourceSamplesResponse } from "@/components/operations/fleetResources";
import type { ResourceStopsResponse } from "@/components/operations/fleetResourceStops";
import type {
  AggregatedTaskRuns,
  FleetStatus,
} from "@/components/operations/types";
import type { LaneAge } from "@/components/operations/laneFreshnessStatus";
import type { WorktreeSlotsResponse } from "@/components/operations/useFleetWorktreeSlots";
import type { HttpOptions } from "@/services/http-client";
import { httpClient } from "@/services/service-factory";
import { OPERATIONS_BASE, readJson } from "./base";

export interface FleetHealthDevice {
  device_id: string;
  hostname?: string;
  /**
   * Coord liveness state — `DeviceHealthSnapshot.state` (Rust
   * `DeviceState`, serde-lowercase): healthy | degraded | **stale** |
   * ci_offline | ci_unrefreshed | partitioned | abandoned. `ci_unrefreshed`
   * is a derived CI-registration verdict (the registrar has not refreshed
   * the row recently, and nothing contradicts it) — see `machineHealth.ts`. Absent on a device coord has no verdict for,
   * which renders as `unknown` — never as healthy.
   *
   * `stale` is the fifth and newest, a DERIVED overlay coord never persists
   * (its `devices.state` CHECK admits only the other four). It means the
   * device is heartbeating fine and its resource SAMPLER has gone quiet, so
   * it is neither healthy nor unreachable — see `summarizeFleetLiveness` and
   * `deviceStateBadgeVariant`, which are the two places this string is turned
   * into something an operator reads.
   *
   * Typed as a bare `string` deliberately: a union here would make a coord
   * newer than this build fail to parse instead of rendering `unknown`, and
   * unknown-not-healthy is the rule the whole surface rests on.
   */
  state?: string;
  /**
   * The device's PERSISTED heartbeat state, before the freshness overlay —
   * `DeviceHealthSnapshot.heartbeat_state`, the same serde-lowercase
   * `DeviceState` vocabulary as `state` minus `stale`, which is never
   * persisted.
   *
   * It exists so the overlay **loses nothing**. `state` is the VERDICT and
   * may read `stale`; this is what coord's heartbeat ladder actually holds,
   * so a reader can still see that a `stale` machine is otherwise `healthy`.
   * That difference is operational, not cosmetic: `stale` means coord hears
   * the machine and has stopped hearing its telemetry, so the box is
   * reachable and perfectly usable, while `partitioned` means it stopped
   * answering at all. Rendering `state` alone paints those the same.
   *
   * Absent on a coord predating the axis (plan
   * `2026-08-27-fleet-telemetry-has-no-saturation-dimension-but-memory`
   * Phase 4, coord `b00558b5`). Absent is UNKNOWN — do not fall back to
   * `state`, which would manufacture agreement the wire never claimed.
   */
  heartbeat_state?: string;
  /**
   * Seconds since this device's newest resource sample, on ANY lane — coord's
   * `DeviceHealthSnapshot.newest_sample_age_secs`. `null` = no sample inside
   * the lookback, or the freshness read failed: UNKNOWN, not zero.
   */
  newest_sample_age_secs?: number | null;
  /**
   * Seconds since the newest sample of this device's STALEST expected lane —
   * the age `state` is graded on (plan
   * `2026-11-04-devops-a-silent-wsl-lane-reads-healthy-because-freshness-is-graded-on-the-newest-lane`).
   * Equal to `newest_sample_age_secs` on a one-lane device. Absent on a coord
   * predating the field.
   */
  stalest_sample_age_secs?: number | null;
  /**
   * The threshold coord graded freshness against — on the STALEST expected
   * lane, not the newest one. `null` = no verdict computed this tick.
   */
  sample_stale_after_secs?: number | null;
  /**
   * The expected lanes past `sample_stale_after_secs`, each with its age.
   * `[]` = the read succeeded and nothing is stale; `null` = the freshness
   * read FAILED (coord never sends `[]` then); absent = a coord predating the
   * field. Both of the last two are UNKNOWN, never "no stale lanes" —
   * `resolveLaneFreshness` is the one place that decides.
   */
  stale_lanes?: LaneAge[] | null;
  /**
   * **Can this machine still reach coord?** — coord's join of the runner's own
   * `coord.device_status.details.coord_credential` onto the device row
   * (`fleet_health.rs`, `DeviceCredentialDark`).
   *
   * Declared here by plan
   * `2026-09-12-runner-loads-with-an-expired-coord-credential-and-tells-nobody`
   * Phase 5, and the declaration IS the fix on this side: coord has been
   * serving this field, and raising a **critical**
   * `runner_coord_credentials_missing:{device_id}` alert from the same scan,
   * while every byte of it was discarded here by a type that did not mention
   * it — the identical omission that kept the alert rollup invisible one field
   * up.
   *
   * Three distinct states, and the middle one is the point:
   *
   * * `{dark: true, reason?}` — this runner reported that it holds no usable
   *   coord device JWT. Every session it spawns works without coord.
   * * `{dark: false}` — the scan RAN and this device was not in its result
   *   set. A measurement.
   * * `null` / absent — coord's join did not run (body-level
   *   `credential_dark_scrape_up: false`), the snapshot came from the watcher
   *   path that does no such join, or this coord predates the field.
   *   **UNKNOWN, never healthy** — see `coordCredentialStatus.ts`, which is the one
   *   place that turns this into something an operator reads.
   */
  credential_dark?: DeviceCredentialDark | null;
  /**
   * Coord's raw CI-runner measurement (`idle` | `busy` | `offline`), or
   * `not_listed` when the registration's repo was polled and GitHub no
   * longer listed it (`registration_presence: "measured_absent"`; that row's
   * `state` is then `ci_offline`). `not_listed` is a status, not an absence:
   * `null` keeps meaning "this device is not a CI runner".
   *
   * Coord serves it as a STRING only for a device carrying the `ci_runner`
   * capability and as `null` for every other device (`fleet_health.rs`
   * `DeviceHealthSnapshot::ci_runner_status`), so `typeof === "string"` is the
   * capability test — see {@link isCiRunnerDevice}. Absent means this coord
   * predates the field: UNKNOWN, and treated as "not known to be a CI runner".
   */
  ci_runner_status?: string | null;
  /**
   * Whether this row carries coord's `ci_runner` capability, served outright
   * (`DeviceHealthSnapshot::is_ci_runner`) so a client need not infer it from
   * `ci_runner_status`. Absent on a coord predating the field.
   */
  is_ci_runner?: boolean;
  /**
   * What GitHub's listing says about this CI registration, compared with its
   * repo's own last poll (`fleet_partition.rs` `RegistrationPresence`):
   * `listed_at_last_poll` | `measured_absent` | `unmeasured`. `null` on every
   * non-CI row; absent on a coord predating the field. `unmeasured`, `null`
   * and absent are all UNKNOWN, never "listed". Typed as a bare string so a
   * newer value still parses.
   */
  registration_presence?: string | null;
  /**
   * The push-heartbeat timestamp, verbatim from `coord.devices.last_seen_at`
   * (RFC 3339). `null` for a device that has never heartbeated; absent on a
   * coord predating the field. For a CI registration this is when coord's
   * registrar last refreshed the row, which is what a `ci_unrefreshed` row is
   * aged by.
   */
  last_seen_at?: string | null;
  /**
   * Coord's tri-state liveness evidence (`fleet_health.rs`
   * `DispatchLiveness`): `within_dispatch_window` | `outside_dispatch_window`
   * | `unknown`. `unknown` marks a placeholder row coord has never had a
   * liveness signal from — not a machine coord grades, so coord's project
   * state raises no degradation for it (`machineHealth.ts`). Absent on a
   * coord predating the field.
   */
  dispatch_liveness?: string;
  /**
   * Is this device inside coord's dispatch/liveness window right now —
   * probe-reachable, or heartbeated within `COORD_DEVICE_HEARTBEAT_TTL_SECS`
   * (`fleet_health.rs` `DeviceHealthSnapshot::within_dispatch_window`). Coord
   * LISTS devices outside the window rather than dropping them, so `false` is
   * "listed, but do not expect this machine to answer".
   *
   * Absent on a coord predating the field: UNKNOWN, never "offline" and never
   * "online". Read by the Regression Tests runner hint
   * (`app/(app)/conditions/_hooks/runnerAvailability.ts`).
   */
  within_dispatch_window?: boolean;
  /**
   * **Is this runner wedged right now, and has it been?** — the runner's own
   * in-process wedge detector, reported outward on its device-status bag and
   * served by coord (plan
   * `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
   * Phase 5, perceive gap G2). Newest first, bounded by coord.
   *
   * `[]` is a MEASUREMENT (the runner looked and found none). `null` is not:
   * `runner_reports.wedge_incidents.absent_reason` says why nothing was
   * served, and `runnerReportStatus.ts` is the one place that turns either
   * into operator words. Absent entirely = a coord predating Phase 5, which
   * is UNKNOWN too.
   */
  wedge_incidents?: RunnerWedgeIncident[] | null;
  /**
   * **Which fleet mechanisms work on this machine?** — the capability
   * doctor's per-mechanism verdicts, reported by the runner (Phase 5, G4).
   * Same presence rules as {@link wedge_incidents}.
   */
  capability?: RunnerCapabilityRecord[] | null;
  /**
   * Provenance of the two runner reports above — why a value is `null`, when
   * coord last received each, and whether that is still recent enough to be
   * evidence. `null` when coord's runner-report read failed (body-level
   * `runner_reports_scrape_up: false`) or the snapshot came from a path that
   * does not join it.
   */
  runner_reports?: RunnerReportsMeta | null;
  /**
   * **Is this runner running without its database?** — coord's verdict from
   * the runner's own `details.runner_database` report (plan
   * `2026-11-27-devops-runner-database-degraded-is-invisible-to-coord` D3). A
   * SIBLING of `state`, never a rung of it: `state` stays liveness, so a
   * heartbeating runner whose database arm is dead reads `healthy` there and
   * `degraded` here.
   *
   * Coord serves an object on every `/coord/fleet/health` row — `unknown` /
   * `read_failed` when its device-status read failed, `unknown` /
   * `build_nameable_key_absent` or `no_publisher` for a runner build that
   * sends no report. `null` comes only from a path that does not join it, and
   * absent is a coord predating the field. Both are UNKNOWN, never `ok`;
   * `runnerReportStatus.ts` is the one place that turns any of it into words.
   * Provenance rides `runner_reports.runner_database`.
   *
   * Matches qontinui-coord `fleet_health.rs` `DeviceHealthSnapshot::runner_database`
   * (plan Phase 2).
   */
  runner_database?: RunnerDatabaseServed | null;
}

/**
 * Coord's `fleet_partition::FleetPartitionRatio` (`qontinui-coord`
 * `crates/coord/src/fleet_partition.rs`), served on `GET /coord/fleet/health`.
 *
 * Every field is optional here because a proxy may drop one and a newer coord
 * may rename one; `fleetPartitionRatio.ts` treats a missing or malformed field
 * as UNKNOWN rather than as zero.
 *
 * * `eligible` — the denominator: non-CI rows with a known dispatch liveness
 *   whose state is neither `abandoned` nor `unknown`.
 * * `partitioned` — eligible rows reading `partitioned`.
 * * `pct` — `partitioned / eligible` in percent; `null` when `eligible` is 0
 *   (no `0%` over nothing) or when `known` is false.
 * * `known` — `false` when coord's hard ceiling withheld degradable rows
 *   (`degradable_dropped`), so the ratio is UNKNOWN.
 * * `scope` — `tenant` (this caller's roster, which is what this route
 *   serves) or `unscoped` (the alert's aggregation roster).
 */
export interface FleetPartitionRatio {
  scope?: string;
  partitioned?: number;
  eligible?: number;
  pct?: number | null;
  known?: boolean;
  fires?: boolean;
  threshold_pct?: number;
  min_devices?: number;
  roster_rows?: number;
  table_total?: number;
  roster_truncated?: boolean;
  degradable_dropped?: number;
  excluded_ci_rows?: number;
  excluded_liveness_unknown?: number;
  excluded_abandoned?: number;
  excluded_unknown_state?: number;
}

/**
 * One wedge incident — coord's `runner_reports::WedgeIncident`.
 *
 * `ended_at: null` is an OPEN incident: the runner's detector has not read
 * clear again, and coord never guesses an end.
 */
export interface RunnerWedgeIncident {
  /** The runner's reason token, e.g. `backend_wedged`, `ui_thread_wedged`. */
  kind: string;
  began_at: string;
  ended_at: string | null;
  /** How the runner decided it ended (`cleared`, `process_exited`, …). */
  ended_by?: string | null;
  /** The runner build that observed it, when published. */
  build_id?: string | null;
}

/**
 * One mechanism's verdict — coord's `runner_reports::CapabilityEntry`.
 *
 * `state` is typed `string`, not the four-member union, so a state newer than
 * this build still renders (as unknown) instead of failing to parse.
 */
export interface RunnerCapabilityRecord {
  mechanism: string;
  /** OPERATIVE | DEGRADED | INOPERATIVE-ON-THIS-MACHINE | UNKNOWN. */
  state: string;
  reason?: string | null;
  written_at?: string | null;
  /**
   * Present ONLY when coord overrode the runner's state to `UNKNOWN` (the
   * record or the whole report aged out) — the runner's last verdict, kept so
   * it is never lost, only no longer asserted.
   */
  reported_state?: string;
}

/** Why coord served a runner report as `null` — `runner_reports::ReportAbsence`. */
export type RunnerReportAbsence =
  | "build_nameable_key_absent"
  | "no_publisher"
  | "malformed"
  | "publisher_error";

/** One runner report's provenance — coord's `runner_reports::ReportMeta`. */
export interface RunnerReportMeta {
  /**
   * Set exactly when the served value is `null` — one of
   * {@link RunnerReportAbsence}. Typed `string` so a reason newer than this
   * build is shown verbatim rather than failing to parse.
   */
  absent_reason: string | null;
  /** When coord last received the key; `null` when absent or unstamped. */
  received_at: string | null;
  /** `true` = not re-received within `stale_after_secs`, or age unknown. */
  stale: boolean | null;
  dropped_entries: number;
  omitted_by_runner?: number;
  /** The runner's own `*_error` message, with `publisher_error`. */
  error?: string | null;
}

/** `devices[].runner_reports` — coord's `runner_reports::RunnerReportsMeta`. */
export interface RunnerReportsMeta {
  wedge_incidents: RunnerReportMeta;
  capability: RunnerReportMeta;
  stale_after_secs: number;
  /**
   * Provenance of `devices[].runner_database.reading`: `absent_reason` is set
   * exactly when that reading is `null`, and `error` carries the runner's own
   * `runner_database_error` message. Optional because a coord predating the
   * database report does not serve it (qontinui-coord `runner_reports.rs`
   * `RunnerReportsMeta::runner_database`, plan Phase 2).
   */
  runner_database?: RunnerReportMeta;
}

// ----------------------------------------------------------------------------
// The runner-database verdict — plan
// `2026-11-27-devops-runner-database-degraded-is-invisible-to-coord` D1/D3.
//
// Matched to qontinui-coord `crates/coord/src/runner_reports.rs` (plan
// Phase 2), cited by file and symbol because its line numbers move.
// Every Rust `Option<…>` there is serialized without `skip_serializing_if`,
// so each field below is always PRESENT and may be `null` — never optional.
// Field names are the structs' own snake_case (no serde rename).
// ----------------------------------------------------------------------------

/**
 * `devices[].runner_database.verdict` — `runner_reports.rs` `DbVerdictKind`
 * (serde snake_case). `unknown` is a value of its own, never folded into `ok`.
 * The field is typed `string` so a verdict newer than this build renders as
 * unknown instead of failing to parse; this list is what the derivation's
 * tables are checked against (`runnerReportStatus.ts` `TALLY_RANK`, with
 * `satisfies`, so a verdict added here without a place fails tsc).
 */
export const RUNNER_DATABASE_VERDICTS = ["ok", "degraded", "unknown"] as const;
export type RunnerDatabaseVerdict = (typeof RUNNER_DATABASE_VERDICTS)[number];

/**
 * The `degraded` values of `devices[].runner_database.reason` —
 * `runner_reports.rs` `DbVerdictReason` (serde snake_case).
 */
export const RUNNER_DATABASE_DEGRADED_REASONS = [
  "boot_without_database",
  "breaker_open",
] as const;
/**
 * A `degraded` reason. `runnerReportStatus.ts` keys its cause-line words on
 * it with `satisfies`, so a reason added here without words fails tsc.
 */
export type RunnerDatabaseDegradedReason =
  (typeof RUNNER_DATABASE_DEGRADED_REASONS)[number];

/**
 * The `unknown` values of `devices[].runner_database.reason` — the rest of
 * `DbVerdictReason`. `runnerReportStatus.ts` keys its explanation table on
 * this list with `satisfies`, so a reason added here without words fails tsc.
 *
 * `runner_unobserved` (a closed breaker whose runner did not observe the
 * database reachable, or whose observation is stale) and `since_in_future`
 * (the breaker's onset or the report's own time is more than 60 s ahead of
 * coord's receipt of it) are among the reasons coord's `verdict_of_reading`
 * derives from the reading itself (qontinui-coord, plan Phase 2).
 */
export const RUNNER_DATABASE_UNKNOWN_REASONS = [
  "build_nameable_key_absent",
  "no_publisher",
  "stale_report",
  "unstamped",
  "malformed",
  "publisher_error",
  "breaker_unreported",
  "read_failed",
  "runner_unobserved",
  "since_in_future",
] as const;
export type RunnerDatabaseUnknownReason =
  (typeof RUNNER_DATABASE_UNKNOWN_REASONS)[number];

/**
 * `devices[].runner_database.reason`. `null` exactly when the verdict is
 * `ok`. Typed `string` on the field for the same reason as the verdict.
 */
export type RunnerDatabaseReason =
  | RunnerDatabaseDegradedReason
  | RunnerDatabaseUnknownReason;

/** `runner_reports.rs` `RunnerDatabaseBreaker` — every field tolerated, so every field nullable. */
export interface RunnerDatabaseBreaker {
  /** `closed | open | half_open`, verbatim. */
  state: string | null;
  /** `boot` (the runner booted without its database) or `runtime`. */
  cause: string | null;
  cause_class: string | null;
  /** When the breaker left `closed`; `null` on a closed breaker. RFC 3339. */
  since: string | null;
  failed_trials: number | null;
  trips: number | null;
  /**
   * The last connect error, bounded by coord. It SURVIVES a breaker close, so
   * it is current only beside a `degraded` verdict — never render it beside
   * `ok`.
   */
  last_error: string | null;
  /**
   * How long the breaker has been open, in milliseconds, as the runner
   * measured it; `null` when it did not say. One of coord's two sources for
   * the alert's sustain (the other is the reading's `reported_at`): coord
   * fires only on a known `since` AND one of them. A coord predating the
   * field does not serve it, which every reader here treats as `null`.
   */
  open_for_ms: number | null;
}

/** `runner_reports.rs` `RunnerDatabaseReading` — a `null` the runner sent stays `null`. */
export interface RunnerDatabaseReading {
  /**
   * `external | embedded-owned | embedded-attached | degraded | unknown`,
   * verbatim. FIXED AT BOOT: a recovered degraded-arm runner still reads
   * `degraded` here beside an `ok` verdict.
   */
  arm: string | null;
  reachable: boolean | null;
  schema_ok: boolean | null;
  /** `null` = the runner reported no breaker: the verdict is `unknown`, never `ok`. */
  breaker: RunnerDatabaseBreaker | null;
  embedded_data_root: string | null;
  observed_at: string | null;
  stale: boolean | null;
  build_id: string | null;
  /**
   * When the runner's publisher stamped this report, RFC 3339. Coord's
   * fallback sustain source when the breaker carries no `open_for_ms`.
   */
  reported_at: string | null;
}

/** `devices[].runner_database` — `runner_reports.rs` `RunnerDatabaseServed`. */
export interface RunnerDatabaseServed {
  /** One of {@link RunnerDatabaseVerdict}. */
  verdict: string;
  /** One of {@link RunnerDatabaseReason}; `null` exactly when `verdict` is `ok`. */
  reason: string | null;
  /**
   * The onset coord judged, on a `degraded` verdict; `null` otherwise. It is
   * the runner's `breaker.since` unless that runs more than 60 s ahead of the
   * onset `open_for_ms` dates (`reported_at - open_for_ms`, else
   * `received_at - open_for_ms`), in which case coord serves the dated onset.
   * Read this field, never `reading.breaker.since`.
   */
  since: string | null;
  /**
   * The validated report whenever coord could parse one — a stale report
   * included; `null` when absent, superseded by the error sibling, malformed,
   * or not read.
   */
  reading: RunnerDatabaseReading | null;
  /**
   * Whether the runner's connection pool is full — see
   * {@link RunnerDatabasePool}. Absent on a coord predating it, which is
   * UNKNOWN, never `ok`.
   */
  pool?: RunnerDatabasePool | null;
}

// ----------------------------------------------------------------------------
// The pool verdict — plan
// `2026-12-29-devops-a-saturated-runner-database-pool-reads-ok-to-coord` D3.
// ----------------------------------------------------------------------------

/**
 * `devices[].runner_database.pool.verdict`. The field is typed `string` so a
 * verdict newer than this build renders as unknown.
 */
export const RUNNER_DATABASE_POOL_VERDICTS = [
  "ok",
  "saturated",
  "unknown",
] as const;

/**
 * The `unknown` values of `devices[].runner_database.pool.reason`. All but
 * the last two are the runner-database verdict's own reasons, for the same
 * causes. `not_measured`: the runner's build predates the measurement.
 * `breaker_open`: callers are refused before they reach the pool.
 * `runnerReportStatus.ts` keys its explanation table on this list with
 * `satisfies`, so a reason added here without words fails tsc.
 */
export const RUNNER_DATABASE_POOL_UNKNOWN_REASONS = [
  "build_nameable_key_absent",
  "no_publisher",
  "stale_report",
  "unstamped",
  "malformed",
  "publisher_error",
  "breaker_unreported",
  "read_failed",
  "not_measured",
  "breaker_open",
] as const;
export type RunnerDatabasePoolUnknownReason =
  (typeof RUNNER_DATABASE_POOL_UNKNOWN_REASONS)[number];

/** The saturation episode that ended last, kept until the runner restarts. */
export interface RunnerDatabasePoolEpisode {
  since: string | null;
  for_ms: number | null;
  events: number | null;
  /** The wall clock of its last wait timeout. */
  ended_at: string | null;
}

/** `devices[].runner_database.pool`. */
export interface RunnerDatabasePool {
  /** One of {@link RUNNER_DATABASE_POOL_VERDICTS}. */
  verdict: string;
  /** Set on `unknown`: one of {@link RunnerDatabasePoolUnknownReason}. */
  reason: string | null;
  /**
   * The live episode's onset on the RUNNER's wall clock. Display only: the
   * duration is `for_ms`, never a difference against this.
   */
  since: string | null;
  /** Onset to the last wait timeout, measured by the runner. */
  for_ms: number | null;
  /** Wait timeouts in the live episode. */
  episode_events: number | null;
  last_episode: RunnerDatabasePoolEpisode | null;
  /** The raw cumulative counter, served for every build that sends it. */
  wait_timeouts: { events: number | null; last_at: string | null } | null;
}

/**
 * `by_runner_database` on the fleet-health body — `runner_reports.rs`
 * `by_runner_database`, served by `fleet_health.rs` over its judged
 * population (`DeviceHealthSnapshot::in_judged_population`). A SPARSE tally of
 * `devices[].runner_database.verdict`: a key only where a device is, so an
 * absent key beside a served tally is a measured 0. Keyed by `string` so a
 * verdict newer than this build is still counted, not dropped.
 */
export type RunnerDatabaseTally = Readonly<Record<string, number>>;

/**
 * `build_resolvability` on the fleet-health body: the share of the roster's
 * devices whose running build coord can NAME (Phase 5, the fleet-services
 * "build resolvability" metric). `value` is `null` over an empty roster —
 * 0/0 is not a share — and the whole block is `null` when coord's
 * runner-report read failed.
 */
export interface FleetBuildResolvability {
  value: number | null;
  coverage_n: number;
  population_n: number;
  basis: string;
}

/**
 * The agent domain that owns an unclaimed condition — coord's closed
 * `AgentDomain` enum (plan
 * `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work` D1).
 * Listed for readers; the map below is keyed by `string` deliberately, so a
 * domain newer than this build still renders instead of being dropped.
 */
export type FleetConditionsDomain =
  | "merge_train"
  | "dev_ops"
  | "cleanup"
  | "return_to_main"
  | "pr_fix"
  | "red_main_fix"
  | "gate_owner"
  | "plan_owner";

/** One deliberate operator setting coord is reflecting back (D1 `Responder::Setting`). */
export interface FleetHealthSettingInEffect {
  /** The `coord.alerts.id` of the row reflecting the setting — its identity. */
  alert_id?: number | null;
  /** Coord's alert kind, e.g. `kill_switch_fired`, `fleet_device_drained`. */
  kind: string;
  /** When the setting took effect (ISO). */
  since?: string | null;
  /** Coord's own one-line description of the row. */
  summary?: string | null;
}

/**
 * **Is anything degraded that no agent is handling?** — coord's `conditions`
 * block on `/coord/fleet/health` (plan
 * `2026-09-18-notifications-are-agent-actions-and-alerts-are-agent-work`
 * Phase 7), computed in the same visibility scope as `/coord/alerts`.
 *
 * Every count is `number | null`: `null` is coord saying it could not measure
 * that number, and **renders UNKNOWN, never `0`**. `scrape_up: false` means
 * the whole query failed and every count is `null`.
 *
 * The block itself is OPTIONAL: a coord predating Phase 7 serves none, and
 * that is "coord does not report conditions yet", never "nothing unhandled".
 * `fleetConditions.ts` is the one place this turns into operator-facing words.
 */
export interface FleetHealthConditions {
  open?: number | null;
  claimed?: number | null;
  unclaimed?: number | null;
  unclaimed_oldest_age_secs?: number | null;
  /** Keyed by {@link FleetConditionsDomain} — typed `string` so a new domain is not dropped. */
  unclaimed_by_domain?: Record<string, number | null> | null;
  /** OPEN operator-audience questions in the caller's tenant (exact count). */
  awaiting_operator?: number | null;
  /** Their ids, oldest first, CAPPED by coord — `awaiting_operator` is exact. */
  awaiting_operator_question_ids?: string[] | null;
  /**
   * Open `Responder::Operator` alerts in scope. NOT comparable with
   * `awaiting_operator` by subtraction: an answered alert that has not yet
   * cleared is never re-asked, so it is an open alert with no open question
   * for an ordinary reason. Read the two exact counts below instead; this is
   * the fallback for a coord that does not serve them.
   */
  awaiting_operator_alerts?: number | null;
  /** Open operator alerts with NO question at all (exact). Absent on an older coord. */
  awaiting_operator_unasked?: number | null;
  /**
   * Open operator alerts whose question was ANSWERED, and which coord has not
   * yet re-observed clear (exact). Absent on an older coord.
   */
  awaiting_operator_answered_uncleared?: number | null;
  /** Oldest first, CAPPED by coord — see `settings_in_effect_count`. */
  settings_in_effect?: FleetHealthSettingInEffect[] | null;
  /** The exact number of settings in effect, beside the capped list. */
  settings_in_effect_count?: number | null;
  scrape_up?: boolean;
  /** With `scrape_up: false`: which read failed (e.g. `agent_work`). */
  unavailable_reason?: string | null;
}

export interface FleetHealthPayload {
  devices?: FleetHealthDevice[];
  /**
   * Devices coord withheld from `devices` (`fleet_health.rs`, Phase 3.3):
   * those naming this tenant with no binding (`unbound`) or bound to another
   * tenant. `null` = NOT MEASURED (see `excluded_error`), never "none".
   * An empty `devices` beside a non-zero count is a binding fault, not an
   * empty fleet. Absent on a coord predating it.
   */
  excluded?: {
    unbound?: number;
    bound_to_other_tenant?: number;
    /**
     * Rows coord's device reaper retired (`reaped_at` set) and the roster
     * therefore omits. NOT a binding fault and not incompleteness: see
     * `readRosterExclusions`. Absent on a coord predating it.
     */
    retired?: number;
  } | null;
  /** Why coord could not count `excluded`; null when it could. */
  excluded_error?: string | null;
  /**
   * Whether coord's row cap withheld any row from `devices` (`fleet_health.rs`
   * roster completeness; `device_state.rs` `ROSTER_CAP`). Absent on an older
   * coord, and absent is NOT "not truncated": that coord's roster query was
   * capped at 1000 rows with nothing saying so (`machineHealth.ts`
   * `readRosterCut`).
   */
  truncated?: boolean;
  /** Rows the roster matched before any cap; `count < total` exactly when `truncated`. */
  total?: number;
  /**
   * Rows that could carry a degradation that the hard cap withheld. `0` means
   * no degradation was lost, even when `truncated`; above 0 the rollups are
   * partial.
   */
  degradable_dropped?: number;
  /** The caps applied: `soft` cuts only the non-degradable tail, `hard` everything. */
  row_cap?: { soft?: number; hard?: number };
  /**
   * Coord's fleet-partition ratio over the rows that heartbeat — the same
   * figure its `fleet_partitioned` alert reads, over this caller's roster.
   * Absent on a coord predating it: UNKNOWN, never `0`. See
   * {@link FleetPartitionRatio} and `fleetPartitionRatio.ts`.
   */
  fleet_partition_ratio?: FleetPartitionRatio | null;
  /**
   * The Conditions rollup. Absent on a coord predating it — see
   * {@link FleetHealthConditions}.
   */
  conditions?: FleetHealthConditions;
  /**
   * Coord's verdict on whether the per-device `credential_dark` join actually
   * RAN this tick (`fleet_health.rs`: `credential_dark_scrape_up`).
   *
   * `false` means every `credential_dark: null` beside it is coord's read
   * failing, not a property of any machine — render UNKNOWN, never healthy
   * (`[policy: silent-empty-is-unknown]`). `undefined` is a coord that serves
   * no such flag and is **not** `false` — a surface that read it as failure
   * would report an outage nobody claimed.
   */
  credential_dark_scrape_up?: boolean;
  /**
   * Did coord's per-device runner-report read (`wedge_incidents`,
   * `capability`, `runner_reports`, and `build_resolvability`) RUN this tick?
   * `false` = every one of those is `null` because the read failed, not
   * because any runner said so. `undefined` = a coord predating Phase 5.
   */
  runner_reports_scrape_up?: boolean;
  /** See {@link FleetBuildResolvability}. Absent on a coord predating it. */
  build_resolvability?: FleetBuildResolvability | null;
  /**
   * The roster's runner-database verdicts, tallied — see
   * {@link RunnerDatabaseTally}. `null` = coord's device-status read failed
   * (every row then reads `unknown` / `read_failed`), never "no machine is
   * degraded"; absent = a coord predating the field. Rendered by
   * `runnerDatabaseTallyBadge`, with `unknown` as its own count.
   */
  by_runner_database?: RunnerDatabaseTally | null;
  /**
   * The same roster tallied by `devices[].runner_database.pool.verdict`, and
   * sparse in the same way. `null` = the device-status read failed; absent =
   * a coord predating the pool verdict. A machine counted `saturated` here is
   * counted `ok` or `unknown` in {@link by_runner_database}.
   */
  by_runner_database_pool?: RunnerDatabaseTally | null;
  /**
   * When coord's read was true (`fleet_health.rs` `"as_of": now`), RFC 3339.
   * The console dates this read by it (`servedAsOfMs`); absent on an older
   * coord, which is then dated by the answer's arrival.
   */
  as_of?: string;
}

/**
 * `GET /fleet/health` (`operations/__init__.py` `get_fleet_health`) — parsed.
 *
 * Same-origin over {@link OPERATIONS_BASE} through `httpClient.fetch`, with
 * the init `httpClient.get` used to send (`{...options, method: "GET"}`, the
 * read declared `idempotent`). A non-2xx rejects through `readJson` with
 * `GET /api/v1/operations/fleet/health failed: <status> - <body>` — the shape
 * every caller already reads: `describeCoordPollError` and `httpStatusOf`
 * parse exactly that message. `options` carries the caller's retry budget —
 * the dashboard polls pass `COORD_DASHBOARD_POLL_OPTIONS` (one request; the
 * next tick is the retry).
 */
export async function fetchFleetHealth(
  options: HttpOptions = {}
): Promise<FleetHealthPayload> {
  const url = `${OPERATIONS_BASE}/fleet/health`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<FleetHealthPayload>(res, `GET ${url}`);
}

// ---------------------------------------------------------------------------
// The rest of `/operations/fleet/*`, and the device/computer reads beside it
// ---------------------------------------------------------------------------
//
// Every function below calls `httpClient.fetch` on the RELATIVE
// `OPERATIONS_BASE` with its URL inline, and parses through `readJson`, so a
// non-2xx rejects as `<METHOD> <url> failed: <status> - <body>` — the shape
// `httpStatusOf` / `httpBodyOf` / `describeCoordPollError` read. A caller that
// branches on a status (a 404 that means "coord predates this route") reads it
// back with `httpStatusOf`; nothing here interprets a status itself.
//
// Reads whose caller validates the body field by field before trusting it
// (`parseFleetDrain`, `parseFleetWorktreeCap`, `parseDispatchRoles`,
// `parseCiRunnersPayload`, `volumesFetchFromPayload`, `parseDeviceVolumes`,
// `resolveReadiness`, `isSchemaPendingBody`) return `unknown`: the handler
// passes coord's body through verbatim (`_proxy_coord_passthrough`), and a
// declared shape here would claim a check nobody made.

/**
 * `GET /fleet` (`get_fleet_status`) — the web-local runner registry, typed by
 * `FleetStatus` (`components/operations/types.ts`). Not a coord proxy, so it
 * keeps `httpClient`'s default retry budget.
 */
export async function fetchFleetStatus(): Promise<FleetStatus> {
  const url = `${OPERATIONS_BASE}/fleet`;
  const res = await httpClient.fetch(url, { method: "GET", idempotent: true });
  return readJson<FleetStatus>(res, `GET ${url}`);
}

/**
 * `GET /fleet/tasks` (`get_all_tasks`, `response_model=AggregatedTaskRuns`) —
 * the in-process beacon's task runs across every runner. Default retries.
 */
export async function fetchFleetTasks(): Promise<AggregatedTaskRuns> {
  const url = `${OPERATIONS_BASE}/fleet/tasks`;
  const res = await httpClient.fetch(url, { method: "GET", idempotent: true });
  return readJson<AggregatedTaskRuns>(res, `GET ${url}`);
}

/**
 * The body of `GET /fleet/runners/{runner_id}/output` (`get_runner_task_output`)
 * — the runner's own, which carries the text as `output` or `text` depending on
 * the runner build.
 */
export interface RunnerTaskOutput {
  output?: string;
  text?: string;
  [key: string]: unknown;
}

/**
 * `GET /fleet/runners/{runner_id}/output?task_run_id=&tail_chars=8000`
 * (`get_runner_task_output`) — the tail of one task run's AI output, proxied
 * from the runner.
 */
export async function fetchRunnerTaskOutput(
  runnerId: string,
  taskRunId: string,
  options: HttpOptions = {}
): Promise<RunnerTaskOutput> {
  const url = `${OPERATIONS_BASE}/fleet/runners/${encodeURIComponent(runnerId)}/output?task_run_id=${encodeURIComponent(taskRunId)}&tail_chars=8000`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<RunnerTaskOutput>(res, `GET ${url}`);
}

/** `PATCH /fleet/machines/{hostname}` response — `rename_machine`. */
export interface MachineRenameResponse {
  hostname: string;
  name: string | null;
}

/**
 * `PATCH /fleet/machines/{hostname}` (`rename_machine`) — set a machine's
 * display name; `""` clears it back to the hostname.
 *
 * `idempotent: true`: `rename_machine` UPSERTs the (user, hostname) row
 * (DELETEs it for an empty name) — pure assignment, so a repeat is a no-op.
 * No caller needs the body (they re-read the fleet), so an unparseable 2xx
 * resolves `null` rather than turning a landed rename into a failure.
 */
export async function renameMachine(
  hostname: string,
  name: string
): Promise<MachineRenameResponse | null> {
  const url = `${OPERATIONS_BASE}/fleet/machines/${encodeURIComponent(hostname)}`;
  const res = await httpClient.fetch(url, {
    method: "PATCH",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ name }),
    idempotent: true,
  });
  return readJson<MachineRenameResponse>(res, `PATCH ${url}`, {
    unparseable: "null",
  });
}

/** `GET /fleet/drain` (`get_fleet_drain`) — coord's drain map, validated by `parseFleetDrain`. */
export async function fetchFleetDrain(
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/fleet/drain`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/** `POST /fleet/drain` body — coord's `DrainRequest` (`deny_unknown_fields`). */
export interface FleetDrainRequest {
  device_id: string;
  until: string;
  reason: string;
}

/** `POST /fleet/undrain` body — coord's undrain request. */
export interface FleetUndrainRequest {
  device_id: string;
  reason: string;
  /** Release only these drain lanes (`agent`, `ci`); absent releases the whole drain. */
  lanes?: string[];
}

/**
 * A fleet write's acknowledgement (`post_fleet_drain`, `post_fleet_undrain`,
 * `post_fleet_worktree_cap*`, `put_fleet_dispatch_role`). Coord reports
 * `changed: false` for a write that altered nothing; the other fields are the
 * route's own. The writers resolve `null` for a 2xx whose body did not parse —
 * the write still landed.
 */
export interface FleetWriteAck {
  changed?: unknown;
  live_sessions_on_machine?: unknown;
  [key: string]: unknown;
}

/**
 * `POST /fleet/drain` (`post_fleet_drain`). `idempotent: false`: a 5xx is not
 * re-issued, because a drain coord recorded before the proxy gave up would be
 * written (and audited) twice.
 */
export async function postFleetDrain(
  body: FleetDrainRequest
): Promise<FleetWriteAck | null> {
  const url = `${OPERATIONS_BASE}/fleet/drain`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<FleetWriteAck>(res, `POST ${url}`, { unparseable: "null" });
}

/** `POST /fleet/undrain` (`post_fleet_undrain`). Never re-issued on a 5xx. */
export async function postFleetUndrain(
  body: FleetUndrainRequest
): Promise<FleetWriteAck | null> {
  const url = `${OPERATIONS_BASE}/fleet/undrain`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<FleetWriteAck>(res, `POST ${url}`, { unparseable: "null" });
}

/** `GET /fleet/worktree-cap` (`get_fleet_worktree_cap`), validated by `parseFleetWorktreeCap`. */
export async function fetchFleetWorktreeCap(
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/fleet/worktree-cap`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/** `POST /fleet/worktree-cap` body — coord's request struct (`deny_unknown_fields`). */
export interface WorktreeCapRequest {
  device_id: string;
  max_worktrees: number;
  reason: string;
}

/** `POST /fleet/worktree-cap/clear` body. */
export interface WorktreeCapClearRequest {
  device_id: string;
  reason: string;
}

/** `POST /fleet/worktree-cap` (`post_fleet_worktree_cap`). Never re-issued on a 5xx. */
export async function postFleetWorktreeCap(
  body: WorktreeCapRequest
): Promise<FleetWriteAck | null> {
  const url = `${OPERATIONS_BASE}/fleet/worktree-cap`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<FleetWriteAck>(res, `POST ${url}`, { unparseable: "null" });
}

/** `POST /fleet/worktree-cap/clear` (`post_fleet_worktree_cap_clear`). Never re-issued on a 5xx. */
export async function postFleetWorktreeCapClear(
  body: WorktreeCapClearRequest
): Promise<FleetWriteAck | null> {
  const url = `${OPERATIONS_BASE}/fleet/worktree-cap/clear`;
  const res = await httpClient.fetch(url, {
    method: "POST",
    body: JSON.stringify(body),
    idempotent: false,
  });
  return readJson<FleetWriteAck>(res, `POST ${url}`, { unparseable: "null" });
}

/** `GET /fleet/dispatch-roles` (`get_fleet_dispatch_roles`), validated by `parseDispatchRoles`. */
export async function fetchFleetDispatchRoles(
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/fleet/dispatch-roles`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * `PUT /fleet/dispatch-role` body. Exactly one of `device_id` /
 * `ci_host_name` names the machine; no author field — coord stamps it.
 */
export interface DispatchRoleRequest {
  dispatch_role: string;
  reason: string;
  force: boolean;
  device_id?: string;
  ci_host_name?: string | null;
}

/**
 * `PUT /fleet/dispatch-role` (`put_fleet_dispatch_role`).
 *
 * `idempotent: false` and `maxRetries: 0`: coord answers a repeated PUT with
 * `changed: false`, so a retry after a lost-but-committed first attempt would
 * report "nothing changed" for a change this operator just made. A 5xx must
 * reach the caller, which re-reads instead.
 */
export async function putFleetDispatchRole(
  body: DispatchRoleRequest
): Promise<FleetWriteAck | null> {
  const url = `${OPERATIONS_BASE}/fleet/dispatch-role`;
  const res = await httpClient.fetch(url, {
    method: "PUT",
    body: JSON.stringify(body),
    idempotent: false,
    maxRetries: 0,
  });
  return readJson<FleetWriteAck>(res, `PUT ${url}`, { unparseable: "null" });
}

/**
 * `GET /fleet/resource-samples?window_secs=` (`get_fleet_resource_samples`) —
 * every device's latest sample plus `window_secs` of history.
 */
export async function fetchFleetResourceSamples(
  windowSecs: number,
  options: HttpOptions = {}
): Promise<ResourceSamplesResponse> {
  const url = `${OPERATIONS_BASE}/fleet/resource-samples?window_secs=${encodeURIComponent(String(windowSecs))}`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<ResourceSamplesResponse>(res, `GET ${url}`);
}

/**
 * `GET /fleet/resource-stops?limit=` (`get_fleet_resource_stops`) — the runner's
 * recorded resource-guard refusals and deferrals, newest first.
 */
export async function fetchFleetResourceStops(
  limit: number,
  options: HttpOptions = {}
): Promise<ResourceStopsResponse> {
  const url = `${OPERATIONS_BASE}/fleet/resource-stops?limit=${encodeURIComponent(String(limit))}`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<ResourceStopsResponse>(res, `GET ${url}`);
}

/**
 * `GET /fleet/resource-samples?device_id=&history=false` — the same handler
 * narrowed to one device's latest sample (the runner readiness verdict),
 * interpreted by `resolveReadiness`.
 */
export async function fetchDeviceResourceSample(
  deviceId: string,
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/fleet/resource-samples?device_id=${encodeURIComponent(deviceId)}&history=false`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * `GET /fleet/worktree-slots` (`get_fleet_worktree_slots`) — coord's
 * `BudgetOccupancy` per device, typed by `WorktreeSlotsResponse`.
 */
export async function fetchFleetWorktreeSlots(
  options: HttpOptions = {}
): Promise<WorktreeSlotsResponse> {
  const url = `${OPERATIONS_BASE}/fleet/worktree-slots`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<WorktreeSlotsResponse>(res, `GET ${url}`);
}

/**
 * `GET /fleet/ci-runners` (`get_fleet_ci_runners`) — coord's mirror of the
 * self-hosted GitHub runners, validated by `parseCiRunnersPayload`.
 */
export async function fetchFleetCiRunners(
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/fleet/ci-runners`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * `GET /fleet/volumes` (`get_fleet_volumes`) — the latest volume snapshot for
 * every device in the tenant, validated by `volumesFetchFromPayload`. A device
 * with no telemetry is ABSENT from the payload — UNKNOWN, never zero.
 */
export async function fetchFleetVolumes(
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/fleet/volumes`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * `GET /devices/{device_id}/volumes` (`get_device_volumes`) — one device's
 * latest volume snapshot, validated by `parseDeviceVolumes`. Default retries:
 * an explicit read of the settings page, not a poll.
 */
export async function fetchDeviceVolumes(deviceId: string): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/devices/${encodeURIComponent(deviceId)}/volumes`;
  const res = await httpClient.fetch(url, { method: "GET", idempotent: true });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * `GET /computers` (`get_computers`) — coord's computer list, passed through
 * verbatim. The wire shapes (`ComputersListWire`, `ComputerDetailWire`) and
 * the schema-pending check live with their one reader,
 * `admin/coord/computers/_lib/computerStatus.ts`, so this returns `unknown`.
 */
export async function fetchComputers(
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/computers`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/** `GET /computers/{computer_id}` (`get_computer`) — one computer, verbatim. */
export async function fetchComputer(
  computerId: string,
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/computers/${encodeURIComponent(computerId)}`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * `GET /fleet/capacity` (`get_fleet_capacity`) — coord's per-device capacity
 * read (plan `2026-11-05-one-free-resource-model-places-sessions-builds-and-ci`
 * Phase 11), passed through verbatim from coord's operator door
 * `/coord/fleet/capacity/operator`. Validated field by field by
 * `parseFleetCapacity` (`components/operations/fleetCapacity.ts`), so this
 * returns `unknown`.
 */
export async function fetchFleetCapacity(
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/fleet/capacity`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * The capacity-model dial (plan D9) as coord resolves it — `CapacityModelDial`
 * in the operations proxy. `mode_source: "default"` means the row stores NULL,
 * which D9 reads as `enforce`.
 */
export interface CapacityModelDial {
  mode: "off" | "enforce";
  mode_source: "default" | "stored";
  off_consumers: string[];
  ignored_off_consumers: string[];
  permitted_consumers: string[];
  /** Every consumer this coord build knows: the off list's vocabulary. */
  consumers: string[];
}

/** `CapacityModelView`: `dial === null` is UNKNOWN, never `enforce`. */
export interface CapacityModelView {
  dial: CapacityModelDial | null;
  unknown_reason: string | null;
  can_edit: boolean;
}

/** `PUT /fleet/capacity-model` body (`CapacityModelPut`, closed). */
export interface CapacityModelWrite {
  mode: "off" | "enforce";
  off_consumers: string[];
  change_note?: string | null;
}

/**
 * `CapacityModelWriteResult`: `effective === null` with `readback_error` set
 * is UNKNOWN — the write may have landed, and only a read says what resolves.
 */
export interface CapacityModelWriteResult {
  ok: boolean;
  version: number | null;
  versioned: boolean | null;
  effective: CapacityModelView | null;
  readback_error: string | null;
}

/**
 * `GET /fleet/capacity-model` (`get_fleet_capacity_model`). Returns `unknown`:
 * `parseCapacityModelView` (`components/operations/fleetCapacity.ts`) checks
 * the body before anything renders it as a dial.
 */
export async function fetchCapacityModel(
  options: HttpOptions = {}
): Promise<unknown> {
  const url = `${OPERATIONS_BASE}/fleet/capacity-model`;
  const res = await httpClient.fetch(url, {
    ...options,
    method: "GET",
    idempotent: true,
  });
  return readJson<unknown>(res, `GET ${url}`);
}

/**
 * `PUT /fleet/capacity-model` (`put_fleet_capacity_model`). `idempotent:
 * false`: a 5xx is not re-issued, because coord may have versioned the write.
 */
export async function putCapacityModel(
  write: CapacityModelWrite
): Promise<CapacityModelWriteResult> {
  const url = `${OPERATIONS_BASE}/fleet/capacity-model`;
  const res = await httpClient.fetch(url, {
    method: "PUT",
    body: JSON.stringify(write),
    idempotent: false,
  });
  return readJson<CapacityModelWriteResult>(res, `PUT ${url}`);
}

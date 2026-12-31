// ============================================================================
// Operations Page Types
//
// Mirrors the backend `/api/v1/operations/fleet` and
// `/api/v1/operations/fleet/tasks` endpoints. The runner shape is the
// canonical {@link Runner} from `@qontinui/shared-types`; per-machine
// aggregation (`MachineGroup`) is presentation logic that lives here.
// ============================================================================

import type { Runner } from "@qontinui/shared-types";
import type { DeviceCredentialDark } from "./coordCredentialStatus";
import type { LaneAge } from "./laneFreshnessStatus";
import type {
  RunnerCapabilityRecord,
  RunnerDatabaseServed,
  RunnerReportsMeta,
  RunnerWedgeIncident,
} from "@/lib/api/operations/coordFleet";

export interface ClaudeSessionInfo {
  pid: number;
  working_directory: string | null;
  started_at: string | null;
}

/**
 * One row of `coord.device_status`, mirroring the wire shape coord
 * exposes on `GET /coord/status` (plan
 * `2026-05-21-coordination-improvements.md` Phase 1.1) and pushes
 * on `WS /ws/device-status` as `{kind: "device_status.changed", row}`.
 *
 * Phase 1.3 — the operations dashboard renders a per-machine
 * "currently doing" sub-line in `MachineCard` driven by these rows.
 * The frontend joins by hostname; `device_id` is also surfaced for
 * tooltips and fallback identification when hostname is null.
 *
 * This is the single device-status row shape — `DeviceStatusTile` and
 * `useDeviceStatusStream` both consume it (the legacy direct-coord
 * `coordTypes.ts` shape was retired when the tile moved onto the
 * authenticated stream).
 */
export interface DeviceStatus {
  device_id: string;
  hostname: string | null;
  current_task: string | null;
  current_repo: string | null;
  current_branch: string | null;
  free_text: string | null;
  /** Open JSON bag. Conventionally carries `phase: "N/M"` from
   *  `/implement-plan` (Phase 1.4) and may carry arbitrary
   *  caller-defined extras. */
  details: Record<string, unknown>;
  /** Optional tenant scope. NULL when posted by a pre-Phase-1.1
   *  writer; the dashboard renders only the caller-tenant rows so
   *  this is informational. */
  tenant_id: string | null;
  /** RFC 3339. Drives the "<age>s ago" sub-line. */
  updated_at: string;
  /**
   * Phase 5 (plan `2026-06-24-coord-session-progress-and-stall-detection`) —
   * count of stalled / dispatched-but-never-started sessions on this device,
   * joined fail-open from `coord.sessions` on coord's `GET /coord/status`.
   * Absent on a coord deploy that predates Phase 5 (defaults to no badge).
   */
  stalled_session_count?: number;
  /**
   * Phase 5 — the single most-stalled session on this device (largest
   * `stall_age_secs`), driving the tile's stalled badge + age and the
   * distinct "dispatched, never started" indicator
   * (`kind === "expected_unstarted"`). Absent / null when the device has no
   * stalled session or coord predates Phase 5.
   */
  most_stalled_session?: StalledSession | null;
}

/**
 * Phase 5 — a stalled (or dispatched-but-never-started) session, mirroring
 * coord's `StalledSessionSummary` (`sessions.rs`). Surfaced on the device tile.
 *
 * `kind` distinguishes the two stall shapes:
 * - `"stalled"` — an `active` session that heartbeats but stopped advancing
 *   `last_progress_at`.
 * - `"expected_unstarted"` — a dispatched continuation whose durable child
 *   session was never started; `continuation_gate_id` is the originating gate.
 *
 * Optional/loose tail on `kind` so a future coord variant the web hasn't been
 * taught about still renders (as a generic stalled badge) rather than crashing.
 */
export interface StalledSession {
  session_id: string;
  device_id: string;
  kind: "stalled" | "expected_unstarted" | string;
  /** `coord.sessions.state` (`active` | `expected` | ...). */
  state: string;
  session_status?: string | null;
  /** Age of the stall in seconds (since last progress, or since dispatch for
   *  an expected-unstarted continuation). Drives the "stalled <age>" label. */
  stall_age_secs: number;
  last_progress_at?: string | null;
  expected_at?: string | null;
  /** For `expected_unstarted`: the originating gate id. */
  continuation_gate_id?: string | null;
  correlation_topic?: string | null;
  /** The stalled session's linked work-unit slug. Coord's
   *  `StalledSessionSummary` emitted this under the legacy `plan_slug` key
   *  until the wire-key retirement (plan
   *  `2026-07-30-coord-web-plan-slug-wire-key-retirement`, Phase 1); it
   *  dual-emits both keys today and drops `plan_slug` in Phase 4. */
  work_unit_slug?: string | null;
}

/** Wire shape returned by `GET /api/v1/operations/device-status`. */
export interface DeviceStatusResponse {
  devices: DeviceStatus[];
  count: number;
}

/**
 * One row from `GET /coord/claims/list?kind=symbol` — a live symbol
 * claim held by a machine's tree-sitter `symbol_watcher` daemon
 * (qontinui-supervisor Phase 4.1). Plan
 * `2026-05-21-coordination-improvements.md` Phase 4.4 surfaces these as
 * a "currently editing" sub-line on each `MachineCard`.
 *
 * Wire shape mirrors coord's `ClaimHolder`:
 *
 * - `machine_id` — UUID of the holding machine. Joins to the
 *   `coord.devices` table; matches `DeviceStatus.device_id` for the
 *   same machine.
 * - `resource_key` — `<repo>:<file>:<symbol-name>` format set by the
 *   symbol_watcher daemon.
 * - `ttl_seconds` — remaining TTL on the Redis key. Coord defaults
 *   `Symbol` claims to 300s; the dashboard sorts top-N by this value
 *   so the freshest edit floats to the front.
 *
 * Coord does NOT echo `acquired_at`; the dashboard derives "how long
 * ago did this edit start?" via `(default_ttl - ttl_seconds)` if it
 * ever needs to render age.
 */
export interface SymbolClaim {
  kind: "symbol";
  resource_key: string;
  machine_id: string;
  ttl_seconds: number;
  /** Owning tenant of the holder's device, live-resolved by coord
   *  (plan 2026-05-24-symbol-claim-tenant-scoping). Informational —
   *  scoping is enforced upstream; absent on holders whose device
   *  couldn't be resolved and on pre-rollout coord responses. */
  tenant_id?: string | null;
}

/** Wire shape returned by `GET /api/v1/operations/symbol-claims` (which
 *  proxies coord's `/coord/claims/list?kind=symbol`). */
export interface SymbolClaimsResponse {
  kind: "symbol";
  prefix: string;
  holders: SymbolClaim[];
  truncated: boolean;
}

/**
 * Backend main-branch CI verdict for a repo. Mirrors coord's
 * `MainCiStatus` enum (`ci_baseline.rs` `main_ci_status`, rendered to a
 * token in `api/ci_routes.rs` `build_repo_ci_row`). There is intentionally
 * **no** `amber` value here — amber is a frontend-only derivation from
 * open-PR-check counts (see `CiRepoStrip`, which was `CiStatusPanel` until
 * 2026-09-19), never a backend verdict.
 *
 * - `vacuously_green` — coord's zero-baseline arm: no required check has
 *   ever reported on main, so the "green" is an absence of evidence, not a
 *   pass. It must never render as a measured green.
 * - `deploy_red` — green FOR MERGING while a push-only (deploy-side) workflow
 *   is red: a repo with no readable required checks whose only failing main
 *   workflows no pull request can run. It does NOT block merges, and its fix
 *   may live outside the repo. Plan
 *   `2026-09-13-a-push-only-deploy-workflow-reds-main-and-no-pr-can-clear-it`
 *   Phase 2 (Option A); coord raises a `deploy_red:<repo>` alert beside it.
 *
 * A token this build does not know renders as "no verdict", never as green.
 */
export type MainCiVerdict =
  | "green"
  | "red"
  | "unknown"
  | "vacuously_green"
  | "deploy_red";

/**
 * Counts of open-PR check runs for a repo, bucketed by GitHub
 * `conclusion` (folded server-side from `coord.pr_check_runs`).
 * `pending` aggregates queued + in_progress (not-yet-concluded) checks.
 */
export interface OpenPrCheckCounts {
  success: number;
  failure: number;
  pending: number;
}

/**
 * One row of the CI Status Dashboard, one per repo in the caller's
 * `coord.tenant_repos`. Mirrors coord's `RepoCiRow` returned by
 * `GET /coord/ci/status` and pushed on the CI-status WS as
 * `{kind: "ci_status.changed", row}`.
 *
 * Plan `2026-05-25-ci-status-dashboard-plan.md` Phases 1–5.
 */
export interface RepoCiRow {
  /** `owner/name` GitHub slug — the per-repo map key. */
  repo: string;
  /** Main-branch health straight from `coord.ci_baselines`. */
  main_verdict: MainCiVerdict;
  /** Open-PR check counts by conclusion. */
  open_pr_checks: OpenPrCheckCounts;
  /** Newest `details_url` across the repo's checks, for deep-linking
   *  to the GitHub run. Null when no check has reported a URL. */
  latest_details_url: string | null;
  /** Current main-tip SHA (from `coord.repo_branches`). Null until the
   *  first push to main lands; gates the "Notify when green" action
   *  because the `CiGreen` predicate is SHA-keyed. */
  main_head_sha: string | null;
  /**
   * `max(updated_at)` over the `ci_baselines` rows `main_verdict` was read
   * from (plan `2026-10-04-ci-dashboard-in-the-dev-ops-console` Phase 2).
   * Null/absent when no baseline backs the verdict, or from a coord that
   * predates the stamp — UNKNOWN freshness either way, never "just now".
   */
  main_verdict_observed_at?: string | null;
  /** Newest `pr_check_runs` row counted; null/absent when none. */
  pr_checks_observed_at?: string | null;
}

/** Wire shape returned by `GET /api/v1/operations/ci-status`. */
export interface CiStatusResponse {
  /** Coord's compose time; null/absent from a coord predating the stamp. */
  as_of?: string | null;
  repos: RepoCiRow[];
}

/** coord's compose-time one-shot verdict for a freshly registered gate.
 *  `open` is the normal armed case; `cleared` means the predicate was
 *  ALREADY satisfied at registration (nothing to wait for); `failed` and
 *  `misconfigured` mean the gate will never fire. */
export type InitialGateVerdict =
  | "open"
  | "cleared"
  | "failed"
  | "misconfigured";

/** Response from `POST /api/v1/operations/ci-status/notify-when-green`.
 *
 *  Mirrors coord's `RegisterGateOutcome` as the backend re-declares it.
 *  Everything past `gate_id` is the difference between "armed, waiting"
 *  and "this gate will never notify you" — the backend must declare each
 *  key or FastAPI's `response_model` filters it away before it ever
 *  reaches here.
 *
 *  `initial_verdict` is widened with `(string & {})` because coord types
 *  it as a freeform string: an unrecognized verdict must stay readable
 *  rather than fail the cast, and the UI treats anything it does not
 *  recognize as "unknown" (never as success). `null` means coord
 *  reported no verdict at all. */
export interface NotifyWhenGreenResponse {
  gate_id: string;
  /** Advisory, non-blocking notes from coord's registration. Already
   *  includes coord's `steer` string when one applies. */
  warnings?: string[];
  initial_verdict?: InitialGateVerdict | (string & {}) | null;
  initial_verdict_reason?: string | null;
}

// ---------------------------------------------------------------------------
// Gates panel (plan 2026-06-05-plan-gate-web-surface-and-productization Ph2)
//
// Mirrors coord's `GateResponse` (`gate_routes.rs` — list/approve/reject
// endpoints) plus the observation/mute/snooze columns this plan adds
// (`coord_gates_observation_cols` alembic migration; coord PR
// `feat/gate-observation-predicates`). The web backend proxies
// `GET /operations/gates/list` (bare JSON array of these rows) and the
// `POST /operations/gates/{id}/{approve,mute,unmute,snooze}` actions.
// ---------------------------------------------------------------------------

/**
 * The typed predicate JSON coord evaluates. Serde-tagged on `kind`
 * (snake_case). Variant-specific fields are optional here because a
 * single union of all variants is rendered defensively by `humanizePredicate`
 * — a future coord predicate the web hasn't been taught about still renders
 * as its raw `kind` rather than crashing the row (honesty-about-uncertainty:
 * never a bare/blank cell). The Phase-1 observation kinds (`metric_threshold`,
 * `time_elapsed`) land in the parallel coord PR; the web tolerates their
 * presence or absence.
 */
export interface GatePredicate {
  kind: string;
  // pr_merged
  repo?: string;
  pr_number?: number;
  // deploy_healthy
  service?: string;
  expected_rev?: string;
  // claim_terminal
  claim_kind?: string;
  resource_key?: string;
  // operator_approval
  prompt?: string;
  // ci_green
  head_sha?: string;
  // ref_exists
  ref_name?: string;
  expected_sha?: string | null;
  // metric_threshold (Phase 1)
  metric?: string;
  labels?: Record<string, string> | null;
  op?: "gt" | "gte" | "lt" | "lte";
  value?: number;
  window_secs?: number | null;
  // time_elapsed (Phase 1)
  since?: string;
  duration_secs?: number;
  // "N seconds after gate X clears". When set, coord ignores `since` and stores
  // it as a parked far-future stamp, so it must not be rendered.
  since_gate?: string | null;
  // plan_ready (plan 2026-06-05-visible-gate-continuations-and-plan-ready-predicate)
  // Clears when the named plan reaches status `vetted` and all its sibling
  // gates are cleared. The slug lives in the predicate (the coord evaluator
  // signature is `(state, predicate)` only — it can't read its own gate row).
  plan_slug?: string;
}

/**
 * The spawn that fires when a gate's anchor fully clears. Mirrors coord's
 * `GateResponse.continuation_spawn` (`gate_routes.rs`), populated on the gates
 * LIST route by coord PR #356. Optional + every field defensive: a coord that
 * predates #356 omits the whole object (the panel renders no summary, never
 * crashes), and a malformed/partial object still renders what it can.
 *
 * Plan `2026-06-05-visible-gate-continuations-and-plan-ready-predicate.md` P3.
 */
export interface ContinuationSpawn {
  /** Device UUID the session opens on. */
  target_device_id?: string;
  /** Prompt fed to the spawned session. */
  initial_prompt?: string;
  /** Repos the spawned session checks out. */
  repos?: string[];
  /**
   * How the spawn surfaces. ABSENT means `"terminal"` (coord's serde default):
   * a visible terminal session the operator can watch + interrupt. `"headless"`
   * is a background agent with no interactive surface (fleet/CI continuations).
   */
  presentation?: "terminal" | "headless";
}

// `GateRow` — the mirror of coord's `GateResponse` for
// `GET /api/v1/operations/gates/list` — was DELETED by plan
// `2026-09-09-continuation-dispatch-fails-silently-three-times-in-four`
// Phase 1, along with the `GateVerdict` union it alone used.
//
// Nothing imported it. It was the type a never-rendered continuation chip
// was written against, and its continuation block documented the outcome
// vocabulary as `"spawned" | "spawn_failed: <detail>"` — two of the five
// words coord's `normalize_consume_outcome` actually writes, with the
// deferred/expired columns and the `continuation_will_dispatch` predicate
// missing entirely. A dead type that is also WRONG about the wire is worse
// than no type: the next reader believes it.
//
// The live gate row is `GateOverviewRow` in `services/admin-dev-service.ts`
// (`GET /api/v1/admin-dev/overview`), and its continuation half is derived by
// `app/(app)/admin/coord/gates/continuationStatus.ts`.

// ---------------------------------------------------------------------------
// Dev-action ledger (plan 2026-06-07-twin-dev-event-cause-effect-ledger)
//
// Mirrors coord's `dev_action_snapshots` row exposed on
// `GET /coord/dev-actions/recent` (proxied via
// `GET /api/v1/operations/dev-actions/recent`) and the WS event
// `events.dev_actions.recorded`. Each action records the active dev-state
// set at execution time plus a D3 `category` outcome classification.
// ---------------------------------------------------------------------------

/**
 * The D3 cause→effect classification coord assigns to a recorded dev action.
 * Kept as a string union for color-coding, with `category` typed loosely on
 * the row (a future coord category the web hasn't been taught about still
 * renders as a neutral chip rather than crashing).
 */
export type DevActionCategory =
  | "confirmed"
  | "surprise"
  | "failure"
  | "contradiction"
  | "partial";

/**
 * One row of `coord.dev_action_snapshots`, mirroring the wire shape coord
 * exposes on `GET /coord/dev-actions/recent` and pushes on the coord `/ws`
 * channel as `events.dev_actions.recorded`.
 */
export interface DevAction {
  action_id: string;
  /** The dev action kind (e.g. a tool/command name). */
  kind: string;
  /** Device UUID the action ran on. May be null for pre-device rows. */
  device_id: string | null;
  /** Who requested the action (agent/operator subject). */
  requester_id: string | null;
  /** Digest of the action's params (opaque audit fingerprint). */
  params_digest: string | null;
  /** Active dev-state ids at execution time, rendered as chips. */
  state_ids: string[];
  /** State signatures that were active but not resolvable to a known id. */
  states_unknown: string[];
  /** RFC 3339 start time. Drives the relative-time label. */
  started_at: string | null;
  /** RFC 3339 end time. Null while the action is still in flight. */
  ended_at: string | null;
  /** D3 cause→effect classification — drives the color-coded badge. */
  category: DevActionCategory | string | null;
  /** Wall-clock duration in milliseconds, when coord computed it. */
  duration_ms: number | null;
  /** Opaque pointer to captured evidence (screenshot/log ref), if any. */
  evidence_ref: string | null;
  /** Optional tenant scope (informational). */
  tenant_id: string | null;
  /** Open JSON bag for caller-defined extras. */
  metadata: Record<string, unknown> | null;
}

/** Wire shape returned by `GET /api/v1/operations/dev-actions/recent`. */
export interface DevActionsResponse {
  actions: DevAction[];
  count: number;
}

/**
 * One outcome signature observed for a dev action, returned by the
 * per-action detail endpoint (`GET /coord/dev-actions/:action_id` →
 * `GET /api/v1/operations/dev-actions/:action_id`).
 */
export interface DevActionOutcome {
  /** The observed effect signature. */
  signature: string;
  /** RFC 3339 time the outcome was observed. */
  observed_at: string | null;
  /** True when the outcome arrived after the action's expected window. */
  late: boolean;
}

/** Wire shape returned by `GET /api/v1/operations/dev-actions/:action_id`. */
export interface DevActionDetail {
  action: DevAction;
  outcomes: DevActionOutcome[];
}

/**
 * Per-machine CI runner info returned by the backend in the `/fleet`
 * response. Keyed by hostname. Phase 4c of the self-hosted CI runners plan.
 */
export type CiRunnersByHost = Record<string, CiRunnerInfo>;

/**
 * Fleet status payload — directly serializes from the unified Runner
 * entity plus a hostname → Claude-session map.
 */
export interface FleetStatus {
  runners: Runner[];
  claude_sessions: Record<string, ClaudeSessionInfo[]>; // hostname -> sessions
  /** Per-hostname CI runner info, when the device has CI capability. */
  ci_runners?: CiRunnersByHost;
  /**
   * Operator-set friendly machine names, keyed by hostname, scoped to the
   * current user. Set via `PATCH /api/v1/operations/fleet/machines/{hostname}`.
   * May be `{}` / absent (no machine has been renamed). When present for a
   * hostname, the `MachineCard` title shows the alias instead of the raw
   * hostname; grouping and React keys still use the hostname.
   */
  machine_display_names?: Record<string, string>;
  /** Workstations only — self-hosted CI runners are counted separately. */
  total_runners: number;
  total_healthy: number;
  total_running_tasks: number;
  total_claude_sessions: number;
  /**
   * Self-hosted CI runners owned by this caller, categorised server-side by
   * `Device.is_ci_runner`. Optional because a backend predating the
   * categorisation omits it — read it as `?? 0`, never assume presence.
   */
  total_ci_runners?: number;
}

export interface RunnerTaskRun {
  id: string;
  runner_id: string;
  runner_hostname: string | null;
  runner_port: number | null;
  status: string;
  prompt: string | null;
  started_at: string | null;
  workflow_name: string | null;
}

export interface AggregatedTaskRuns {
  task_runs: RunnerTaskRun[];
  total: number;
  /**
   * The caller's runners not dialled because their beacon names the backend's
   * own host, which is for platform admins only. Absent from a backend older
   * than the field, which says nothing either way.
   */
  withheld_co_located?: number;
}

/**
 * Group runners by hostname for the machine-card grid. Hostname-less
 * runners are bucketed under `"unknown"` so they still surface in the
 * grid.
 *
 * `currentActivity` is the joined `coord.device_status` row for this
 * hostname (Phase 1.3). Absent when no agent on this machine has
 * posted to `/coord/status` recently, or when the WS subscription
 * is offline AND the polling fallback hasn't caught up yet.
 */
/**
 * CI runner status for a machine, sourced from `coord.devices`
 * CI capability columns. Phase 4c of the self-hosted CI runners plan.
 *
 * - `idle`    — CI runner is registered and available for jobs.
 * - `busy`    — CI runner is currently executing a job.
 * - `offline` — CI runner is registered but not reachable / reporting.
 * - `unknown` — nobody said. Added by plan
 *   `2026-08-20-fleet-page-runner-enable-disable-switch` Phase 2, when the
 *   coord mirror became a second source: it reports `ci_runner_status` as a
 *   nullable free string, and folding an absent or unrecognised value into
 *   `offline` would turn "we were not told" into a claim about the host. That
 *   is the one of the four that gets acted on wrongly.
 */
export type CiRunnerStatus = "idle" | "busy" | "offline" | "unknown";

export interface CiRunnerInfo {
  status: CiRunnerStatus;
  /** Labels the CI runner advertises (e.g. `["self-hosted", "linux", "x64"]`). */
  labels: string[];
  /** ISO 8601 timestamp of the last CI job execution, or `null` if never. */
  lastJobAt: string | null;
  /**
   * Where `labels` came from, and therefore what may be concluded from them.
   *
   * `coord-mirror` — coord's `ci_runner_registrar` last mirrored them from
   * GitHub's own `actions/runners` listing, so they ARE the set GitHub matches
   * `runs-on` against and the badge may say whether the host is routable.
   *
   * `device-registry` — this caller's own paired-device rows
   * (`GET /operations/fleet`). Those labels are whatever was written to
   * `coord.devices` for a user-paired device and are NOT evidence about
   * GitHub's routing, so no routing verdict is rendered for them.
   *
   * Absent on data predating the mirror; treated as `device-registry`, which is
   * the arm that claims less.
   */
  source?: "coord-mirror" | "device-registry";
  /**
   * When coord last heard from this CI runner (RFC 3339) — `coord-mirror` only.
   *
   * The mirror carries no job history at all, so `lastJobAt` is `null` for
   * every mirrored host. Without this field the badge's tooltip would derive
   * "No jobs run yet" from that absence, which is a claim about the host made
   * from a field nobody sent. This is the recency the mirror DOES carry.
   */
  lastSeenAt?: string | null;
  /** The instant coord ran the mirror read — the anchor `lastSeenAt` is aged
   * against. `coord-mirror` only. */
  mirrorAsOf?: string | null;
  /**
   * The `coord.devices.device_id` this mirror row is about — `coord-mirror`
   * only.
   *
   * The mirror's HOSTNAME is synthetic (`gh-runner-<name>`), so it joins to
   * nothing; this is the row's only real key, and it is what lets the card
   * resolve volume telemetry instead of reporting "no coord device in view"
   * for a device coord plainly has.
   */
  deviceId?: string;
}

// ============================================================================
// Volume free space (disk monitoring, Phase 1)
//
// Plan `2026-08-07-product-disk-monitoring-and-cleanup.md` Phase 1 steps
// 8-11. The rows originate in coord's `worktree_volume` oplog (already
// alembic-authored — this phase adds NO migration), are read over coord
// HTTP (web never reads coord's Postgres schema), and reach the browser via
// `GET /api/v1/operations/fleet/volumes`.
//
// The whole point of this surface is honesty about what is NOT known, so the
// telemetry state is modelled as a discriminated union rather than as
// "maybe-empty array": a device that has never reported, a read that failed,
// and a device that genuinely has zero free bytes are three different facts
// and must never render the same (plan D10 / `silent-empty-is-unknown`).
// ============================================================================

/**
 * One volume's latest capacity snapshot — the `DISTINCT ON (volume)` head of
 * coord's append-only volume oplog, passed through untouched by the web
 * proxy.
 *
 * `observed_at` is coord's stored timestamp, NOT a render-time clock: it is
 * what makes stale telemetry visibly stale instead of silently authoritative.
 * `null` means coord served a row without one, which renders as an unknown
 * age — never as "just now".
 */
export interface VolumeReading {
  /** Mount point / drive letter as the runner probed it, e.g. `"D:"`. */
  volume: string;
  total_bytes: number;
  free_bytes: number;
  /** RFC 3339, or `null` when coord served no timestamp. */
  observed_at: string | null;
  /**
   * `"temp"` for a mount that holds a temp directory; `null` or absent for an
   * ordinary disk. A temp mount the runner could not resolve is named
   * `"<path> (mount unresolved)"`: a label to show, never a path to use.
   */
  purpose?: string | null;
  /**
   * Coord's byte verdict for this volume; `null` or absent when it has none.
   * Read here only where the disk bands do not apply (`volumeGrade.ts`).
   */
  projected_danger?: boolean | null;
  /**
   * What coord held `projected_danger` against: `"reserve"` on a disk large
   * enough for its disk floor, another name on a smaller one, a read-only
   * volume or a temp mount.
   */
  danger_bar?: string | null;
  /** `true` for a volume nothing can write to; `null` or absent is unknown. */
  read_only?: boolean | null;
  /** Coord's inode grade. Absent means unknown, never healthy. */
  inode_grade?: InodeGrade;
  inodes_total?: number | null;
  inodes_free?: number | null;
  inodes_pct_used?: number | null;
  /** Why there is no grade: a runner's reason code, or coord's sentence. */
  inodes_unknown_reason?: string | null;
}

/** Coord's grade of a volume's inodes (`resource_headroom_inodes.rs`). */
export type InodeGrade = "ok" | "warn" | "breach" | "unknown";

/** One device's entry in the fleet volumes payload. */
export interface DeviceVolumes {
  device_id: string;
  /**
   * Optional secondary join key. Coord's `VolumeRow` carries only
   * `device_id`; a coord that joins `coord.devices` may additionally echo the
   * hostname, and the dashboard uses it as a fallback when a machine has no
   * live `device_status` row to resolve its `device_id` from.
   */
  hostname?: string | null;
  volumes: VolumeReading[];
  /**
   * How many of THIS device's rows the parser could not read (absent when
   * none were). Load-bearing, not diagnostics: a device whose every row was
   * dropped ends up with `volumes: []`, which is indistinguishable from "this
   * device has never reported" unless the drop is recorded. With this set,
   * `resolveMachineVolumes` says UNKNOWN instead of making that claim.
   */
  skipped_rows?: number;
}

/**
 * What is known about ONE machine's disk telemetry. Exhaustive by
 * construction — there is no "absent" case, because absence is exactly the
 * thing this union forces the caller to name.
 *
 * - `reported` — coord returned at least one volume row. Renders bars + age.
 * - `never_reported` — the read SUCCEEDED and the device has no rows. This is
 *   a fact about the device, not about the read.
 * - `unknown` — the read did not answer (proxy/coord error), or the machine
 *   could not be mapped to a coord device at all. Carries the reason, and
 *   MUST NOT be rendered as zero, empty, or healthy.
 */
export type MachineVolumes =
  | { state: "reported"; deviceId: string; volumes: VolumeReading[] }
  | { state: "never_reported"; deviceId: string }
  | { state: "unknown"; reason: string };

export interface MachineGroup {
  hostname: string;
  /**
   * Operator-set friendly name for this machine, joined from the fleet
   * payload's `machine_display_names[hostname]`. Absent when the machine has
   * not been renamed; the `MachineCard` then shows the raw `hostname`.
   * Grouping and React keys always use `hostname`, never this.
   */
  displayName?: string;
  runners: Runner[];
  claudeSessions: ClaudeSessionInfo[];
  currentActivity?: DeviceStatus;
  /**
   * Up to 5 live symbol claims for this machine, sorted by `ttl_seconds`
   * descending (freshest first). Plan
   * `2026-05-21-coordination-improvements.md` Phase 4.4. Joined from
   * `useSymbolClaimsStream()` by `machine_id ↔ DeviceStatus.device_id`.
   *
   * Empty array when no symbol_watcher daemon is reporting for this
   * machine; the `MachineCard` hides the sub-line entirely in that case.
   */
  currentlyEditing?: SymbolClaim[];
  /**
   * CI runner capability for this machine, sourced from `coord.devices`
   * CI columns. Phase 4c of the self-hosted CI runners plan. Absent
   * when the machine does not have CI runner capability.
   */
  ciRunner?: CiRunnerInfo;
  /**
   * True when this group is CI **infrastructure** rather than a workstation
   * — i.e. the host's only devices are self-hosted CI runners.
   *
   * The backend decides the category (`Device.is_ci_runner`, mirroring
   * `capability_user_paired = false AND ci_runner_labels IS NOT NULL`) and
   * excludes those devices from `FleetStatus.runners`, so a pure-CI host
   * arrives here with an empty `runners` array and a populated `ciRunner`.
   * A workstation that *also* hosts a CI runner keeps `false` — it is still
   * a workstation, and it still renders in the machines section.
   */
  isCiInfrastructure?: boolean;
  /**
   * Disk telemetry for this machine (disk-monitoring Phase 1). REQUIRED, and
   * deliberately not optional: every construction site has to say what is
   * known, so a machine can never silently render as if it had no disks. Use
   * `{ state: "unknown", reason }` when the answer is not available.
   *
   * Note this applies to CI infrastructure too (`isCiInfrastructure`, added
   * concurrently on main): a CI host's disk is exactly the disk that fills up,
   * so those groups carry real telemetry rather than being exempted.
   */
  volumes: MachineVolumes;
  /**
   * coord's `/operations/fleet/health` view of this machine — present ONLY on
   * a list built with that read merged in (the Dev Ops Overview mount).
   *
   * `undefined` means the list was built WITHOUT the coord health read at all
   * (the pipeline page's `FleetOverview`), which is an absence of the READ and
   * says nothing about the machine. `{ matched: false }` is the different
   * fact: the read happened and carries no device row for this hostname. Both
   * render as `unknown`; only the second is a claim.
   */
  coordHealth?: CoordHealthJoin;
  /**
   * True when this machine reached the list ONLY through coord's health read
   * — no runner, no Claude session, no device-status row and no CI runner
   * names it. Its runner-side facts are UNKNOWN, not zero: rendering "0 of 0
   * healthy" for such a machine would read as an all-clear about a machine
   * nothing has measured.
   */
  coordHealthOnly?: boolean;
}

/**
 * The coord health join for one machine. Deliberately a discriminated union
 * rather than an optional `state?: string`: "coord reports no state for this
 * device" and "coord's health read carries no row for this host" are
 * different facts and are worded differently on the card.
 */
export type CoordHealthJoin =
  | {
      matched: true;
      device_id: string;
      /**
       * Coord `DeviceState`, serde-lowercase: `healthy` | `degraded` |
       * `stale` | `ci_offline` | `partitioned` | `abandoned`, plus `unknown` where coord's
       * stored string did not parse. Absent => `unknown`, never healthy.
       *
       * `stale` is the derived overlay (the heartbeat is fine, the resource
       * sampler has gone quiet) and is graded by `deviceStateBadgeVariant`,
       * which owns the badge mapping for all of them — do not band this
       * string here.
       *
       * **This join carries the VERDICT only.** Coord also serves
       * `heartbeat_state`, the persisted ladder state under the overlay, and
       * `FleetHealthDevice` now reads it — but `buildMachineGroups` drops it
       * on the way into `MachineGroup`, so `MachineCard` renders `stale` and
       * `partitioned` as the same bare badge. That is a real gap and it is
       * NOT closed here: threading the field through means editing
       * `fleetResources.ts`, which open PR #1149 is rewriting. Do it once
       * #1149 lands.
       */
      state?: string;
      /**
       * Whether coord says this device carries the `ci_runner` capability
       * (a GitHub Actions runner registration). Absent => not known to be one.
       */
      ciRunner?: boolean;
      /**
       * Coord's raw CI-runner status, carried verbatim so the row can say
       * `not_listed` (GitHub no longer lists the registration) rather than a
       * bare "CI offline". `null`/absent: not a CI runner, or unknown.
       */
      ci_runner_status?: string | null;
      /**
       * Coord's `last_seen_at` for the device, verbatim. A `ci_unrefreshed`
       * row is aged from it; absent or `null` renders "last refreshed unknown".
       */
      last_seen_at?: string | null;
      /**
       * Coord's OWN hostname for this device, carried verbatim.
       *
       * Added by plan
       * `2026-09-01-device-drain-does-not-reach-agent-session-spawning` Phase
       * 4b, and not a duplicate of `MachineGroup.hostname` even though the
       * join is made on that string. The card renders
       * `displayName ?? hostname` — an operator-settable ALIAS — and a drain
       * is an action on a coord device that the operator must be able to
       * identify before clicking. A workstation and the CI runner registered
       * under it are separate coord registrations of one physical box, so
       * the coord identity is exactly the field that distinguishes what a
       * control will act on from what the row is called.
       *
       * Absent when coord's device row carries no hostname (it falls back to
       * keying the group on the device id). The device id is then the only
       * identity there is, and the drain control says so rather than
       * inventing one.
       */
      hostname?: string;
      /**
       * **Can this machine still reach coord?** — coord's `credential_dark`
       * join, carried through verbatim (plan
       * `2026-09-12-runner-loads-with-an-expired-coord-credential-and-tells-nobody`
       * Phase 5).
       *
       * Threaded rather than dropped, which is what `heartbeat_state` above
       * still is: a device whose coord sessions are all unbound is otherwise
       * INVISIBLE in this console, so "no row about it" and "nothing wrong
       * with it" look identical — the exact reading that let a runner work for
       * a month with a dead credential.
       *
       * Absent / `null` is **UNKNOWN, never healthy**. `MachineCard` renders
       * it through `resolveCoordCredential`, which is the only place that
       * decision is made.
       */
      credential_dark?: DeviceCredentialDark | null;
      /**
       * What only the RUNNER can see — its wedge incidents, its capability
       * verdicts, and their provenance — carried through verbatim from
       * coord's fleet-health row (plan
       * `2026-09-20-the-second-ratchet-domain-is-operations-and-its-cost-is-compared-to-the-first`
       * Phase 5). `null`/absent is UNKNOWN, never "none"; `MachineCard`
       * renders all three through `resolveRunnerReports`, which is the only
       * place that decision is made.
       */
      wedge_incidents?: RunnerWedgeIncident[] | null;
      capability?: RunnerCapabilityRecord[] | null;
      runner_reports?: RunnerReportsMeta | null;
      /**
       * Coord's runner-database verdict for this device, carried through
       * verbatim (plan
       * `2026-11-27-devops-runner-database-degraded-is-invisible-to-coord`
       * Phase 6). `null`/absent is UNKNOWN, never `ok`; `MachineCard` renders
       * it through `resolveRunnerReports`, which is the only place that
       * decision is made.
       */
      runner_database?: RunnerDatabaseServed | null;
      /**
       * The fleet-health BODY's `runner_reports_scrape_up`, copied onto each
       * row so a row whose reports are `null` can say whether that is coord's
       * read failing (`false`) rather than the runner's silence.
       */
      runner_reports_scrape_up?: boolean;
      /**
       * Coord's per-lane freshness for this device, carried through verbatim
       * (plan
       * `2026-11-04-devops-a-silent-wsl-lane-reads-healthy-because-freshness-is-graded-on-the-newest-lane`).
       * `[]` is a measurement; `null` (read failed) and absent (coord predates
       * the field) are UNKNOWN, and this join must not normalise either to
       * `[]`. `MachineCard` renders it through `resolveLaneFreshness`.
       */
      stale_lanes?: LaneAge[] | null;
      /** The threshold `stale_lanes` was graded against, verbatim. */
      sample_stale_after_secs?: number | null;
    }
  | { matched: false };

// ============================================================================
// Migration reservation queue
//
// Mirrors coord's `Reservation` wire shape from
// `migration_reservations.rs` (`GET /coord/migrations/queue?repo=`),
// proxied through `GET /api/v1/operations/migrations/queue`. The
// coord-authoritative reservation queue replaced the alembic head-claim
// mutex: a client asks for a slot and coord assigns the `down_revision`
// (merged chain head or queue tail), stacking racing reserves into an
// ordered queue rather than forking the migration graph.
// ============================================================================

/**
 * One migration reservation row — the full read-side shape coord serializes
 * (every column). Timestamps are RFC 3339 strings.
 *
 * The lifecycle `state` is an open union: coord's CHECK constraint limits it
 * to the five known values today, but the `| string` tail keeps a future
 * coord state from crashing the render path (it just falls through to a
 * neutral chip).
 */
export interface MigrationReservation {
  id: string;
  repo: string;
  revision: string;
  down_revision: string;
  state: "queued" | "pr_bound" | "merged" | "expired" | "withdrawn" | string;
  requested_by_machine?: string | null;
  requested_by_session: string | null;
  tenant_id?: string | null;
  created_at: string;
  /**
   * 1-based position in the live queue (created_at order), matching what
   * `POST /coord/migrations/reserve` returns to the author. Absent on older
   * coord deploys that predate the field — render falls back to the list
   * index in that case.
   */
  position?: number | null;
}

/**
 * The queue read response: the ordered live set for the given repo.
 */
export interface MigrationQueueResponse {
  repo: string;
  live: MigrationReservation[];
}

/**
 * Admin dev-overview service — superuser "gates & rollout" dashboard.
 *
 * Thin client over the web backend proxy at
 * `GET /api/v1/admin-dev/overview`, which forwards the operator's Cognito
 * bearer to coord's `GET /coord/dev-overview`. The frontend never talks to
 * coord directly.
 *
 * Types mirror the coord JSON contract verbatim (snake_case). Keep them in
 * sync with the coord emitter — they are the on-the-wire shape.
 */

import type { PrFreshen } from "@/components/operations/mergeTypes";
import type { PrHold } from "@/components/operations/prHold";
import { httpClient } from "./service-factory";

const API = "/api/v1/admin-dev";

// ---- Progress / ETA ------------------------------------------------------

export type ProgressBasis =
  | "time_elapsed"
  | "sql_count"
  | "metric_threshold"
  | "plan_ready"
  // Generic work-unit anchor kinds (coord generalized gate predicates off the
  // plan vocabulary). The table renders the basis string opaquely, so these
  // flow through the filter + column without special-casing.
  | "unit_ready"
  | "unit_status"
  | "binary"
  | "indeterminate";

export type EtaConfidence = "exact" | "estimate" | "none";

export interface GateProgress {
  basis: ProgressBasis;
  current: number | null;
  target: number | null;
  unit: string | null;
  fraction: number | null;
  eta: string | null;
  eta_confidence: EtaConfidence;
  /**
   * When the coord sweep last computed this gate's progress (ISO-8601), or null
   * if progress has never been computed / is not persisted. Drives the table's
   * "as of Xs ago" freshness indicator.
   */
  computed_at?: string | null;
}

// ---- Gate row ------------------------------------------------------------

export interface GateOverviewRow {
  gate_id: string;
  claim_kind: string | null;
  resource_key: string | null;
  plan_id: string | null;
  plan_slug: string | null;
  /**
   * Generic work-unit anchor id, present when a gate is anchored to a work unit
   * instead of a plan (coord generic-unit generalization). `plan_id`/`plan_slug`
   * are null on that path; `phase_name` is shared by both anchor kinds.
   */
  work_unit_id: string | null;
  /** Human-readable work-unit slug (`LEFT JOIN coord.work_units`), preferred over the raw id when present. */
  work_unit_slug: string | null;
  phase_name: string | null;
  predicate: Record<string, unknown>;
  verdict: string;
  verdict_reason: string | null;
  /**
   * Tier-4 SHADOW reaper audit: the cited abandonment signal the reaper would
   * reap this OPEN gate on (non-null ⇔ a current shadow would-reap). Null on
   * any gate the shadow cycle did not flag.
   */
  shadow_reap_signal: string | null;
  /** When the most recent shadow cycle stamped `shadow_reap_signal` (ISO-8601). */
  shadow_reap_at: string | null;
  registered_by: string | null;
  /**
   * Agent UUID of the registrant when the registering token carried one
   * (agent-token sessions only; device JWTs carry no agent_id by design).
   * OPTIONAL + nullable: a coord predating the clearance-authority deploy
   * (plan `2026-07-27-configurable-gate-clearance-authority`) omits it.
   */
  registered_by_agent_id?: string | null;
  /**
   * Registrant self-classified gate class (free vocabulary — e.g.
   * `security-surface`, `routine-review`, `ops-confirm`). NULL/absent =
   * unclassified (strictest default authority coord-side). OPTIONAL: a
   * lagging coord omits it and the table renders no chip.
   */
  gate_class?: string | null;
  // Clearance provenance (web migration `gates_clearance_provenance_01`;
  // stamped by coord's clear/fail/withdraw paths). ALL optional + nullable —
  // a coord predating the deploy omits them and the table renders no
  // provenance sub-line (never a crash).
  /** Device UUID of the caller that moved the gate to a terminal verdict. */
  cleared_by_device_id?: string | null;
  /** Agent UUID of the caller (agent-token sessions only). */
  cleared_by_agent_id?: string | null;
  /** Which door moved the gate: `operator_route | agent_attest |
   *  agent_reject | withdraw | force_clear | sweep` (free text). */
  cleared_via?: string | null;
  /** `policy_rules.policy_id` of the `gate_clearance` rule that authorized
   *  the action; NULL for operator routes and the no-rule defaults. */
  cleared_under_rule?: string | null;
  tenant_id: string;
  created_at: string;
  evaluated_at: string | null;
  cleared_at: string | null;
  /**
   * When coord's `retention_worker` soft-archived this gate (ISO-8601); null =
   * live. Only an `include_archived=true` page can carry a non-null value —
   * the default page excludes archived rows. OPTIONAL: a coord predating
   * qontinui-coord#2537 omits it and the table renders no chip.
   */
  archived_at?: string | null;
  muted: boolean;
  snoozed_until: string | null;
  clearance_audience: string;
  continuation_spawn: Record<string, unknown> | null;
  continuation_dispatched_at: string | null;
  continuation_consumed_at: string | null;
  continuation_consumed_by: string | null;
  continuation_consumed_outcome: string | null;
  continuation_cancelled_at: string | null;
  continuation_cancelled_by: string | null;
  continuation_cancel_reason: string | null;
  // ---- Deferred / expired lifecycle + the honesty predicate ----------------
  //
  // coord has served all seven of these on `GET /coord/dev-overview` since plan
  // `2026-08-03-coord-cleared-gate-continuation-never-dispatches` Phase 2.1
  // (`api/dev_overview.rs`, mapping straight into `GateResponse`), and the web
  // proxy `GET /api/v1/admin-dev/overview` returns coord's envelope VERBATIM —
  // they were simply absent from this type, so nothing could read them.
  // Typed as they arrive on the wire; every one is nullable because the
  // underlying column is.
  /**
   * When the dispatch was last DEFERRED (a runner saw it and pushed back) —
   * or, when the reason starts `coord_hold.`, when coord last stamped a
   * clearance HOLD on a never-dispatched row.
   */
  continuation_deferred_at: string | null;
  /**
   * Why the last deferral happened. Two writers share this column: the
   * runner's four producer constructors (plus coord's plain
   * `"no runner online"`), and coord's own clearance holds, every one prefixed
   * `coord_hold.` — the row cleared but no eligible device resolved, or the
   * agent registry vetoed the spawn. Both vocabularies are documented on
   * `humanizeDeferralReason` in `gates/continuationStatus.ts`, and
   * `isClearanceHold` tells them apart.
   */
  continuation_deferred_reason: string | null;
  /**
   * How many times the dispatch has been pushed back — for a `coord_hold.`
   * reason, how many times coord has stamped the hold (`NOT NULL DEFAULT 0` in
   * coord's schema, nullable here only so a hand-edited NULL degrades to
   * UNKNOWN instead of reading as zero).
   */
  continuation_deferred_count: number | null;
  /** When coord's stall watcher EXPIRED it — it will never dispatch. */
  continuation_expired_at: string | null;
  /** Why it expired (`ttl_7d_elapsed`, `never_dispatched_at_clearance`, …). */
  continuation_expired_reason: string | null;
  /**
   * The continuation's `action` tag (`run_skill` | `notify_only` | `merge_pr` |
   * `deploy` | `migrate`), or null for a legacy untagged row AND for a gate
   * with no continuation at all — `continuation_spawn != null` disambiguates.
   */
  continuation_action: string | null;
  /**
   * coord's HONESTY PREDICATE, derived server-side and never stored: would
   * clearing this gate actually dispatch anything? `continuation_spawn` present
   * with this `false` is the INERT-ARM class — attached, but nothing fires —
   * which is why "armed" alone was never an answer to "is a safety net live".
   */
  continuation_will_dispatch: boolean | null;
  /**
   * The open same-class gates on this gate's anchor that coord's
   * all-gates-cleared fanout is waiting on before it dispatches this cleared
   * continuation (plan
   * `2026-10-03-a-continuation-follow-up-pr-is-orphaned-and-a-cleared-gate-is-held-by-an-anchor-sibling`
   * D1.2). DERIVED per read, never a column; `[]` for every gate that is not
   * held. Optional because a coord predating D1.2 does not send it.
   */
  dispatch_held_by?: string[];
  title: string;
  measures: string;
  progress: GateProgress;
  age_secs: number;
  stale: boolean;
}

// ---- Rollouts ------------------------------------------------------------

export type FeatureTier = "off" | "shadow" | "live";

export type FeatureSource = "env" | "tenant_db" | "repo_db" | "default";

export interface FeatureRollout {
  name: string;
  tier: FeatureTier;
  source: FeatureSource;
  threshold: number | null;
}

export interface AutoMergeRollout {
  /**
   * The RESOLVED verdict per repo — coord buckets on `merge_permitted()`,
   * i.e. `auto_merge_enabled && merge_enabled`, so `enabled` means "coord will
   * actually auto-merge this repo" rather than merely "nothing pinned it off".
   *
   * Two buckets, not the former `live`/`shadow`/`dry_run` three: plan
   * `2026-07-29-retire-merge-rollout-tristate-and-fix-the-dead-kill-switch`
   * Phase 5 dropped the `rollout_state` column. `enabled` succeeds `live`;
   * `disabled` absorbs both former off states.
   *
   * THREE levers can put a repo in `disabled`, and they are not equally
   * visible: a per-repo `merge_enabled = false` pin, the dominant tenant-wide
   * `merge_paused`, or the tenant never having set `auto_merge_enabled` (which
   * defaults FALSE and therefore disables every repo at once). Read
   * `RolloutOverview.auto_merge_enabled` to tell the third case apart.
   */
  enabled: string[];
  disabled: string[];
}

export interface RolloutOverview {
  auto_merge: AutoMergeRollout;
  /**
   * The tenant's `auto_merge_enabled` opt-in — the second factor in the
   * composed verdict `auto_merge` buckets on, surfaced separately so an
   * all-`disabled` board has a visible cause. `null` = unknown (coord-down
   * envelope, or no repo resolved) — deliberately not `false`, which would
   * assert "has not opted in" as a fact during an outage.
   */
  auto_merge_enabled?: boolean | null;
  features: FeatureRollout[];
}

// ---- Counts --------------------------------------------------------------

/**
 * Tenant-wide counts computed across ALL gates (not just the returned page),
 * so the summary stays accurate no matter the `limit`/filter. The `gates`
 * array is a capped, OPEN-first page; these are the true totals.
 */
export interface GateCounts {
  total: number;
  open: number;
  cleared: number;
  cleared_today: number;
  failed: number;
  stale: number;
  muted: number;
  snoozed: number;
  /** Reaper-archived gates (archived_at IS NOT NULL), retained for audit. */
  archived: number;
  /**
   * Tier-4 SHADOW would-reap gates (shadow_reap_signal IS NOT NULL): OPEN gates
   * the reaper would reap if armed live, each carrying its cited signal.
   */
  would_reap: number;
}

/** Server-side verdict filter values for `getOverview`. Mirrors coord's
 *  `GateVerdict` enum (`crates/coord/src/gates.rs`), which is the only thing
 *  left to keep this in step with — the second copy this used to name, in
 *  `components/operations/types.ts`, went out with the dead `GateRow` it
 *  served. Check the Rust enum, not another TypeScript union. */
export type GateVerdict =
  | "open"
  | "cleared"
  | "failed"
  | "misconfigured"
  | "withdrawn";

// ---- Open PRs (fleet-wide) -----------------------------------------------

/**
 * The typed merge classification coord computes per PR. Kebab-case, exhaustive
 * value set — mirrors coord's `merge_status` emitter. `unknown` is the safe
 * fallback when none of the typed predicates resolved.
 */
export type PrMergeStatus =
  | "draft"
  | "ci-failed"
  // CI red, but the PR's base is stale — the red may be main's fault; not
  // author work. coord's own freshen MAY clear it; whether it will is the
  // row's served `freshen` block (absent = UNKNOWN), so this token alone is
  // never a "no action needed" promise.
  | "ci-failed-stale-base"
  // CI red where every failing check run was a self-hosted runner kill (zero
  // failed steps). Remedy: re-run the failed jobs once the runner is healthy —
  // infra/operator-side, not the author's code. Added by qontinui-coord#2723;
  // mapped here ahead of coord emitting it.
  | "ci-failed-infra-kill"
  | "ci-pending"
  | "conflicts"
  | "behind-base"
  | "review-required"
  // a REQUIRED status context is unsatisfied — CI's problem, not a reviewer's.
  // Reuses coord's `BlockReason::RequiredChecksMissing` wire code verbatim.
  | "required-checks-missing"
  | "blast-radius-block"
  | "awaiting-specialist-review"
  | "ready"
  | "queued"
  | "ready-but-unlanded"
  // green + CLEAN, but the only proposal at this head is TERMINAL and HELD —
  // coord will not re-cut it. Split out of `ready-but-unlanded` (which keeps
  // the no-proposal stall); the move, author's or operator's, is named in
  // `blocking_summary`. Plan
  // `2026-10-08-ready-but-unlanded-token-carries-a-terminal-proposal-into-the-idle-unserved-alarm`.
  | "terminal-proposal-held"
  // repo cannot be cloned by coord (deleted/renamed or GitHub App access
  // revoked) — not fixable by a rebase or reevaluate.
  | "repo-unreachable"
  // coord's own merge predicate is holding the PR for a reason with no more
  // specific token. Deliberately the RESIDUE bucket: `main-red`,
  // `has-blocking-label`, `dry-run-mode`, `has-cross-repo-dependency` and any
  // future non-specific predicate block all land here, with the specific code
  // named in `blocking_summary`.
  | "predicate-blocked"
  // the PR targets a branch coord does not land on; the author retargets it.
  // A healthy stack in a repository coord hosts itself gets this token too,
  // with `rebase_block: stacked_on_open_parent`.
  | "base-not-default"
  // a `coord:stacked-on=` / `coord:downstream-of=` edge names an upstream PR
  // that is CLOSED and did not land, so the edge can never clear on its own.
  // coord's own `BlockReason::DependencyUpstreamClosed` wire code, given its
  // own token (out of `predicate-blocked`) by qontinui-coord#2819: the move is
  // the author's — re-anchor the label onto the successor, or remove it.
  | "dependency-upstream-closed"
  // coord LANDED this PR at its CURRENT head and GitHub still shows it open —
  // the phantom-open ff-land window, keyed on coord's `land_stamp ==
  // current_head`. Not a block and not a stall: the work is on the base branch
  // already. Plan
  // `2026-09-14-coord-phantom-open-close-uses-owner-blind-installation-token`
  // Phase 5.
  | "landed-open"
  | "unknown";

/**
 * Per-PR deploy classification coord computes for recently-merged PRs
 * (answering "has my PR deployed yet?"). Kebab-case on the wire. Only
 * populated for merged rows (returned when `include_merged` is set); `null`/
 * absent for open/draft rows.
 */
export type PrDeployState =
  | "deployed"
  | "in-flight"
  | "stale"
  | "rolled-back"
  | "unknown";

/**
 * One open PR fleet-wide, enriched by coord. Passthrough through the web
 * proxy — coord owns `merge_status` + `blocking_summary`; the web side renames
 * nothing. Keep in sync with coord's PrRow emitter (snake_case on the wire).
 */
export interface PrRow {
  repo: string; // "owner/name"
  pr_number: number;
  branch: string;
  base_branch: string;
  head_sha: string;
  pr_state: string; // "open" | "draft"
  mergeable: boolean | null;
  merge_state_status: string | null; // "CLEAN" | "DIRTY" | "BEHIND" | "BLOCKED" | "UNKNOWN" | ...
  review_decision: string | null; // "REVIEW_REQUIRED" | "APPROVED" | ...
  required_checks_satisfied: boolean | null;
  last_refreshed_at: string | null; // ISO
  last_predicate_eval_at: string | null; // ISO
  ci_lifecycle: string | null; // "complete" | "pending" | null
  ci_conclusion: string | null; // "success" | "failure" | null
  // Named check contexts on the head sha. OPTIONAL: coord omits them when
  // empty AND older coord deploys don't send them at all — consumers must
  // tolerate absence and fall back to ci_lifecycle/ci_conclusion.
  failing_contexts?: string[]; // completed non-passing check-run names
  pending_contexts?: string[]; // still-running check-run names
  correlation_id: string | null;
  merge_status: PrMergeStatus;
  blocking_summary: string;
  // What stands in the way of a rebase land; absent = coord did not compute it.
  rebase_block?: string | null;
  // Only on `behind-base` / `ci-failed-stale-base` rows; an ABSENT key is an
  // older coord and reads UNKNOWN. See `prMergeStatus.readBehindFreshen`.
  freshen?: PrFreshen | null;
  escalation_alert_id: number | null;
  proposal_status: string | null;
  proposal_age_secs: number | null;
  // ---- Merged-PR enrichment (only present when include_merged is set) ----
  // Absent/null on open & draft rows.
  merged_at?: string | null; // ISO — when the PR merged
  merge_commit_sha?: string | null; // the merge/squash commit on base
  deploy_state?: PrDeployState | null; // "has it deployed yet?"
  deploy_lag_secs?: number | null; // deploy lag in seconds (in-flight context)
  deployed_surface?: string | null; // e.g. "ecs" | "vercel"
  // ---- coord hold (plan 2026-10-04-coord-pr-hold-without-github-drafts) ----
  // `null` = read and not held; an ABSENT key = UNKNOWN (an older coord);
  // `hold_unknown: true` = coord's hold read failed. See `prHold.ts`.
  hold?: PrHold | null;
  hold_unknown?: boolean;
}

export interface PrListResponse {
  prs: PrRow[];
  total: number;
  /**
   * Present (set by the web proxy) when coord was unreachable/degraded and the
   * envelope is empty as a result — the page surfaces it as a banner rather
   * than showing a misleading "0 PRs". Absent on a healthy fetch.
   */
  coord_error?: string;
}

// ---- Gate-doctor sweep ---------------------------------------------------

/**
 * One gate the `land_backfill` sweep examined. Mirrors coord's
 * `BackfillEntry` (`qontinui-coord/src/gate_doctor.rs`) verbatim (snake_case):
 * `gate_id` is a UUID string, `pr_number` an i32 (always present — coord does
 * not null it), `action` is `"backfilled"` (cleared) or `"left_failed"`.
 */
export interface BackfillEntry {
  gate_id: string;
  repo: string;
  pr_number: number;
  action: string;
}

/**
 * The `land_backfill` gate-doctor sweep report — coord's `BackfillReport`
 * (`qontinui-coord/src/gate_doctor.rs`) passed through the web proxy verbatim
 * (snake_case). `dry_run` echoes the request; the counts are over all `failed`
 * `pr_merged`-on-coord gates examined; `entries` carries the per-gate detail.
 */
export interface BackfillReport {
  dry_run: boolean;
  examined: number;
  backfilled: number;
  left_failed: number;
  entries: BackfillEntry[];
}

// ---- Top-level envelope --------------------------------------------------

export interface DevOverview {
  generated_at: string;
  gates: GateOverviewRow[];
  counts: GateCounts;
  rollouts: RolloutOverview;
  /**
   * Present (set by the web proxy) when coord was unreachable/degraded — the
   * page surfaces it. Absent on a healthy fetch. When `coord_reconnecting` is
   * also set this is the stale-while-revalidate path (data IS present, served
   * from the last-known-good cache); when it's set WITHOUT
   * `coord_reconnecting` it's a cold-start outage (empty envelope, hard
   * banner).
   */
  coord_error?: string;
  /**
   * The proxy status the coord-down envelope replaced: 502 (coord not
   * reachable), 503 (unavailable) or 504 (coord timed out). Set beside
   * `coord_error`; `null` or absent when the backend did not say (an older
   * backend), which is UNKNOWN, never "not a timeout".
   */
  coord_error_status?: number | null;
  /**
   * Stale-while-revalidate marker (set by the web proxy on a coord-down read
   * when it still held a recent successful envelope for this view). The
   * `gates`/`counts`/`rollouts` carried here are the last-known-good data; the
   * page renders a subtle "reconnecting" hint over them and auto-recovers,
   * rather than blanking to the hard "unavailable" banner. Absent on a healthy
   * fetch and on a cold-start outage.
   */
  coord_reconnecting?: boolean;
  /** ISO-8601 wall-clock when the stale/reconnecting degrade was served. */
  stale_since?: string;
  /**
   * ISO-8601 `generated_at` of the last-known-good data being served while
   * reconnecting — drives the "showing data from Ns ago" staleness hint (the
   * auto-poll keeps succeeding with stale data, so the plain "updated Xs ago"
   * stamp would otherwise reset to "just now" and hide the staleness).
   */
  last_good_generated_at?: string;
  // ---- Paging and filter echoes (coord's keyset read) ----------------------
  //
  // Every key below is OPTIONAL: a coord that predates the paged read sends
  // none of them, and the web proxy's coord-down envelope (`_empty_overview`)
  // carries none either. ABSENT IS UNKNOWN — never "complete" and never 0. The
  // page decides whether a filter or a cursor was honoured from
  // `filters_applied` and `cursor_applied`, never from the presence of the
  // paging keys alone (plan 2026-12-02-coord-gates-page-cannot-reach-gates-
  // older-than-its-newest-200, Version skew).
  /** Rows in this page (the codec's `count`). */
  count?: number;
  /** The `limit` coord applied. */
  limit?: number;
  /** Rows shown in this page. */
  shown?: number;
  /** Exact total only for an exact bound; `null` on every shape of this door. */
  total?: number | null;
  /** Whether more rows match than this page shows; `null` when unknown. */
  truncated?: boolean | null;
  /** `at_least` | `complete` | `exact` | … (the shared bounded-read contract). */
  bound_kind?: string;
  /** The cursor for the next page of the SAME query; `null` on the last page. */
  next_cursor?: string | null;
  /** False when the read could not be served at all. */
  available?: boolean;
  /** How to enumerate a read that is not pageable (e.g. `verdict=<v>`). */
  enumerate_via?: string | null;
  /** Exact count under the same filters, without the cursor. `null` when
   *  coord's count statement failed (the page and the echoes are still good):
   *  an UNKNOWN count, never 0 and never version skew. */
  matching_total?: number | null;
  /** The filters coord APPLIED (null = absent). */
  filters_applied?: DevOverviewFiltersApplied;
  /** True when a `cursor` was received and this page starts after it. */
  cursor_applied?: boolean;
}

/** The filters coord echoes as APPLIED on a paged dev-overview read. */
export interface DevOverviewFiltersApplied {
  verdict?: GateVerdict | null;
  audience?: "operator" | "agent" | null;
  predicate_kind?: string | null;
  muted?: boolean | null;
  q?: string | null;
  gate_id?: string | null;
  archived_excluded?: boolean | null;
  would_reap?: boolean | null;
}

/** Options for {@link AdminDevService.getOverview}. */
export interface DevOverviewQuery {
  refresh?: boolean;
  verdict?: GateVerdict;
  limit?: number;
  includeArchived?: boolean;
  wouldReap?: boolean;
  /** The `next_cursor` of a previous answer of the SAME query. */
  cursor?: string;
  /** A full gate id or a hex prefix (8+ digits); ignores every other filter. */
  gateId?: string;
  /** Server-side search text. */
  q?: string;
  audience?: "operator" | "agent";
  predicateKind?: string;
  /** true = muted only, false = unmuted only; undefined = both. */
  muted?: boolean;
  /** Aborts the request (a newer filter generation pre-empts an old read). */
  signal?: AbortSignal;
}

class AdminDevService {
  /**
   * Fetch the gates + rollout overview from coord (via the web proxy).
   * Throws on a non-2xx response (`httpClient.get` rejects with an Error
   * whose message embeds the status — parse with the page-side helpers).
   *
   * `opts.refresh` passes `?refresh=1` to bypass the backend's ~30s TTL
   * cache (the manual Refresh button passes it; auto-poll does not, so the
   * poll benefits from the cache). `opts.verdict` filters server-side;
   * `opts.limit` caps the page (coord orders OPEN-first either way).
   * `opts.includeArchived` includes reaper-archived gates in the page
   * (default: live gates only). `opts.wouldReap` restricts to the Tier-4
   * SHADOW would-reap set (shadow_reap_signal IS NOT NULL).
   *
   * `opts.cursor` continues a paged read (send the previous answer's
   * `next_cursor` with the SAME filters); `opts.gateId` reads one gate by id
   * or id prefix whatever the other filters; `opts.q`, `opts.audience`,
   * `opts.predicateKind` and `opts.muted` filter server-side. Whether coord
   * applied each is in the answer's `filters_applied` / `cursor_applied`.
   */
  async getOverview(opts?: DevOverviewQuery): Promise<DevOverview> {
    const p = new URLSearchParams();
    if (opts?.refresh) p.set("refresh", "1");
    if (opts?.verdict) p.set("verdict", opts.verdict);
    if (opts?.limit) p.set("limit", String(opts.limit));
    if (opts?.includeArchived) p.set("include_archived", "1");
    if (opts?.wouldReap) p.set("would_reap", "1");
    if (opts?.cursor) p.set("cursor", opts.cursor);
    if (opts?.gateId) p.set("gate_id", opts.gateId);
    if (opts?.q) p.set("q", opts.q);
    if (opts?.audience) p.set("audience", opts.audience);
    if (opts?.predicateKind) p.set("predicate_kind", opts.predicateKind);
    if (opts?.muted !== undefined)
      p.set("muted", opts.muted ? "true" : "false");
    const qs = p.toString();
    const url = `${API}/overview${qs ? `?${qs}` : ""}`;
    return opts?.signal
      ? httpClient.get<DevOverview>(url, { signal: opts.signal })
      : httpClient.get<DevOverview>(url);
  }

  /**
   * Fetch every open PR fleet-wide with its CI/merge classification from coord
   * (via the web proxy `GET /api/v1/admin-dev/prs` → coord `GET /pr-merge/prs`).
   * Throws on a non-2xx response. `opts.refresh` passes `?refresh=1` to bypass
   * any backend TTL cache (the manual Refresh button passes it; auto-poll does
   * not).
   *
   * `opts.includeMerged` (hours, e.g. 24) passes `include_merged=<hours>` so
   * coord additionally returns PRs merged within that window, each carrying the
   * deploy-state enrichment (`deploy_state`, `deploy_lag_secs`,
   * `deployed_surface`, `merged_at`, `merge_commit_sha`). Omitted/0 → open +
   * draft only (unchanged behavior).
   */
  async getPrs(opts?: {
    refresh?: boolean;
    includeMerged?: number;
  }): Promise<PrListResponse> {
    const p = new URLSearchParams();
    if (opts?.refresh) p.set("refresh", "1");
    if (opts?.includeMerged && opts.includeMerged > 0)
      p.set("include_merged", String(opts.includeMerged));
    const qs = p.toString();
    return httpClient.get<PrListResponse>(`${API}/prs${qs ? `?${qs}` : ""}`);
  }

  /**
   * Fire coord's `land_backfill` gate-doctor sweep (via the web proxy
   * `POST /api/v1/admin-dev/gates/doctor/sweep` → coord
   * `POST /coord/gates/doctor/sweep`). Operator-only: the web route is
   * `require_admin` and forwards the operator's Cognito bearer so coord's
   * admin-role router authorizes on the operator's real identity.
   *
   * Dry-run-first is the guardrail: `dryRun: true` reports what would clear
   * without mutating; `dryRun: false` is the explicit live mutation.
   * Throws on a non-2xx response (`httpClient.post` rejects with an Error whose
   * message embeds the status + coord's response text) so the caller can
   * surface coord's error verbatim — a 403 means the bearer wasn't
   * forwarded/accepted; do NOT swallow it.
   */
  async runGateDoctorSweep({
    dryRun,
    mode = "land_backfill",
  }: {
    dryRun: boolean;
    mode?: string;
  }): Promise<BackfillReport> {
    return httpClient.post<BackfillReport>(`${API}/gates/doctor/sweep`, {
      dry_run: dryRun,
      mode,
    });
  }
}

export const adminDevService = new AdminDevService();

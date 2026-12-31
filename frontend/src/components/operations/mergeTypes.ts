import type { PrHold } from "./prHold";

// ============================================================================
// Merge-train wire types
// ============================================================================
//
// Mirrors the coord `GET /merge/queue` and `GET /merge/:id` response shapes
// defined in `qontinui-coord/src/merge.rs`. The web backend's
// `/api/v1/operations/merge/{queue,:id}` endpoints proxy these
// pass-through.

export type ProposalStatus =
  | "queued"
  | "dry-rebasing"
  | "awaiting-ci"
  | "landing"
  | "merged"
  | "conflict"
  | "blocked-by-overlap"
  | "cancelled"
  // Wave-6 speculative pipelining: candidate CI is running on a SPECULATIVE
  // tip stacked on an unlanded predecessor (`coord.speculative_chains`).
  | "speculative-ci"
  // `COORD_MERGE_DRY_LAND=1` — the scheduler completed every phase but parked
  // instead of pushing. Terminal, and NOT a landing.
  | "shadow-landed";

export interface RepoDetail {
  repo: string;
  branch: string;
  head_sha: string;
  rebase_result?: unknown;
  ci_run_url?: string | null;
  overlap_paths?: string[] | null;
}

export interface ProposalDetail {
  proposal_id: string;
  agent_id: string;
  status: ProposalStatus;
  description?: string | null;
  requires_clean_ci: boolean;
  error?: string | null;
  created_at: string;
  updated_at: string;
  cancelled_at?: string | null;
  merged_at?: string | null;
  repos: RepoDetail[];
  /**
   * Number of times the leader-takeover recovery sweep blind-requeued this
   * proposal (coord PR #423, plan
   * `2026-06-07-merge-scheduler-takeover-requeue-starvation`). The durable
   * starvation signal: 0 = never churned; a rising value means takeover churn
   * is starving the proposal. Older coord deploys omit it — treat as 0.
   */
  requeue_count?: number;
  /**
   * Why the train passes over this attempt for now. Coord's values on a
   * `queued` row: `conflicting-head` and `draft` (skipped), `stack-member` and
   * `stack-blocked` (waits for a stacked change); on a `blocked-by-overlap`
   * row `file-overlap` and `parked-behind-in-flight-candidate`. Null or absent
   * = coord named no reason. Read through `trainAttempt.ts`.
   */
  park_reason?: string | null;
}

export interface QueueResponse {
  proposals: ProposalDetail[];
}

// ============================================================================
// PR Merge Orchestrator Phase 1 D1.6 + D1.7 — PR Outer State wire types.
//
// Mirrors coord's `GET /pr-merge/prs` response (see
// `qontinui-coord/src/pr_merge.rs::PrRow` / `PrListResponse`). Joined to
// per-(repo, head_sha) lifecycle from `coord.pr_check_runs`. The
// MergePipeline hero joins this with the `coord.merge_proposals` stream so
// an operator sees BOTH the outer PR state (mergeable, mergeStateStatus,
// reviewDecision) AND the inner proposal lifecycle (queued ->
// dry-rebasing -> ... -> merged) as ONE row per PR.
// ============================================================================

/** GitHub's PR-level merge state status -- values per the GraphQL enum. */
export type MergeStateStatus =
  | "CLEAN"
  | "DIRTY"
  | "UNSTABLE"
  | "BLOCKED"
  | "BEHIND"
  | "UNKNOWN"
  | "DRAFT"
  | string; // tolerate future enum additions

/** GitHub's reviewDecision enum (or null when no reviews required). */
export type ReviewDecision =
  | "APPROVED"
  | "REVIEW_REQUIRED"
  | "CHANGES_REQUESTED"
  | string;

/**
 * Whether coord will bring a BEHIND branch current, as coord read it. Plan
 * `2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act`, D1.
 */
export type FreshenState =
  | "eligible"
  | "in_progress"
  | "ineligible"
  | "exhausted"
  | "suppressed"
  | "disabled"
  | "unknown";

export interface PrFreshen {
  state: FreshenState;
  /** `null` when coord could not read its own attempt record. */
  attempts: number | null;
  max_attempts: number;
  last_attempt_at: string | null;
  /** Why coord refused, e.g. `ineligible:distance_arm_not_shipped`. */
  skip: string | null;
  /** Coord's one human clause. */
  reason: string;
}

export interface PrRow {
  repo: string;
  pr_number: number;
  branch: string;
  base_branch: string;
  head_sha: string;
  pr_state: "open" | "draft" | "closed" | "merged" | string;
  mergeable: boolean | null;
  merge_state_status: MergeStateStatus | null;
  review_decision: ReviewDecision | null;
  required_checks_satisfied: boolean | null;
  last_refreshed_at: string | null;
  last_predicate_eval_at: string | null;
  /** "pending" | "complete" -- matches pr_state::compute_lifecycle_and_conclusion. */
  ci_lifecycle: "pending" | "complete" | string | null;
  /** "success" | "failure" | null. */
  ci_conclusion: "success" | "failure" | string | null;
  /**
   * Names of COMPLETED non-passing check runs on the head sha (e.g.
   * `["security", "test (windows)"]`). Optional: omitted when empty AND
   * absent entirely on older coord deploys — every consumer must tolerate
   * absence and fall back to the aggregate `ci_lifecycle`/`ci_conclusion`.
   */
  failing_contexts?: string[];
  /**
   * Names of still-RUNNING check runs on the head sha. Same optionality
   * contract as `failing_contexts`.
   */
  pending_contexts?: string[];
  correlation_id: string | null;
  /**
   * Typed "why isn't this merging" classification (kebab-case), computed by
   * coord's `classify_merge_status`. See {@link MergeStatusToken}.
   *
   * OPTIONAL by contract: coord only began emitting it on 2026-06-18
   * (`pr_merge: classify merge_status + blocking_summary on GET
   * /pr-merge/prs`), so a coord deploy predating that omits the field
   * entirely. Consumers MUST treat absence as "no verdict available" and fall
   * back to the raw signals (`ci_conclusion`, `merge_state_status`, …) rather
   * than rendering a wrong reason.
   */
  merge_status?: MergeStatusToken | string;
  /** Short human one-liner explaining {@link PrRow.merge_status}. Same
   *  optionality contract. */
  blocking_summary?: string;
  /**
   * The code of the merge rule that holds this PR, e.g. `main-red`; `"none"`
   * when coord evaluated it and nothing blocks. ABSENT = coord did not
   * evaluate or compute it, or its verdict is too old to serve. Worded by
   * `blockReasonWords.ts`.
   */
  block_reason_code?: string | null;
  /**
   * What stands in the way of a rebase land (snake_case), e.g.
   * `stacked_on_open_parent`; `"none"` when nothing does, ABSENT = not
   * computed.
   */
  rebase_block?: string | null;
  /**
   * Served only on rows whose `merge_status` is `behind-base` or
   * `ci-failed-stale-base`. ABSENT on an older coord, which reads as UNKNOWN,
   * never as `eligible`. Rendered through `readBehindFreshen`.
   */
  freshen?: PrFreshen | null;
  /**
   * Status of the latest non-cancelled `merge_proposal` linked to this PR via
   * `coord.merge_proposal_repos (repo, head_sha)`. Same optionality contract;
   * also absent whenever no proposal was ever cut at this head.
   */
  proposal_status?: ProposalStatus | string | null;
  /** Age in seconds of that latest proposal, at coord's query time. */
  proposal_age_secs?: number | null;
  /**
   * Seconds this PR has been stuck in conflict on its CURRENT head — coord's
   * strand clock (`MIN(created_at)` over the head's `conflict` proposals).
   *
   * NOT interchangeable with a proposal age: coord re-proposes a conflicting PR
   * indefinitely, so the latest proposal is always minutes old and reports
   * minutes for a PR stranded for weeks. This is the only field that can tell
   * a fresh conflict from a strand.
   *
   * Optional: absent on coord deploys predating the projection, and absent on
   * any PR with no conflict proposals on its head. Consumers MUST treat absence
   * as "no evidence" and never as "not stranded".
   */
  conflict_age_secs?: number | null;
  /**
   * Seconds since coord last observed GitHub activity on this PR — the
   * universal staleness clock (coord-side floor over `coord.pr_events`
   * ingest/review rows, so a comment or review resets it; coord-authored
   * notices do not).
   *
   * Optional: absent on coord deploys predating the projection, and absent on
   * any PR with no recorded events (activity predating coord's webhook
   * subscription, or lost webhooks). Consumers MUST treat absence as "no
   * evidence" — never as fresh, and never as stale.
   */
  last_activity_secs?: number | null;
  /**
   * RFC3339 time the PR was OPENED on GitHub — the "time submitted" a PR list
   * is ordered by. GitHub's own `created_at`, not the time coord first saw the
   * PR, and unlike `last_refreshed_at` it never moves.
   *
   * Optional: absent on coord deploys predating the projection, and absent on
   * any PR with no `ingest` event carrying it (webhooks predating the payload
   * key, or never received). Consumers MUST treat absence as "unknown" — never
   * as "just opened", which would rank a decades-old PR first.
   */
  opened_at?: string | null;
  // ---- Recently-merged enrichment ------------------------------------------
  // Present only on the rows coord appends for `?include_merged=<hours>`
  // (`query_recently_merged_prs`). Every field is optional: a coord deploy
  // that predates the merged-row projection omits them entirely, and the
  // merged tab must degrade to "merge time unknown" rather than break.
  /** RFC3339 time the PR landed on its base branch (`repo_branches.merged_at`). */
  merged_at?: string | null;
  /** The commit that actually landed. Non-null is coord's land-path-independent
   *  "this PR merged" signal — a coord ff-land closes the PR with merged=false. */
  merge_commit_sha?: string | null;
  /**
   * How the PR closed (`repo_branches.close_cause`). `commits_landed_via_other_pr`
   * is a coord rebase fast-forward land — GitHub shows the PR **Closed, not
   * Merged**, though its commits are on the base branch; `merged` is a normal
   * GitHub merge. Lets the detail view explain the closed-not-merged appearance
   * instead of guessing from pr_state (coord stamps that `merged` for both).
   * Absent on coord deploys predating the projection — treat absence as
   * "unknown", never assert the ff-land caveat without it.
   */
  close_cause?: string | null;
  /** kebab-case deploy state ("has my merged PR deployed yet?"). */
  deploy_state?: string | null;
  /**
   * coord hold (plan `2026-10-04-coord-pr-hold-without-github-drafts`). `null`
   * = read and not held; an ABSENT key = UNKNOWN (an older coord);
   * `hold_unknown: true` = coord's hold read failed. See `prHold.ts`.
   */
  hold?: PrHold | null;
  hold_unknown?: boolean;
  /**
   * coord's server-side next step for this PR (plan
   * `2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack`, D1).
   * ABSENT on a coord build predating it: absence is UNKNOWN, and the page
   * falls back to its own `prPipeline` derivation — never to "no action".
   * Read it through `parseNextStep` (`nextStepStatus.ts`), which also drops a
   * malformed object rather than rendering half of one.
   */
  next_step?: NextStep;
}

// ----------------------------------------------------------------------------
// coord's `next_step` (D1) and `GET /pr-merge/plan-of-attack` (D2).
//
// Mirrors of coord's `pr_merge::next_step` wire shapes across a repo boundary,
// so nothing compiles them against their source. Every union is widened with
// `string`: coord may add a variant before this file knows it, and a renderer
// must floor an unknown value at "we do not know" (`attentionOf`), not crash.
// ----------------------------------------------------------------------------

/** What happens next to a PR (D1 `next_step.action`). */
export type NextStepAction =
  | "close_superseded"
  | "park_superseded"
  | "park_draft"
  | "retarget"
  | "hold"
  | "escalate_review"
  | "land_in_train"
  | "wait_ci"
  | "freshen"
  | "wait_dependency"
  | "resolve_conflict"
  | "rebase_stale_base"
  | "fix_red"
  | "rerun_infra"
  | "refresh_verdict"
  | "diagnose";

/** Who does it (D1 `next_step.actor`). */
export type NextStepActor =
  | "coord_train"
  | "coord"
  | "agent_session"
  | "operator"
  | "author"
  | "ci"
  | "nobody";

/** What kind of session the step needs (D1 `next_step.session_kind`). */
export type NextStepSessionKind =
  | "fix-red"
  | "resolve-conflict"
  | "resolve-conflict-then-fix"
  | "repoint"
  | "escalate-review"
  | "diagnose";

/** How the step was decided (D1 `next_step.evidence`). */
export type NextStepEvidence = "fresh" | "last_known_same_head" | "unknown";

/** A session holding the PR. `null` on the wire = read, and nobody holds it. */
export interface NextStepOwnerSession {
  session_id: string;
  since?: string | null;
  via?: "pr_fix_claim" | "continuation" | "intent" | string;
}

/** coord could not read who holds the PR — UNKNOWN, never "nobody". */
export interface NextStepOwnerUnknown {
  unknown: true;
}

export interface NextStepAttempts {
  count: number;
  last_at?: string | null;
  scope?: "head" | "chain" | string;
}

export interface NextStepFailureSignature {
  key: string;
  checks: string[];
  cluster_size?: number | null;
  red_on_default_branch?: boolean | null;
}

export interface NextStepBlocker {
  kind:
    | "pr"
    | "check_cluster"
    | "fleet_halt"
    | "default_branch_red"
    | "operator"
    | string;
  ref?: string | null;
}

export interface NextStepEta {
  queue_position?: number | null;
  queue_depth?: number | null;
  expected_land_at?: string | null;
  basis?: string | null;
}

export interface NextStepPriority {
  rank?: number | null;
  score?: number | null;
  factors?: Record<string, unknown> | null;
}

/** D1 — one PR's next step, derived once, server-side, by coord. */
export interface NextStep {
  action: NextStepAction | string;
  actor: NextStepActor | string;
  session_kind?: NextStepSessionKind | string | null;
  skill?: string | null;
  reason_code?: string | null;
  summary?: string | null;
  evidence?: NextStepEvidence | string | null;
  evidence_age_secs?: number | null;
  owner_session?: NextStepOwnerSession | NextStepOwnerUnknown | null;
  attempts?: NextStepAttempts | null;
  failure_signature?: NextStepFailureSignature | null;
  blocked_by?: NextStepBlocker[] | null;
  unblocks?: string[] | null;
  eta?: NextStepEta | null;
  priority?: NextStepPriority | null;
}

/** D2 — a condition that stops work across the fleet, not one PR. */
export interface PlanOfAttackFleetBlocker {
  kind: "repair_dispatch_halted" | "verdicts_stale" | string;
  reason?: string | null;
  affected_prs?: number | null;
  remedy?: string | null;
}

/**
 * A PR reference inside a work item. D2 leaves the element shape of
 * `prs: [...]` open, so a reader accepts the `owner/repo#n` string D1 uses
 * for `unblocks`, or an object naming the repo and number.
 */
export type PlanOfAttackPrRef =
  | string
  | { repo: string; pr_number?: number; pr?: number; number?: number };

/** D2 — one ranked unit of work: a shared-cause cluster or a single PR. */
export interface PlanOfAttackWorkItem {
  rank: number;
  kind: "check_cluster" | "pr" | string;
  repo?: string | null;
  signature?: NextStepFailureSignature | null;
  prs?: PlanOfAttackPrRef[] | null;
  pr?: string | null;
  next_step?: NextStep | null;
  session_kind?: NextStepSessionKind | string | null;
  why?: string | null;
}

/** D2 — `GET /pr-merge/plan-of-attack`, the tenant-wide ranked work list. */
export interface PlanOfAttack {
  generated_at?: string | null;
  fleet_blockers?: PlanOfAttackFleetBlocker[] | null;
  work_items?: PlanOfAttackWorkItem[] | null;
  /** Items whose `owner_session` is live — kept, so nobody double-assigns. */
  claimed?: PlanOfAttackWorkItem[] | null;
  no_action?: Record<string, number> | null;
  counts_by_action?: Record<string, number> | null;
}

export interface PrListResponse {
  prs: PrRow[];
  total: number;
  /**
   * How many PRs landed inside the `?merged_count_hours=` window — the count
   * alone, without the expensive per-PR deploy classification `include_merged`
   * pays for. Absent when we didn't ask, and also when coord's count failed or
   * the deploy predates the param: absent means UNKNOWN, never zero.
   */
  merged_recent_count?: number | null;
}

/**
 * coord's `classify_merge_status` verdict tokens, in the classifier's own
 * precedence order (first match wins). Kept as a union for exhaustive
 * rendering, but every consumer must tolerate an unknown string — coord may
 * add a token before the frontend knows about it.
 */
export type MergeStatusToken =
  | "draft"
  | "ci-failed"
  /** Coord's merge predicate holds the PR for a rule that has no token of its
   *  own; `block_reason_code` names it. */
  | "predicate-blocked"
  /** The PR targets a branch coord does not land on. */
  | "base-not-default"
  /** CI is red, but `main` has moved past the PR's CI base, so the red may be
   *  main's fault rather than the PR's. Emitted from the predicate code
   *  `ci-not-green-stale-base`, ABOVE plain `ci-failed`. Not author work:
   *  coord's own stale-base freshen MAY update the branch and re-run CI;
   *  whether it will is the row's served `freshen` block (it refuses a
   *  distance-only stale base outright), read through `readBehindFreshen`, and
   *  an absent block is an UNKNOWN wait, never a promise. Plan
   *  `2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act`.
   *  Plan `2026-09-05-a-red-pr-is-classified-before-coord-looks-at-behind-so-a-stale-base-is-never-refreshed`. */
  | "ci-failed-stale-base"
  /** Added by qontinui-coord#2723 (not yet emitted by coord main — mapped here
   *  ahead of it): CI is red and EVERY failing check run at the head failed on
   *  a self-hosted runner with zero failed steps — an infrastructure failure,
   *  proven by coord's per-job classifier. Not the author's code and not a
   *  code fix: the remedy is re-running the failed jobs once the runner is
   *  healthy, an infra/operator-side action (coord's own bounded re-run reflex
   *  is a deferred phase). Plan
   *  `2026-09-21-coord-already-classifies-an-infra-killed-ci-run-but-the-merge-classifier-never-reads-it`. */
  | "ci-failed-infra-kill"
  | "ci-pending"
  | "conflicts"
  | "behind-base"
  | "review-required"
  /** A REQUIRED status context is unsatisfied on this head — a CI-dimension
   *  block with no reviewer in it. Split out of `review-required`, which used
   *  to cover both causes and so named a human that was never coming. The
   *  string is coord's own `BlockReason::RequiredChecksMissing` wire code, so
   *  the verdict surface and this one tell ONE story about a PR. */
  | "required-checks-missing"
  | "blast-radius-block"
  /** A `coord:stacked-on=` / `coord:downstream-of=` edge names an upstream PR
   *  that is CLOSED and did not land — an edge that can never clear on its
   *  own. coord's `BlockReason::DependencyUpstreamClosed` wire code, emitted
   *  from the predicate-token arm (ahead of every ready/queued arm) and given
   *  its own token by qontinui-coord#2819 so it stops reading as an ordinary
   *  cross-repo wait. The move is the author's: re-anchor the label onto the
   *  successor PR, or remove it if the upstream's content already landed. */
  | "dependency-upstream-closed"
  | "ready"
  | "queued"
  /** coord cannot clone the repo (deleted/renamed, or the GitHub App's access
   *  was revoked). Emitted since the 2026-07-16 unclonable-proposal work; this
   *  union silently lacked it for over a month and no build ever broke, which
   *  is why consumers carry a runtime fallback and not just this type. */
  | "repo-unreachable"
  /** Green + CLEAN + open, but no fresh proposal — the orchestrator is
   *  stalled. The single highest-signal token for "why the pause". */
  | "ready-but-unlanded"
  /** Green + CLEAN + open, and the train's only proposal at this head is
   *  TERMINAL and HELD — coord will not re-cut it (already-landed,
   *  merge-resolution-discarded, reap-hardcap, superseded-empty candidate,
   *  merged, plain cancelled). Split out of `ready-but-unlanded`, which keeps
   *  the no-proposal half (a genuine orchestrator stall) and every terminal
   *  coord re-cuts or re-probes itself (infra / transient errors, content and
   *  textual conflicts, shadow-landed). NOT a stall: coord diagnosed it, and the move —
   *  sometimes the author's, sometimes the operator's — is named in
   *  `blocking_summary`.
   *  Plan
   *  `2026-10-08-ready-but-unlanded-token-carries-a-terminal-proposal-into-the-idle-unserved-alarm`. */
  | "terminal-proposal-held"
  /** coord LANDED this PR at its CURRENT head and GitHub still shows it open —
   *  the phantom-open ff-land window, keyed on coord's `land_stamp ==
   *  current_head`. NOT a pause: the work is on the base branch already.
   *  coord emits it from `classify_merge_status`'s second arm, above every
   *  live-signal arm, because those signals froze at the moment before the
   *  land. Plan
   *  `2026-09-14-coord-phantom-open-close-uses-owner-blind-installation-token`
   *  Phase 5. */
  | "landed-open"
  | "unknown";

// ============================================================================
// Merge-train health — `GET /api/v1/operations/pr-merge/health`
//
// Mirrors coord's `GET /pr-merge/health` (`src/pr_merge/ops_routes.rs::
// assemble_health`). EVERY field is optional: the web proxy degrades a 404 /
// coord outage to `{}`, so the Train tab must render from an empty object.
// ============================================================================

/** The live `coord.leader_lease` row (scope `global`). */
export interface TrainLeader {
  holder_id?: string;
  fenced_token?: number;
  acquired_at?: string | null;
  heartbeat_at?: string | null;
  heartbeat_age_seconds?: number | null;
  /**
   * Heartbeat younger than the election TTL. `false` means leadership is
   * genuinely lapsing — which stalls EVERY repo at once, so it outranks any
   * per-repo reason. `null`/absent = coord could not compute it.
   */
  lease_fresh?: boolean | null;
}

/**
 * A PR coord judges ready (CLEAN + terminal-complete checks + required
 * satisfied + no blocking label) that is nonetheless unmerged.
 */
export interface ReadyUnmergedPr {
  repo: string;
  pr_number: number;
  /** Readiness-onset timestamp; `null` when no check row carried one. */
  ready_since?: string | null;
  /** Seconds since readiness onset. This is the pause clock PER PR. */
  age_seconds?: number | null;
  /** `status` of the latest proposal at this PR's CURRENT head (so it
   *  self-clears on force-push). Absent when none was ever cut. */
  latest_proposal_status?: string;
  /**
   * That proposal's `error` text — the WHY behind a green-but-unlanded PR.
   *
   * SECURITY: coord's `set_error` embeds the failing git command verbatim,
   * including the `https://x-access-token:<token>@github.com/...` clone URL.
   * NEVER render this raw — pass it through {@link redactSecrets} first.
   */
  latest_proposal_error?: string;
}

/**
 * Per-repo view of coord's **per-repo in-flight fairness cap**
 * (`COORD_MERGE_PER_REPO_CAP`, default 2).
 *
 * This cap is why "free slots + a green PR + nothing happening" is possible: a
 * repo already holding its cap in in-flight proposals is SKIPPED by the
 * dequeue even when a global slot is free. It was added by the 2026-07-04
 * awaiting-ci churn fix, after six qontinui-runner proposals held the whole
 * queue while other repos' green PRs starved.
 *
 * **The cap is per repo and not always the configured one.** coord's A2
 * candidate-CI distress term temporarily REDUCES one repo's cap while its
 * candidate CI keeps failing (floored at 1, never widening past the configured
 * value). Since coord #1550 the derived flags here are computed against that
 * narrowed cap, so {@link RepoSlotSaturation.narrowed_repo_cap} — not
 * {@link SlotSaturation.per_repo_cap} — is the threshold they were measured
 * against whenever it is present.
 */
export interface RepoSlotSaturation {
  repo: string;
  /** Proposals in `dry-rebasing` / `awaiting-ci` / `landing` for this repo. */
  in_flight: number;
  queued: number;
  /**
   * `in_flight >= the cap IN FORCE` — the dequeue skips this repo's next
   * proposal.
   *
   * Measured against {@link narrowed_repo_cap} when that is present and against
   * `per_repo_cap` otherwise. Rendering this flag beside `per_repo_cap`
   * unconditionally prints a self-contradicting pair ("at cap (1/2 in flight)")
   * for any narrowed repo — use {@link effectiveRepoCap}.
   */
  at_repo_cap: boolean;
  /**
   * How many of this repo's `queued` proposals the per-repo cap will skip on
   * the next tick: coord's `max(0, in_flight + queued - the cap IN FORCE)`.
   *
   * **Non-zero with `at_repo_cap === false` is the case the flag alone hides.**
   * `at_repo_cap` is scoped to the HEAD of this repo's queue — it answers "is
   * the next proposal skipped", not "is any proposal skipped". A repo whose
   * first proposal is admitted while three behind it wait on its own cap
   * reports `at_repo_cap: false` with `queued_blocked_by_cap: 3`, and reading
   * only the flag renders that repo as having nothing held by the cap at all.
   *
   * Absent on a coord deploy predating the field — coord always serializes it,
   * so absence is an old producer, never a zero.
   */
  queued_blocked_by_cap?: number;
  /**
   * The A2 candidate-CI distress cap in force for this repo, when coord has
   * narrowed it below `per_repo_cap`. Absent — the overwhelmingly common case —
   * means the configured cap applies unchanged.
   *
   * Never a copy of `per_repo_cap`: coord omits the key rather than emit a
   * value equal to the configured cap, so `narrowed_repo_cap != null` is by
   * itself proof that this repo is being held below its normal cap.
   */
  narrowed_repo_cap?: number | null;
  oldest_queued_wait_seconds?: number | null;
}

/**
 * Merge-slot saturation — "is the train paused because it has no room?".
 *
 * Every field is DB+env derived by coord, so it is identical from any replica.
 * `occupied` is a status count, NOT a reading of the leader's semaphore (the
 * two disagree briefly around each status transition) — do not present it as
 * one.
 */
export interface SlotSaturation {
  /** `COORD_MERGE_SLOTS` as configured. */
  configured_cap: number;
  /** The cap actually applied, whatever set it. Never 0. */
  effective_cap: number;
  dynamic: boolean;
  /**
   * Why `effective_cap` is that number: `static`, `clamped` (to the online CI
   * runners), `model` (from the free CI places), or one of the fallbacks to
   * the configured cap. Absent from an older coord.
   */
  cap_basis?: string | null;
  /** Coord's sentence for a fallback: what it means and what to do. */
  cap_basis_reason?: string | null;
  /** Online (idle+busy) CI runners; `null` when the cap is static. */
  online_ci_runners?: number | null;
  occupied: number;
  available: number;
  saturated: boolean;
  /**
   * `max(0, occupied - configured_cap)` — an INVARIANT TRIPWIRE coord documents
   * as having to read 0 forever.
   *
   * Compared by coord against `configured_cap`, NEVER `effective_cap`:
   * `occupied > effective_cap` is legitimate (the dynamic cap shrinks the
   * instant a CI runner drops out, and in-flight work is never preempted), but
   * the GLOBAL semaphore is built once and never resized, so more
   * permit-holding rows than `configured_cap` cannot exist. Non-zero means
   * coord's DB-derived count and the real semaphore have DIVERGED — the
   * 2026-08-25 defect, where `occupied: 4` against a ceiling of 3 sat on a
   * Prometheus gauge through three incidents and alerted nothing.
   *
   * Which is why the console must read it: without it the Slots stat renders
   * that impossible `4/3` as an ordinary ratio, and the surface repeats the
   * silence the gauge already kept.
   *
   * Optional HERE only because a coord predating the field omits it — coord
   * always serializes it, including 0, so absence is an old producer and never
   * an assertion that the invariant holds.
   */
  occupancy_over_cap?: number;
  queued_depth: number;
  /** Seconds the oldest queued proposal has waited for a slot. The number that
   *  separates a throughput ceiling from a healthy train at full rate. */
  oldest_queued_wait_seconds?: number | null;
  per_repo_cap: number;
  /**
   * True when coord computed this observation under ONE tenant, so the cap
   * fields describe that tenant's fleet rather than the whole control plane.
   *
   * `/pr-merge/health` always passes a tenant (`observe(state,
   * Some(tenant_id))`), so on this endpoint it is true against any coord that
   * sends it — which makes the scope claim the Slots stat used to hardcode
   * ("occupancy and cap are fleet-wide") wrong about the cap. `occupied` IS
   * fleet-wide in both scopes; `effective_cap` and `online_ci_runners` are the
   * TENANT's under a tenant scope. coord reads this same field in its own
   * `compute_headline` for exactly this reason.
   *
   * Optional HERE only because a coord predating the field omits it. Absence is
   * UNKNOWN scope, not a fleet-wide claim — so the copy hedges rather than
   * asserting either scope.
   */
  tenant_scoped?: boolean;
  repos?: RepoSlotSaturation[];
  repos_at_cap?: string[];
  /**
   * coord's own one-sentence interpretation, absent when there is no slot
   * pressure. Provided for non-dashboard consumers (the merge-train steward,
   * agents curling `/pr-merge/health`); this dashboard renders its own richer
   * banner from the structured fields and deliberately ignores it, so the two
   * can be worded for their different audiences.
   */
  headline?: string;
}

export interface TrainHealth {
  leader?: TrainLeader | null;
  /** Merge-slot saturation. `null`/absent on a coord deploy predating the
   *  observer, or when its read failed — never treat absence as "not
   *  saturated". */
  slots?: SlotSaturation | null;
  /** GREATEST(last proposal land, last observed MERGED transition). The
   *  fleet-wide pause clock. */
  last_merged_at?: string | null;
  /** Fleet-wide max `repo_branches.last_predicate_eval_at`. Advancing while
   *  `last_merged_at` is frozen = the train is suppressed, not idle. */
  last_predicate_eval_at?: string | null;
  /** False = coord has no GitHub app client, so stale `pr_state` is NEVER
   *  corrected and every verdict below is suspect. */
  hydration_enabled?: boolean;
  pr_state_stale_backlog?: number;
  reconcile_interval_seconds?: number;
  freshness_ttl_seconds?: number;
  ready_unmerged?: {
    count?: number;
    max_age_seconds?: number | null;
    prs?: ReadyUnmergedPr[];
  } | null;
  /** coord issue #776 — repos where merging is suppressed merge nothing while
   *  still evaluating, producing an otherwise silent freeze. LEGACY WIRE KEY:
   *  coord computes it from `merge_permitted()`, not from the deleted
   *  `rollout_state` tri-state, and kept the old name so a rename could not
   *  silently zero the detector. Rename both sides together or not at all. */
  dry_run?: {
    would_merge_blocked_by_dry_run?: number;
    repos?: string[];
  } | null;
  generated_at?: string;
}

/**
 * The shared response body of coord's two merge-enablement mutations —
 * `POST /pr-merge/merge-enabled` (pin/clear) and `POST /pr-merge/kill-switch`
 * (the emergency pause). They deliberately return the SAME shape, so a caller
 * reports the outcome identically whichever door it used.
 *
 * `previous_merge_enabled` / `merge_enabled` are the RESOLVED booleans before
 * and after the write; `null` means "not pinned at this scope" (inheriting).
 * `affected_repos` is every repo the write reaches — one entry for a repo
 * scope, the tenant's whole fleet for a tenant scope, which is what makes the
 * blast radius legible in the confirmation UI.
 */
export interface MergeEnabledResponse {
  scope: string;
  previous_merge_enabled: boolean | null;
  merge_enabled: boolean | null;
  affected_repos: string[];
}

/**
 * Strip credentials out of coord-authored error text before it reaches the DOM.
 *
 * coord's merge scheduler stores the failing git command verbatim in
 * `merge_proposals.error`, which means a clone failure persists a live
 * installation token:
 *
 *     git clone https://x-access-token:gho_XXXX@github.com/o/r.git -> … failed
 *
 * That string is served by BOTH `/merge/queue` (`error`) and `/pr-merge/health`
 * (`ready_unmerged[].latest_proposal_error`), so any surface rendering merge
 * errors leaks it to every operator with dashboard access — and into browser
 * history, screenshots, and bug reports. Verified present in live coord data
 * on 2026-07-25.
 *
 * This is a display-side mitigation only; the durable fix is coord redacting
 * before it writes the column (it already has a `redact_token` helper for the
 * git-door push path).
 */
export function redactSecrets(text: string): string;
export function redactSecrets(
  text: string | null | undefined
): string | null | undefined;
export function redactSecrets(
  text: string | null | undefined
): string | null | undefined {
  if (!text) return text;
  return (
    text
      // Userinfo in any URL, WITH a colon: https://user:secret@host
      .replace(
        /(https?:\/\/)[^/\s:@]+:[^/\s@]+@/gi,
        (_m, scheme: string) => `${scheme}***:***@`
      )
      // ...and WITHOUT one: https://<token>@host — the other standard git
      // credential URL form. Omitting it let any non-`gh*_`-prefixed token
      // (a 40-hex classic PAT, say) through untouched.
      .replace(
        /(https?:\/\/)[^/\s:@]+@/gi,
        (_m, scheme: string) => `${scheme}***@`
      )
      // Bare GitHub tokens (ghp_/gho_/ghu_/ghs_/ghr_ + github_pat_) anywhere
      // else in the text — e.g. an error that quotes a header, not a URL.
      .replace(/\bgh[pousr]_[A-Za-z0-9]{16,}/g, "gh*_***")
      .replace(/\bgithub_pat_[A-Za-z0-9_]{20,}/g, "github_pat_***")
      // Authorization headers. coord's git-door push path carries an agent JWT
      // via `git -c http.extraHeader='Authorization: Bearer …'`, and that whole
      // command lands in the error text verbatim.
      //
      // Each rule is ANCHORED to a credential-bearing shape. An unanchored
      // `(Bearer|Basic|token)\s+\S{12,}` mangles ordinary prose — coord emits
      // "token authentication failed for user bob" and "basic reachability
      // check failed", both of which became "*** " noise. This is redaction,
      // not truncation: the diagnostic text has to survive.
      .replace(
        /\b(Authorization\s*:\s*)(Bearer|Basic|token)(\s+)[A-Za-z0-9._~+/=-]{12,}/gi,
        "$1$2$3***"
      )
      // A bare `Bearer <credential>` — "Bearer" followed by a 20+ char opaque
      // blob is not a phrase that occurs in error prose.
      .replace(/\bBearer(\s+)[A-Za-z0-9._~+/=-]{20,}/g, "Bearer$1***")
      // `token=…`, `token: …`, `--token …` — flag/assignment shapes only.
      // Anchored on start-or-whitespace rather than `\b`: a leading `-` is a
      // non-word character, so `\b--token` never matches at all.
      .replace(
        /(^|[\s'"([])(--?token[=\s]+|token\s*[=:]\s*)[A-Za-z0-9._~+/=-]{12,}/gi,
        "$1$2***"
      )
  );
}

// ============================================================================
// Merge economics — CI-duration-aware severity inputs.
//
// Mirrors coord's `coord_query_merge_economics` read — `GET
// /pr-merge/economics` on coord (`crates/coord/src/routes.rs:4287`), proxied
// by the web backend at `/api/v1/operations/pr-merge/merge-economics`.
// Per-repo merge timing/throughput the fleet page uses to decide whether a
// merge conflict is "act now" (RED) or "resolve just-before-merge" (AMBER):
// long candidate-CI DAMPENS conflict urgency, a shallow (near-front) queue
// AMPLIFIES it. Plus the candidate-CI CHURN counters (plan
// 2026-07-27-coord-green-candidates-discarded-always-zero): how many merge
// candidates reached green and were then thrown away, which the health strip
// and the Train tab render as waste.
//
// EVERY field is optional. Older coord deploys can omit individual fields, and
// the counters are `Option<u64>` on coord — JSON `null` when coord could not
// measure them. Every consumer MUST treat an absent or null field as UNKNOWN:
// the severity inputs fall back to the hardcoded thresholds / repo-name hint
// in prPipeline.ts, and a null counter renders as unknown (`—` / "unknown"),
// NEVER as 0. An absent number on a page about waste reading as "no waste" is
// the exact failure mode the plan above documented. The page must render
// identically (just less precisely) with an empty `{}` economics map.
// ============================================================================

/** A repository's backlog against its limit, as coord decides it. */
export interface RepoIntake {
  /** `LAUNCH`, `HOLD` (over the limit) or `UNKNOWN`. */
  verdict: string;
  /** Coord's reason, when it could not count. */
  reason?: string | null;
  backlog_days?: number | null;
  open_nondraft_prs?: number | null;
  lands_per_day?: number | null;
  window_days?: number | null;
  max_days?: number | null;
  /** `pr_backlog`, or `lands_without_prs` where a backlog says nothing. */
  basis?: string | null;
}

export interface MergeEconomics {
  /**
   * p90 of the repo's merge-candidate CI duration, in SECONDS. When present,
   * `prPipeline` treats the repo as long-CI iff `p90 * 1000 >=
   * LONG_CI_THRESHOLD_MS`. Absent ⇒ fall back to the static repo-name hint.
   */
  candidate_ci_p90_secs?: number | null;
  /** Observed lands per hour for the repo (throughput). Advisory/informational. */
  land_rate_per_hour?: number | null;
  /**
   * Coord's suggested "this is stuck" threshold in SECONDS (derived from the
   * repo's own timing). When present, `derivePipelineHealth` uses it as the
   * red CI-wait threshold (amber at half); absent ⇒ CI_WAIT_{AMBER,RED}_MS.
   */
  suggested_stuck_threshold_secs?: number | null;
  /**
   * How coord arrived at that suggestion: `p90`, `floor`, or `unknown` when it
   * measured nothing and only filled the field. On `unknown` the page keeps
   * its own thresholds.
   */
  suggested_stuck_threshold_arm?: string | null;
  /**
   * Depth of the repo's land queue. A shallow queue means the merge train
   * reaches this repo's PRs soon, so a conflict here is near-front and stays
   * RED even on a long-CI repo. Absent ⇒ queue proximity defaults to
   * "not-front".
   */
  queue_depth?: number | null;
  /**
   * Per-open-PR "content is already on main" flag, keyed by PR number (as a
   * string). Surfaces the phantom-kill orphan wedge (content-on-main but the
   * PR is still open). Optional; absent ⇒ unknown.
   */
  already_landed?: Record<string, boolean> | null;

  // --- Candidate-CI churn (coord `pr_merge/economics.rs`). ------------------
  // Counts are `Option<u64>` on coord. `null`/absent = coord could not measure
  // it in its window — UNKNOWN, never 0. Consumers sum only the repos that
  // MEASURED a value and report the rest as unknown by count.

  /**
   * Merge candidates whose CI reached GREEN and were then discarded without
   * landing — the waste this plan exists to surface. Null ⇒ unknown.
   */
  green_candidates_discarded?: number | null;
  /** Candidates discarded while their CI was still running. Null ⇒ unknown. */
  in_progress_candidates_discarded?: number | null;
  /**
   * Candidates discarded because the base branch moved underneath them (the
   * candidate was cut against a base that is no longer main's tip). Null ⇒
   * unknown.
   */
  base_mismatch_discards?: number | null;
  /** The repository's backlog. Absent: this coord does not send it. */
  repo_intake?: RepoIntake | null;
  /** Lands coord counted in the same window the discards were counted in. */
  lands_in_window?: number | null;
  /** Length of that window, in hours. */
  window_hours?: number | null;
  /** Merge test runs behind `candidate_ci_p90_secs`. */
  sample_size?: number | null;
  /**
   * Candidate-CI minutes spent per land in the window — the cost of the
   * churn in CI time. A ratio, not a count: never summed across repos. Null ⇒
   * unknown (no lands, or no CI observed).
   */
  candidate_ci_minutes_per_land?: number | null;
  /**
   * The same minutes together with those of test runs started early, before
   * the changes ahead had landed. Null means unknown; the basis says why.
   */
  second_slot?: {
    total_ci_minutes_per_land?: number | null;
    total_ci_minutes_per_land_basis?: string | null;
  } | null;
  /**
   * p90 first-proposal→land age in SECONDS — how long a PR's content waited
   * from the FIRST time it was proposed to the train (across churn-guard
   * re-proposals on the same branch) until it landed. The plan
   * 2026-07-17-merge-train-long-ci-redesign §6 regression metric. Null ⇒
   * nothing landed in the window — UNKNOWN, never 0. A duration: never summed
   * across repos.
   */
  proposal_age_at_land_p90_secs?: number | null;
  /** p50 of the same population as `proposal_age_at_land_p90_secs`. */
  proposal_age_at_land_p50_secs?: number | null;
  /** Lands backing the `proposal_age_at_land_*` percentiles. */
  proposal_age_at_land_sample_size?: number | null;
  /** coord's own statement of how `proposal_age_at_land_*` is derived. */
  proposal_age_at_land_basis?: string | null;
  /** coord's own statement of what `green_candidates_discarded` counted. */
  green_candidates_discarded_basis?: string | null;
  /** coord's own statement of what `base_mismatch_discards` counted. */
  base_mismatch_discards_basis?: string | null;
  /**
   * Window / coverage caveat for the churn counters — the hover explanation
   * for a null value when no per-field basis was served.
   */
  coverage_note?: string | null;
}

// Coord's `/pr-merge/economics` body (served as `/pr-merge/merge-economics`)
// has no declared response type here: its no-repo arm is `{as_of, repos: [
// {repo, ...MergeEconomics} ]}`, older shapes differ, and the one normalizer
// that reads every shape is `mergeEconomics.ts` `normalizeMergeEconomics`.

// ============================================================================
// Per-PR check breakdown wire types.
//
// Mirrors coord's `GET /pr-state/:repo/:pr_number` response shapes
// (`qontinui-coord/src/pr_state.rs::PrStateResponse` / `CheckRunSummary`,
// lines 60-79), proxied by the web backend at
// `/operations/pr-merge/prs/{repo}/{pr_number}/checks`. Fetched on demand
// when an operator expands a failing pipeline row — never polled.
// ============================================================================

/** One check run on the PR's head sha (coord `pr_state.rs::CheckRunSummary`). */
export interface CheckRunSummary {
  name: string;
  /** `queued` | `in_progress` | `completed`. */
  status: string;
  /**
   * `success` | `failure` | `neutral` | `cancelled` | `timed_out` |
   * `action_required` | `skipped` | `stale`. Null while `status` is
   * non-terminal.
   */
  conclusion: string | null;
  /** RFC3339 completion time; null while the check is still running. */
  completed_at: string | null;
  /** Link to the run on GitHub; null when the provider sent none. */
  details_url: string | null;
}

/** Coord `pr_state.rs::PrStateResponse` — aggregate + per-check breakdown. */
export interface PrStateResponse {
  /** `"pending"` while any check still runs; `"complete"` when all terminal. */
  lifecycle: string;
  /** `"success"` / `"failure"` once complete; null while pending. */
  conclusion: string | null;
  checks: CheckRunSummary[];
}

// ============================================================================
// PR Merge Orchestrator Phase 8 D8.6 — Suggestions inbox wire types.
//
// Mirrors coord's `GET /pr-merge/suggestions` response (see
// `qontinui-coord/src/pr_merge/suggestions_routes.rs`). Drift suggestions
// (kind='profile_drift_suggestion') AND audit-stale alerts
// (kind='profile_audit_stale') ride the same card list. Per-card Accept
// / Reject / Mute-for-30-days buttons hit `POST /pr-merge/suggestions/:id/{accept,reject,mute}`.
// ============================================================================

export type SuggestionKind = "profile_drift_suggestion" | "profile_audit_stale";

/** One pending suggestion / audit-stale alert. The drift watcher's
 *  detail JSON exposes `suggestion_kind`, `subject`, `rationale`,
 *  `supporting_overrides`, and `proposed_diff`. */
export interface SuggestionRow {
  alert_id: number;
  kind: SuggestionKind;
  severity: "info" | "warning" | "critical";
  summary: string;
  detail: {
    tenant_id?: string;
    suggestion_kind?: string;
    subject?: string;
    rationale?: string;
    supporting_overrides?: string[];
    proposed_diff?: Record<string, unknown>;
    repo?: string;
    trigger?: string;
    since_last_audit_days?: number;
  };
  first_seen_at: string;
  last_seen_at: string;
}

export interface SuggestionListResponse {
  suggestions: SuggestionRow[];
  total: number;
}

// ============================================================================
// Coordination-transparency — Gate-decisions / blast-radius-block wire types.
//
// Plan 2026-06-07-coordination-transparency-surfaces.md T2. Mirrors coord's
// `GET /pr-merge/blast-radius-blocks` response (see
// `qontinui-coord/src/pr_merge/blast_radius_monitor.rs::BlocksResponse` /
// `BlastRadiusBlock`), proxied by the web backend's
// `/operations/pr-merge/blast-radius-blocks`. The MergePipeline "Gate
// decisions" section renders one row per held PR with the reason, the
// removed-export evidence (`referenced_by [{file,line}]`), and an honesty
// label.
//
// Counting note (plan 2026-08-20-predicate-eval-surface-counts-evals-not-
// decisions, Phase 2): coord's engine appends one `predicate_eval` audit row
// per scheduler tick, so the raw row count is an EVALUATION count, not a
// decision count — measured 2026-08-20, 1899 rows stood for 8 distinct PRs.
// The list is now newest-per-PR (one row per held PR) and `total_blocks` is
// the DISTINCT-PR count; the raw audit volume rides alongside as
// `total_evals`, and each row carries `repeat_count` / `first_seen_at` so the
// repetition is STATED rather than enumerated. Both of the new response-level
// and row-level fields are optional-tolerant: a coord that has not deployed
// Phase 2 yet simply omits them, and the renderer degrades to "one row, one
// evaluation, first-seen unknown" instead of breaking.
//
// Honesty note (binding cross-cutting gate): coord's current
// `BlastRadiusBlock` surfaces the per-reason evidence but does NOT yet stamp
// `coverage`/`graph_available` onto the `pr_events.payload` it reads back, so
// those two fields are OPTIONAL here. The renderer treats their absence as
// "coverage not reported" (NOT as authoritative full coverage) — when the T1
// coord keystone starts persisting them, this surface lights up automatically.
// ============================================================================

/** One file:line that still imports the removed export. */
export interface ReferencedBy {
  file: string;
  line: number;
}

/** One blast-radius gate block — a held PR + reason + evidence. */
export interface BlastRadiusBlock {
  repo: string;
  pr_number: number;
  tenant_id: string;
  /** The exported symbol the PR removed (null when the reason carries none). */
  removed_export_name: string | null;
  /** The file the export was removed from. */
  file: string | null;
  /** `[{file, line}, ...]` — untouched files still importing the export. */
  referenced_by: ReferencedBy[];
  evaluation_latency_secs: number | null;
  /**
   * `created_at` of the underlying `pr_events` row, RFC3339 — the MOST RECENT
   * occurrence of this decision once coord coalesces duplicate evaluations.
   */
  at: string;
  // ---- Repetition fields (OPTIONAL — see counting note above) ----------
  /**
   * How many evaluations this single row stands for. Coord returns the newest
   * row per PR, so a row means "this decision, `repeat_count` times, from
   * `first_seen_at` through `at`".
   *
   * Absent / null ⇒ an older coord that has not shipped the count. Treat that
   * as **1**, never as 0 — the row itself is one evaluation, and rendering a
   * `×0` would be a lie the data does not support.
   */
  repeat_count?: number | null;
  /**
   * RFC3339 timestamp of the FIRST occurrence in this coalesced run.
   * Absent / null ⇒ unknown (older coord); the renderer says so rather than
   * substituting `at`, which would silently claim a zero-length run.
   */
  first_seen_at?: string | null;
  // ---- Honesty fields (OPTIONAL — see header note) --------------------
  /** Graph coverage `[0,1]`; `<1` ⇒ partial mirror. Absent ⇒ not reported. */
  coverage?: number | null;
  /** Whether a resolved code graph backed the decision. Absent ⇒ not reported. */
  graph_available?: boolean | null;
  /** Present iff the blast-radius tier ran; absent ⇒ "gate did not run". */
  block_reason_code?: string | null;
  /** Outer (PR-level) state coord routed this PR to (e.g. SPECIALIST_REVIEW). */
  outer_state?: string | null;
}

export interface BlastRadiusBlocksResponse {
  tenant_id: string;
  repo: string | null;
  /**
   * Durable cross-replica total of DISTINCT held PRs for this tenant (+repo
   * filter) — i.e. decisions. Before Phase 2 this was a raw `pr_events` row
   * count, which read ~237x high; see the counting note above.
   */
  total_blocks: number;
  /**
   * Raw evaluation-row count behind `total_blocks` — the number coord's audit
   * log actually holds. OPTIONAL: absent ⇒ an older coord that never
   * separated the two, and the surface must then say nothing about evaluation
   * volume rather than reusing `total_blocks` as a stand-in.
   */
  total_evals?: number | null;
  returned: number;
  blocks: BlastRadiusBlock[];
}

// ============================================================================
// Merge-train per-repo activity derivation
// ============================================================================
//
// Backs the fleet pipeline's "Train" tab. Where the other tabs answer "what is
// the state of each PR", this answers the two questions a PR-shaped view
// structurally cannot:
//
//   1. What is the merge train DOING right now, per repo?
//   2. Why are there long pauses between merges?
//
// (2) is the reason this module exists. A pause has causes at three different
// altitudes, and only one of them is visible in per-PR data:
//
//   - FLEET  — leader lease lapsing, or merges disabled/paused for the
//              tenant. Both stall every repo at once and no PR row shows
//              either.
//   - REPO   — the train is mid-phase (dry-rebasing / candidate CI / landing),
//              or serialized behind an overlapping proposal.
//   - PR     — the candidate PRs are individually blocked (red CI, conflicts,
//              review required, …), so there is nothing legal to land.
//
// The derivation folds all three into one per-repo row, and deliberately
// distinguishes "the train is busy" from "the train is idle because nothing is
// eligible" from "the train is idle and something IS eligible" — that last one
// is the orchestrator-stalled case, and it is the only one that means coord
// itself is at fault.
//
// PURE by construction (no IO, no clock reads except the injected `now`), so
// every branch is unit-testable — same convention as `prPipeline.ts`.
//
// NAMING: this file is `trainActivity.ts`, not `mergeTrain.ts`, because the
// sibling component is `MergeTrain.tsx` and Windows/macOS filesystems are
// case-insensitive — `./mergeTrain` would resolve to the component and break
// every import of it.

import type {
  MergeEconomics,
  MergeStatusToken,
  PrRow,
  ProposalDetail,
  ProposalStatus,
  ReadyUnmergedPr,
  RepoSlotSaturation,
  SlotSaturation,
  TrainHealth,
} from "./mergeTypes";
import { redactSecrets } from "./mergeTypes";
import { blockReasonCounts } from "./blockReasonWords";
import {
  freshenGroupClause,
  readBehindFreshen,
  checksAbandoned,
  standsInQueue,
  waitsForParent,
} from "./prMergeStatus";
import {
  deriveCandidateChurn,
  economicsFor,
  type CandidateChurn,
} from "./prPipeline";
import { isInLine, isSkippedAttempt, stackWaitWords } from "./trainAttempt";
import { clockTime, formatStallAge, isAfter } from "./utils";

// ----------------------------------------------------------------------------
// Proposal status classification
// ----------------------------------------------------------------------------

/**
 * Terminal and uninteresting — dropped entirely.
 *
 * Classification is deliberately by EXCLUSION: anything that is not in this set
 * or {@link PARKED} counts as in-flight. `ProposalStatus` is coord's enum, not
 * this frontend's, so an allow-list would make a repo silently vanish from the
 * board the first time coord adds a phase — the absence-as-false-negative class
 * this whole module is built to avoid.
 *
 * Note `queued` is therefore in-flight here, unlike coord's own
 * `IN_FLIGHT_PROPOSAL_STATUSES` (which excludes it because a queued proposal
 * holds no resources worth draining before a deploy). A proposal sitting in
 * `queued` is precisely the slot-starvation pause this tab exists to explain.
 */
const TERMINAL: ReadonlySet<string> = new Set<ProposalStatus>([
  "merged",
  "cancelled",
]);

/**
 * `GET /merge/queue` returns everything that is not `merged`/`cancelled`, so
 * `conflict` and `shadow-landed` rows accumulate in it indefinitely — a live
 * coord had 76 conflict rows dating back six weeks. They are terminal for
 * activity purposes and must never be rendered as "the train is doing this".
 */
const PARKED: ReadonlySet<string> = new Set<ProposalStatus>([
  "conflict",
  "shadow-landed",
]);

/**
 * How far through the pipeline each status is. When a repo has several
 * in-flight legs, the most-advanced one is what the train is actually working
 * on; the rest are queued behind it.
 */
const PHASE_RANK: Record<string, number> = {
  landing: 6,
  "awaiting-ci": 5,
  "speculative-ci": 4,
  "dry-rebasing": 3,
  "blocked-by-overlap": 2,
  queued: 1,
};

export type TrainActivityKind = ProposalStatus | "idle";

/** What the train is doing for one repo, right now. */
export interface TrainActivity {
  kind: TrainActivityKind;
  /** Short label for the badge, e.g. "Landing", "Candidate CI". */
  label: string;
  /** One line of specifics — which branch, which files, which run. */
  detail: string;
  /** `updated_at` of the driving proposal — i.e. when this phase began. */
  since: string | null;
  /**
   * Seconds in the CURRENT phase. Derived from `updated_at`, which coord
   * stamps on status transitions — so this is phase dwell, not proposal age.
   * A large dwell is the per-repo shape of a pause.
   */
  dwellSecs: number | null;
  proposalId: string | null;
  branch: string | null;
  ciRunUrl: string | null;
  /** Files that serialized this proposal behind another (blocked-by-overlap). */
  overlapPaths: string[];
  /** Other in-flight legs for this repo, waiting behind `proposalId`. */
  behind: number;
  /** Leader-takeover churn counter. Rising = the proposal is being starved. */
  requeueCount: number;
}

// ----------------------------------------------------------------------------
// Pause reasons
// ----------------------------------------------------------------------------

export type PauseSeverity =
  /** coord is at fault, or the train is frozen — operator action needed. */
  | "blocking"
  /** Legitimately waiting on something that will resolve itself. */
  | "waiting"
  /** Context, not a cause. */
  | "info";

export type PauseReasonCode =
  | "leader-lease-stale"
  /** LEGACY NAME, live meaning. Raised when coord judged a PR landable and
   *  then did not push it — merges off/paused for the repo or tenant, or
   *  auto-merge never enabled. It is not the retired `rollout_state=dry_run`.
   *  The string is a stable identifier (ranking key + `data-testid` suffix),
   *  so it is renamed with coord's `/pr-merge/health` keys, not before. */
  | "dry-run-freeze"
  | "orchestrator-stalled"
  /** This repo is at its per-repo in-flight cap, so the dequeue skips it —
   *  even when a global slot is free. */
  | "repo-cap-starved"
  /** This repo's HEAD proposal is admitted, but proposals BEHIND it are
   *  skipped by the same per-repo cap. `repo-cap-starved` cannot say this:
   *  it keys off `at_repo_cap`, which coord scopes to the head of the queue,
   *  so the partial case rendered no cap explanation at all. */
  | "queued-behind-repo-cap"
  /** Every global merge slot is occupied; nothing can be dispatched. */
  | "slots-saturated"
  | "conflict-strand"
  /** coord's `terminal-proposal-held` merge_status: green + CLEAN + open, but
   *  the train's only proposal at this head is TERMINAL and HELD, so coord
   *  will not re-cut it. A diagnosed BLOCK, not an orchestrator stall — it was
   *  split out of `ready-but-unlanded` precisely so it stops raising
   *  `orchestrator-stalled` ("the train should have taken it"). The move is
   *  mixed (the author's: linearize / close / push a new head; the
   *  operator's: a hardcap cancel-unblock) and coord names it in
   *  `blocking_summary`, so the copy points there rather than guessing.
   *  `blocking`, like `conflict-strand`: nothing clears it on a timer, so the
   *  `waiting` grade would promise an end that is not coming. Plan
   *  `2026-10-08-ready-but-unlanded-token-carries-a-terminal-proposal-into-the-idle-unserved-alarm`. */
  | "terminal-proposal-held"
  /** coord's `dependency-upstream-closed` merge_status: a `coord:stacked-on=`
   *  / `coord:downstream-of=` label names an upstream PR that is CLOSED and
   *  did not land (qontinui-coord#2819). `blocking`: the edge never clears on
   *  its own — coord classifies it `AuthorActs` — so the `waiting` grade would
   *  promise a land of the upstream that is not coming. Mapped rather than
   *  left to `unrecognized-status`, which would call a fully diagnosed state
   *  a token this bundle cannot name and rank it below `ci-pending`. */
  | "dependency-upstream-closed"
  | "ci-failed"
  /** coord's `ci-failed-infra-kill` merge_status, added by
   *  qontinui-coord#2723: every failing check run at the head failed on a
   *  self-hosted runner with zero failed steps — an infrastructure failure.
   *  `blocking`, the grade this file reserves for "operator action needed":
   *  the remedy is re-running the failed jobs once the runner is healthy,
   *  which is infra-side, not the author's code — and
   *  coord's own bounded re-run reflex is a deferred phase, so nothing clears
   *  it on a timer yet. Mapped rather than left to `ci-failed`'s copy, which
   *  tells the reader the PR's own CI is red. */
  | "ci-failed-infra-kill"
  /** coord's `ci-failed-stale-base` merge_status: CI is red but `main` has
   *  moved past the PR's CI base, so the red may be main's fault. `waiting`,
   *  with `behind-base`: it is not author work, and coord's own stale-base
   *  freshen MAY update the branch and re-run CI — it refuses a distance-only
   *  stale base outright, so the reason's detail states what coord served per
   *  PR (`freshenGroupClause`), and this wait is not a promise. Plan
   *  `2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act`. */
  | "ci-failed-stale-base"
  | "ci-pending"
  | "conflicts"
  | "behind-base"
  /** Coord's merge predicate holds the PR for a rule without a token of its
   *  own. `waiting`: the rules differ in whose move it is, so `detailFor`
   *  counts the PRs per rule instead of naming one actor. */
  | "predicate-blocked"
  /** `predicate-blocked` whose checks will never finish: a push restarts them. */
  | "ci-abandoned"
  /** The PR targets a branch coord does not land on. `blocking`: coord leaves
   *  the retarget to the author, and nothing clears it on its own. */
  | "base-not-default"
  /** A healthy stack (`waitsForParent`): its parent lands first. */
  | "stacked-on-open-parent"
  /** The train skips the multi-repo bundle the PR lands with. Coord does not
   *  say which change in it is the cause, so no repo is blamed. */
  | "bundle-skipped"
  | "review-required"
  /** A REQUIRED status context is unsatisfied. Split out of `review-required`,
   *  which used to name a reviewer for a block no reviewer can clear. */
  | "required-checks-missing"
  | "blast-radius-block"
  | "draft"
  /** coord LANDED this PR at its current head and GitHub still shows it open —
   *  the phantom-open ff-land window (coord's `landed-open` merge_status,
   *  keyed on `land_stamp == current_head`).
   *
   *  Neither a block nor a stall: the work is on the base branch already, so
   *  no author clears it and coord is not failing to land it. What is
   *  outstanding is GitHub's CLOSE, which coord's own sweep performs —
   *  `pr_merge_phantom_open_stuck` fires when it cannot.
   *
   *  `info` on the severity axis this file grades, because that axis answers
   *  "why is the train paused" and a landed PR is not an answer to it.
   *
   *  It needs a code of its own rather than nothing: without a
   *  `STATUS_TO_REASON` row the token falls into `unrecognized-status`, which
   *  is graded `blocking` — so the absence of this mapping would paint a
   *  landed PR red and tell an operator it is the reason nothing is moving.
   *  Plan
   *  `2026-09-14-coord-phantom-open-close-uses-owner-blind-installation-token`
   *  Phase 5. */
  | "landed-open"
  /** The PR stands in the queue before main (`standsInQueue`). Calm: nothing
   *  is wrong, and the merge train has nothing to do with it. */
  | "in-queue"
  | "hydration-stale"
  /** A coord `merge_status` this bundle has no mapping for. Not a state coord
   *  emits — it is the catch-all that keeps such a PR IN the breakdown instead
   *  of dropping it, so a newer coord degrades to a vague reason rather than to
   *  a train that reads stalled for no stated reason at all. */
  | "unrecognized-status"
  | "no-candidates";

export interface PauseReason {
  code: PauseReasonCode;
  severity: PauseSeverity;
  label: string;
  /** Plain-language explanation, already redacted. */
  detail: string;
  /** How many PRs in this repo sit in this reason. 0 for repo-wide reasons. */
  prCount: number;
  /** Age of the oldest PR in this reason, in seconds. */
  oldestSecs: number | null;
  /** PR numbers, for the expanded detail view. */
  prNumbers: number[];
}

/** Ordering: what best explains the pause comes first. */
const REASON_RANK: Record<PauseReasonCode, number> = {
  "leader-lease-stale": 0,
  "dry-run-freeze": 2,
  "orchestrator-stalled": 3,
  "hydration-stale": 4,
  // Capacity reasons outrank per-PR ones: when the train has no room, the
  // individual PRs' states are not what is holding the queue.
  "repo-cap-starved": 5,
  "slots-saturated": 6,
  // Below both: the head of this repo's queue IS moving, so this explains a
  // slower queue rather than a stopped one. It never co-occurs with
  // `repo-cap-starved` (that arm already states the whole cap story), but it
  // can sit under `slots-saturated`, where freeing a global slot would still
  // leave these proposals behind the repo's own cap.
  "queued-behind-repo-cap": 7,
  "conflict-strand": 8,
  // Beside its strand sibling: both are coord-diagnosed holds a human must
  // move, and both outrank the plain per-PR CI/review states because the PR
  // is otherwise READY — nothing but this hold stands between it and a land.
  "terminal-proposal-held": 9,
  // Same neighbourhood and the same reasoning: a coord-diagnosed hold that no
  // timer clears and that the author must move (re-anchor or remove a label).
  "dependency-upstream-closed": 10,
  "ci-failed": 11,
  // Beside its `ci-failed` sibling — the same red, but the move is infra's
  // re-run, not the author's push. Above the remaining author-side CI states
  // because, like them, nothing lands until it goes green.
  "ci-failed-infra-kill": 12,
  // The same for a check that never reported at all.
  "ci-abandoned": 13,
  // Sits with the CI-dimension reasons rather than beside `review-required`,
  // matching coord's own dimension mapping for this code
  // (`merge_verdict.rs`: `"required-checks-missing" => Some("ci")`). The whole
  // point of the split is that this block belongs to CI, not to a reviewer, so
  // ranking it next to `review-required` would re-tell the story we removed.
  "required-checks-missing": 14,
  conflicts: 15,
  "blast-radius-block": 16,
  // The author retargets it: with the other author-side holds.
  "base-not-default": 17,
  "review-required": 18,
  // Beside `behind-base`, for the reason they share a possible clearer: coord's
  // own BEHIND freshen, which MAY bring either current (`detailFor` says what
  // coord served for these PRs). A red on a stale base is not a diagnosis of the PR,
  // so it ranks below every author-side red rather than with `ci-failed`.
  "ci-failed-stale-base": 19,
  "behind-base": 20,
  // A mixed hold explains more than a stack that only waits its turn.
  "predicate-blocked": 21,
  "stacked-on-open-parent": 22,
  "bundle-skipped": 23,
  "ci-pending": 24,
  draft: 25,
  "in-queue": 26,
  // Beside `draft`, and for the same reason: neither is a cause of the pause,
  // so neither may outrank a reason that is. Nothing below it is reachable
  // alongside it — `no-candidates` is emitted only when `reasons` is otherwise
  // EMPTY — so this rank is read against the reasons ABOVE it and nothing else.
  "landed-open": 27,
  // Last before `no-candidates`: a token we cannot name explains less than any
  // reason we CAN name, so it never outranks a real diagnosis — but it still
  // sorts above "nothing to do", which would be a false all-clear.
  "unrecognized-status": 28,
  "no-candidates": 29,
};

const REASON_META: Record<
  Exclude<
    PauseReasonCode,
    | "leader-lease-stale"
    | "dry-run-freeze"
    | "orchestrator-stalled"
    | "hydration-stale"
    | "repo-cap-starved"
    | "slots-saturated"
    // Same reason as its two capacity siblings above: the label switches on
    // whether the cap is narrowed, so it cannot be a static row.
    | "queued-behind-repo-cap"
    // Its label is derived from the raw coord token, so it cannot be a static
    // row here; `deriveReasons` synthesizes the meta inline, the way
    // `orchestrator-stalled` already does.
    | "unrecognized-status"
  >,
  { label: string; severity: PauseSeverity }
> = {
  "conflict-strand": { label: "Stranded in conflict", severity: "blocking" },
  // `blocking`, not `waiting` — no timer clears a held terminal proposal —
  // and deliberately NOT the `orchestrator-stalled` row: coord is not failing
  // to act here, it has diagnosed a hold and says whose move it is in the
  // PR's `blocking_summary`. The grade differs from /prs on purpose: there
  // `prStatus.ts` floors it at `waiting`/amber because WHOSE move it is cannot
  // be read off the token alone; here the axis is "why is the train paused",
  // and a hold that no timer clears is a block.
  "terminal-proposal-held": {
    label: "Terminal proposal held",
    severity: "blocking",
  },
  "dependency-upstream-closed": {
    label: "Depends on a closed PR",
    severity: "blocking",
  },
  "ci-failed": { label: "CI red", severity: "blocking" },
  // `blocking`: nothing re-runs a killed job on a timer yet, and the axis's
  // `blocking` grade is the one that says "operator action needed". The label
  // names the cause so the row never reads as the author's red.
  "ci-failed-infra-kill": {
    label: "CI red: runner killed",
    severity: "blocking",
  },
  // `waiting`, with `behind-base`: not the author's red. Coord's freshen MAY
  // clear it; `detailFor` says what coord served for these PRs.
  "ci-failed-stale-base": {
    label: "CI red on a stale base",
    severity: "waiting",
  },
  // `blocking`, not `waiting`. coord reconciles `required_checks_satisfied`
  // against GitHub's own aggregate at hydration, so a surviving `false` is a
  // genuine unsatisfied requirement — it may never clear on its own. Its
  // sibling is `ci-failed`, not `behind-base`; softening it to a wait would
  // trade one dishonest rendering ("a reviewer will fix this") for another.
  "required-checks-missing": {
    label: "Required checks missing",
    severity: "blocking",
  },
  "ci-abandoned": { label: "Checks abandoned", severity: "blocking" },
  conflicts: { label: "Needs rebase", severity: "blocking" },
  "blast-radius-block": { label: "Blast-radius gate", severity: "blocking" },
  "review-required": { label: "Review required", severity: "blocking" },
  "behind-base": { label: "Behind base", severity: "waiting" },
  "ci-pending": { label: "CI running", severity: "waiting" },
  "predicate-blocked": { label: "Held by a merge rule", severity: "waiting" },
  "base-not-default": {
    label: "Aimed at another branch",
    severity: "blocking",
  },
  "stacked-on-open-parent": {
    label: "Stacked on an open change",
    severity: "waiting",
  },
  "bundle-skipped": { label: "Waits for its bundle", severity: "waiting" },
  draft: { label: "Draft", severity: "info" },
  "in-queue": { label: "In the queue", severity: "info" },
  // `info`, deliberately, and it is the one grade here chosen by what the axis
  // MEANS rather than by how the state sounds. This severity answers "why is
  // the train paused"; a PR already on the base branch is not why. Grading it
  // `blocking` would put a red chip and a red row accent on work that is done
  // — which is what the `unrecognized-status` fallback did before this row
  // existed.
  "landed-open": { label: "Landed, awaiting close", severity: "info" },
  "no-candidates": { label: "No candidates", severity: "info" },
};

/** Map a coord `merge_status` token onto a pause reason. */
const STATUS_TO_REASON: Partial<Record<string, PauseReasonCode>> = {
  "ci-failed": "ci-failed",
  // Both CI-red tokens coord exonerates the author from get their OWN reasons:
  // folding them into `ci-failed` would re-tell the "needs its author" story
  // coord split them out to retract, and leaving them unmapped would drop them
  // into the `unrecognized-status` fallback for states coord fully diagnosed.
  "ci-failed-infra-kill": "ci-failed-infra-kill",
  "ci-failed-stale-base": "ci-failed-stale-base",
  "ci-pending": "ci-pending",
  conflicts: "conflicts",
  "behind-base": "behind-base",
  "review-required": "review-required",
  "required-checks-missing": "required-checks-missing",
  "blast-radius-block": "blast-radius-block",
  "predicate-blocked": "predicate-blocked",
  "base-not-default": "base-not-default",
  draft: "draft",
  "ready-but-unlanded": "orchestrator-stalled",
  // The HELD half of what used to be `ready-but-unlanded`. Mapped to its own
  // reason — never `orchestrator-stalled` (that is the alarm the split exists
  // to stop raising) and never the unknown-token fallback.
  "terminal-proposal-held": "terminal-proposal-held",
  // A dep edge onto a CLOSED, unlanded upstream. Its own reason, never the
  // unknown-token fallback: coord diagnosed it and names the dead parent.
  "dependency-upstream-closed": "dependency-upstream-closed",
  // coord landed it at this head; GitHub has not closed it yet. Mapped rather
  // than left to the unknown-token fallback, which grades `blocking`.
  "landed-open": "landed-open",
  // `ready` and `queued` mean the train HAS accepted the PR — they are
  // progress, not a pause, so they intentionally have no reason mapping. A
  // `queued` PR that stands in the queue instead, and a healthy stack, are
  // told apart by their row, not by the token: see `reasonForRow`.
};

/**
 * The tokens whose absence from {@link STATUS_TO_REASON} is DELIBERATE.
 *
 * Everything else missing from that map is a token we simply do not know, and
 * `deriveReasons` reports those rather than dropping the PR. Without this set
 * the two cases are indistinguishable, and the fallback would invent a pause
 * reason for PRs the train is actively carrying.
 */
const PROGRESS_STATUSES = new Set<string>(["ready", "queued"]);

/**
 * Tokens that EXONERATE a PR from coord's health `ready_unmerged` list, which
 * is built from frozen readiness signals and carries no verdict of its own.
 * `landed-open`: the work is already on the base branch. `terminal-proposal-held`:
 * coord diagnosed a held terminal proposal — a block, not a stall.
 * `predicate-blocked`, `base-not-default`: coord names the rule that holds it.
 */
const NOT_STALLED_STATUSES = new Set<string>([
  "landed-open",
  "terminal-proposal-held",
  "predicate-blocked",
  "base-not-default",
]);

/** The reasons that a row's own fields give, ahead of its token. */
function reasonForRow(pr: PrRow): PauseReasonCode | null {
  if (standsInQueue(pr)) return "in-queue";
  if (checksAbandoned(pr)) return "ci-abandoned";
  if (waitsForParent(pr)) return "stacked-on-open-parent";
  return null;
}

// ----------------------------------------------------------------------------
// Rows
// ----------------------------------------------------------------------------

export interface RepoTrainRow {
  repo: string;
  /** `owner/name` -> `name`. */
  repoShort: string;
  activity: TrainActivity;
  /** Most-explanatory-first. */
  reasons: PauseReason[];
  /** Green + CLEAN + unlanded PRs coord knows about, oldest first. */
  readyUnmerged: ReadyUnmergedPr[];
  /** Latest proposal error for this repo, redacted. The rawest "why". */
  lastError: string | null;
  /** Most recent proposal touch for this repo — "last train activity". */
  lastActivityAt: string | null;
  openPrCount: number;
  inFlightCount: number;
  /** Parked `conflict` proposals at the repo's current heads. */
  conflictCount: number;
  /** coord reported this repo under `/pr-merge/health`'s legacy `dry_run`
   *  key: a PR was judged landable and then not pushed. The key name is
   *  historical (see buildTrainSummary) — the cause today is merges being
   *  off/paused for the repo or tenant, or auto-merge never enabled. */
  frozenDryRun: boolean;
  /** One-line answer to "what is this repo's train doing". */
  headline: string;
  /** Worst severity across `reasons` — drives the row's colour. */
  severity: PauseSeverity;
  /** Candidate-CI churn coord measured for this repo. Nulls are UNKNOWN. */
  churn: RepoCandidateChurn;
  /** How often the train merges here, beside how long its tests take. */
  pace: MergePace;
  /** The backlog against coord's limit; `null` where a backlog says nothing. */
  queueTime: QueueTime | null;
}

/** How long a repository's open pull requests take to land at today's pace. */
export interface QueueTime {
  text: string;
  /** The numbers behind the text, or why there are none. */
  numbers: string;
  /** `numbers`, and what the limit means. */
  detail: string;
  over: boolean;
  /** Rounded as shown; `null` is unknown. */
  days: number | null;
  limit: number | null;
}

/** A short text for the row, with the sentence that explains it. */
export interface MergePace {
  text: string;
  detail: string;
}

/** When coord last answered with the merge figures, and what was missed since. */
export interface MergeFiguresRead {
  /** Epoch ms of the last answer, `null` before the first. */
  readAt: number | null;
  /** Readings missed in a row since that answer. */
  missed: number;
}

/**
 * One churn value as coord served it. `value: null` is UNKNOWN — coord could
 * not measure it — and renders as `—`, never as 0; `note` is coord's own
 * statement of what it counted (its `*_basis`, else `coverage_note`), the
 * hover text either way.
 */
export interface ChurnReading {
  value: number | null;
  note: string | null;
}

/**
 * Per-repo candidate-CI churn (plan
 * 2026-07-27-coord-green-candidates-discarded-always-zero), from coord's
 * `/pr-merge/economics` row for the repo. A repo coord served no row for
 * reads all-null.
 */
export interface RepoCandidateChurn {
  /** `green_candidates_discarded` — candidates whose CI went green and were
   *  then thrown away. */
  greenDiscarded: ChurnReading;
  /** `base_mismatch_discards` — candidates discarded because main moved. */
  baseMoveDiscards: ChurnReading;
  /** `second_slot.total_ci_minutes_per_land`: CI minutes of the merge train's
   *  test runs per land. The note names both parts. */
  ciMinutesPerLand: ChurnReading;
  /** `proposal_age_at_land_p90_secs` — p90 SECONDS from a PR's first
   *  proposal to its land. A duration, rendered as one. */
  proposalAgeAtLandP90: ChurnReading;
}

export interface TrainBanner {
  code:
    | PauseReasonCode
    | "suppressed-train"
    /** coord's occupancy count exceeds the ceiling that admitted it — a coord
     *  defect that makes every slot number on the tab suspect. Not a
     *  `PauseReasonCode`: it is never a per-repo row, and it explains why the
     *  capacity readings cannot be trusted rather than why one repo paused. */
    | "occupancy-over-cap"
    | "healthy";
  severity: PauseSeverity;
  label: string;
  detail: string;
  /** Coord's own words for it, which presentation mode hides. */
  coordReason?: string | null;
}

export interface TrainSummary {
  lastMergedAt: string | null;
  /** THE pause clock: seconds since anything last landed, fleet-wide. */
  sinceLastMergeSecs: number | null;
  lastPredicateEvalAt: string | null;
  leaseFresh: boolean | null;
  leaseAgeSecs: number | null;
  hydrationEnabled: boolean | null;
  staleBacklog: number | null;
  dryRunRepos: string[];
  readyUnmergedCount: number;
  readyUnmergedMaxAgeSecs: number | null;
  /** Repos with a non-idle activity. */
  activeRepoCount: number;
  /** In-flight proposals fleet-wide. */
  inFlightCount: number;
  /** coord's merge-slot saturation, or `null` when unavailable. Absence must
   *  never be rendered as "not saturated". */
  slots: SlotSaturation | null;
  /** Fleet-level explanations, most severe first. */
  banners: TrainBanner[];
  /** True when health was unavailable (proxy degraded to `{}`). */
  healthMissing: boolean;
  /**
   * Fleet-wide candidate-CI churn: measured sums plus the count of repos that
   * served null. The SAME reading the health strip's badge renders, so the
   * two surfaces cannot disagree. `greenDiscarded === null` means no repo
   * measured it — unknown, never 0.
   */
  churn: CandidateChurn;
}

// ----------------------------------------------------------------------------
// Helpers
// ----------------------------------------------------------------------------

interface NoRunnerSeen {
  label: string;
  meaning: string;
  severity: PauseSeverity;
}

/** Coord could not tell. That may be nothing, so it is no alarm. */
const RUNNERS_UNKNOWN: NoRunnerSeen = {
  label: "All merge slots busy, CI runners unknown",
  meaning:
    "Coord cannot tell whether a CI runner is online. If none is, test runs " +
    "that need one wait until they time out, and hold their slots until then.",
  severity: "waiting",
};

/** The bases on which coord merges without having seen a CI runner. */
const NO_RUNNER_SEEN: Record<string, NoRunnerSeen> = {
  fleet_offline_fallback: {
    label: "All merge slots busy, no CI runner online",
    meaning:
      "Coord counts no CI runner online. Test runs that need one wait until " +
      "they time out, and hold their slots until then.",
    severity: "blocking",
  },
  capacity_unknown: RUNNERS_UNKNOWN,
  device_read_failed: RUNNERS_UNKNOWN,
};

/** What full merge slots mean, on the banner and on the figure's hover. */
export function slotsBusy(slots: SlotSaturation): {
  label: string;
  meaning: string;
  severity: PauseSeverity;
} {
  const noRunner = NO_RUNNER_SEEN[slots.cap_basis ?? ""];
  if (noRunner) return noRunner;
  return {
    label: "All merge slots busy",
    meaning:
      "This is a capacity limit, not a fault: a slot frees up when the " +
      "proposal in it lands or drops out.",
    // Nobody has to act: slots free themselves.
    severity: "waiting",
  };
}

function shortRepo(repo: string): string {
  const i = repo.indexOf("/");
  return i === -1 ? repo : repo.slice(i + 1);
}

/**
 * The per-repo in-flight cap coord's dequeue is ACTUALLY enforcing for a repo,
 * and whether it has been narrowed below the configured one.
 *
 * Since coord #1550 the A2 candidate-CI distress term temporarily reduces one
 * repo's cap while its candidate CI keeps failing, and `at_repo_cap` /
 * `repos_at_cap` are derived against that reduced value. Printing either beside
 * `slots.per_repo_cap` therefore states a threshold the dequeue is not
 * applying — "at its per-repo cap (1/2 in flight)" is the visible symptom — and
 * points at the wrong remedy: a narrowed repo widens again when its candidate
 * CI goes green, NOT when its in-flight proposals finish. Every render site
 * that quotes a per-repo cap goes through here.
 *
 * `narrowed` is keyed off the field's PRESENCE, not a comparison: coord omits
 * `narrowed_repo_cap` rather than emitting a value equal to the configured cap,
 * so a present value is itself the signal. The `< configured` guard is belt and
 * braces against a future producer that stops honouring that.
 */
function effectiveRepoCap(
  repoSlots: RepoSlotSaturation | null | undefined,
  slots: SlotSaturation
): { cap: number; narrowed: boolean } {
  const n = repoSlots?.narrowed_repo_cap;
  if (typeof n === "number" && n < slots.per_repo_cap) {
    return { cap: n, narrowed: true };
  }
  return { cap: slots.per_repo_cap, narrowed: false };
}

/**
 * The repos in `slots.repos` coord has narrowed below the configured cap,
 * optionally restricted to `only`.
 *
 * Exists so "is this repo narrowed" has ONE definition. The fleet banner used
 * to re-spell {@link effectiveRepoCap}'s predicate inline, which is how the
 * helper's own promise — *every render site that quotes a per-repo cap goes
 * through here* — was already untrue in the commit that made it.
 */
function narrowedRepos(
  slots: SlotSaturation,
  only?: readonly string[]
): RepoSlotSaturation[] {
  return (slots.repos ?? []).filter(
    (r) =>
      (only === undefined || only.includes(r.repo)) &&
      effectiveRepoCap(r, slots).narrowed
  );
}

/**
 * The per-repo cap clause for a FLEET-WIDE readout (the Slots stat's hint) —
 * the one render site PR #1072 did not reach, because the grep that found the
 * other three was scoped to this module and never opened the `.tsx`.
 *
 * A fleet readout has no single repo, so it cannot print one cap. It prints the
 * configured one and then says, when it is not the whole truth, which repos are
 * being held below it — otherwise an operator reads "per-repo cap 2" here and
 * "1/1 in flight" in the row below and has to guess which is real.
 */
export function perRepoCapHint(slots: SlotSaturation): string {
  const narrowed = narrowedRepos(slots);
  if (narrowed.length === 0) {
    return `per-repo cap ${slots.per_repo_cap}`;
  }
  const only = narrowed.length === 1 ? narrowed[0]! : undefined;
  const which = only
    ? `${shortRepo(only.repo)} is held at ${effectiveRepoCap(only, slots).cap} ` +
      `while its candidate CI keeps failing`
    : `${narrowed.length} repos are held below it while their candidate CI ` +
      `keeps failing`;
  return `per-repo cap ${slots.per_repo_cap} configured, but ${which}`;
}

/**
 * The scope clause for the Slots stat — which of `occupied` and `effective_cap`
 * is fleet-wide and which is not.
 *
 * The stat used to hardcode *"Occupancy and cap are fleet-wide (the semaphore
 * is)"*. Only the first half is true. coord's `/pr-merge/health` observes slot
 * saturation with a tenant ALWAYS (`observe(state, Some(tenant_id))`), and under
 * a tenant scope `effective_cap` and `online_ci_runners` describe THAT TENANT's
 * fleet, while `occupied` stays fleet-wide in both scopes. So the stat printed a
 * fleet-wide numerator over a tenant-scoped denominator and called the pair
 * fleet-wide — the same shape of error as quoting the configured per-repo cap
 * beside a flag derived against a narrowed one.
 *
 * Absence is UNKNOWN, not fleet-wide: a coord predating `tenant_scoped` omits
 * it, and asserting either scope on no evidence is what this whole module exists
 * to avoid. The undecided case therefore names both possibilities instead.
 */
export function slotScopeNote(slots: SlotSaturation): string {
  if (slots.tenant_scoped === true) {
    const fromRunners =
      slots.cap_basis === "clamped" || slots.cap_basis === "model";
    return (
      `Occupancy is fleet-wide (the global semaphore is), but the cap beside ` +
      `it is YOUR TENANT's` +
      (fromRunners ? ` — coord sized it from your own CI runners` : "") +
      `. The per-repo breakdown below is tenant-scoped too.`
    );
  }
  if (slots.tenant_scoped === false) {
    return (
      `Occupancy and cap are both fleet-wide — coord reported this ` +
      `observation untenanted, so the cap is not the one any single tenant ` +
      `dispatches under.`
    );
  }
  return (
    `Occupancy is fleet-wide (the global semaphore is). This coord does not ` +
    `report whether the cap was computed for your tenant or for the whole ` +
    `fleet, so treat the scope as unknown rather than either one.`
  );
}

/**
 * The trailing A2 clause naming the repos coord has TEMPORARILY narrowed, or
 * "" when none is.
 *
 * Shared by both arms of the fleet cap banner so they cannot drift: the copy is
 * identical whether the banner was keyed off `queued_blocked_by_cap` or off the
 * legacy `at_repo_cap` flag, because the narrowing it describes is the same
 * fact either way.
 */
function narrowedRepoNote(narrowed: readonly RepoSlotSaturation[]): string {
  const only = narrowed.length === 1 ? narrowed[0] : undefined;
  if (narrowed.length === 0) {
    return ` Fairness filter, by design — it stops one busy repo monopolising the train.`;
  }
  return only
    ? ` ${shortRepo(only.repo)} is TEMPORARILY held at a narrowed cap ` +
        `of ${only.narrowed_repo_cap} because its recent candidate CI has ` +
        `been failing repeatedly; that cap widens again on its own as candidate ` +
        `CI recovers.`
    : ` ${narrowed.length} of them are TEMPORARILY held at a narrowed cap ` +
        `because their recent candidate CI has been failing repeatedly; those ` +
        `caps widen again on their own as candidate CI recovers.`;
}

/** The trailing clause that explains a narrowed cap, or "" when it is not. */
function narrowedCapNote(narrowed: boolean, configured: number): string {
  return narrowed
    ? ` — TEMPORARILY narrowed from ${configured} because this repo's recent ` +
        `candidate CI has been failing repeatedly; it widens again on its own as ` +
        `candidate CI recovers, not when its in-flight proposals finish`
    : "";
}

function secsSince(iso: string | null | undefined, now: number): number | null {
  if (!iso) return null;
  const t = new Date(iso).getTime();
  if (Number.isNaN(t)) return null;
  return Math.max(0, Math.floor((now - t) / 1000));
}

// `isAfter` moved to `./utils` on 2026-09-19, unchanged. It was private here
// and `gateDecision.ts` promptly reintroduced the exact string comparison this
// function's docblock forbids — in the same directory, for the same reason
// (picking the newest of two coord rows). A helper that is the right answer
// twice belongs where the second caller can find it.

/**
 * Compact duration: "45s", "12m", "3h", "2d"; "—" when unknown.
 *
 * Delegates to the shared {@link formatStallAge} rather than reimplementing it
 * — the only difference is the unknown case, which reads as an em dash here
 * (a missing measurement) instead of "0s" (a measurement of zero).
 */
export function formatDuration(secs: number | null | undefined): string {
  if (secs == null || Number.isNaN(secs) || secs < 0) return "—";
  return formatStallAge(secs);
}

const ACTIVITY_LABEL: Record<TrainActivityKind, string> = {
  landing: "Landing",
  "awaiting-ci": "Candidate CI",
  "speculative-ci": "Speculative CI",
  "dry-rebasing": "Dry-rebasing",
  "blocked-by-overlap": "Serialized",
  queued: "In line for the merge train",
  conflict: "Conflict",
  "shadow-landed": "Shadow-landed",
  merged: "Merged",
  cancelled: "Cancelled",
  idle: "Idle",
};

/**
 * Reconstruct a `merge_status` for a PR row that lacks one.
 *
 * coord only began emitting `merge_status`/`blocking_summary` on 2026-06-18, so
 * an older deploy returns neither. Rather than render "unknown" for every PR
 * against such a coord, mirror the prefix of `classify_merge_status` that is
 * derivable from the fields `PrRow` has always carried. The tail of that
 * classifier (`ready` / `queued` / `ready-but-unlanded`) depends on proposal
 * freshness, which is reconstructed by the caller from the queue instead.
 */
/**
 * The proposal statuses coord's `proposal_in_flight` treats as "the train has
 * this PR". Verbatim from `pr_merge/mod.rs` — deliberately NARROWER than this
 * module's own {@link TERMINAL}/{@link PARKED} exclusion, because a `conflict`
 * or `dry-rebasing` proposal does NOT mean the PR is safely in the train.
 *
 * Treating any non-null status as in-flight made a green PR whose candidate CI
 * had failed read as "nothing to do" — it fell out of every reason bucket.
 */
const PROPOSAL_IN_FLIGHT: ReadonlySet<string> = new Set([
  "queued",
  "awaiting-ci",
  "landing",
]);

/**
 * coord's `dep_graph::PER_PR_LANDED_TIMEOUT` — 30 minutes.
 *
 * A proposal older than this is STALE, and coord reports the PR as
 * `ready-but-unlanded` ("merge proposal is stale — orchestrator stalled")
 * rather than as in-train. Without this bound, a proposal wedged in
 * `awaiting-ci` for days — a known wedge class (lost check-run webhooks,
 * phantom required contexts) and precisely what this tab exists to catch —
 * renders as "Candidate CI for 3d" with no pause reason and no colour at all.
 */
const PROPOSAL_FRESH_SECS = 30 * 60;

/** A proposal linked to a PR's current head, as far as the tab can see it. */
export interface LinkedProposal {
  status: string;
  /** Age in seconds, or `null` when unknown (then freshness cannot be judged). */
  ageSecs: number | null;
}

export function fallbackMergeStatus(
  pr: PrRow,
  /**
   * The proposal at this PR's CURRENT head, or `null` when none.
   *
   * REQUIRED for the tail of the classifier to be correct, and it must carry
   * the AGE as well as the status. coord's own `classify_merge_status` ends by
   * asking "is there a FRESH IN-FLIGHT proposal?", where in-flight is
   * {@link PROPOSAL_IN_FLIGHT} and fresh is younger than
   * {@link PROPOSAL_FRESH_SECS}. Dropping either half of that gate is a
   * false-negative machine:
   *
   * - no status ⇒ every green PR reads `ready-but-unlanded`, including ones
   *   the train is actively working ("Candidate CI running" and "coord failed
   *   to take this PR" on the same row);
   * - status but no freshness ⇒ a proposal wedged for days reads as healthy;
   * - status without the in-flight filter ⇒ a PR whose candidate CI FAILED
   *   reads as "in the train, nothing to do".
   *
   * The caller reconstructs it from the merge queue on `(repo, head_sha)` —
   * coord's own join key — because a coord old enough to omit `merge_status`
   * omits `proposal_status` too (both landed in the same 2026-06-18 commit),
   * so the PrRow fields cannot be the fallback's only input.
   */
  proposal: LinkedProposal | null = null
): MergeStatusToken {
  if (pr.pr_state === "draft") return "draft";
  if (pr.ci_conclusion === "failure") return "ci-failed";
  if (pr.ci_lifecycle !== "complete") return "ci-pending";
  if (pr.merge_state_status === "DIRTY" || pr.mergeable === false)
    return "conflicts";
  if (pr.merge_state_status === "BEHIND") return "behind-base";
  // Mirrors coord's arm 6, which was SPLIT in two: the old single arm OR-ed a
  // human approval gate together with an unsatisfied REQUIRED status context —
  // two unrelated states, one blocked on a person and one on CI, both labelled
  // "review required". Review is tested first because a human is the longer
  // pole when both are true. `required_checks_satisfied === false` and nothing
  // looser: `null`/`undefined` mean coord could not PROVE the required
  // contexts (no rollup yet, no required contexts published, or a truncated
  // page), and must fall through, or every PR on a repo with no required
  // contexts would read as permanently blocked.
  //
  // These two arms and coord's must stay in lockstep. Whichever surface stamps
  // a given row decides its token — coord when `merge_status` is present, this
  // function otherwise — so a divergence would make the token's meaning depend
  // on WHO classified the PR, which is exactly the ambiguity the split removes.
  if (pr.review_decision === "REVIEW_REQUIRED") return "review-required";
  if (pr.required_checks_satisfied === false) return "required-checks-missing";
  if (pr.mergeable === true) {
    // Mirrors coord's `fresh_in_flight`: in-flight status AND younger than the
    // landed timeout. An unknown age fails the gate (coord's `_ => false`),
    // because "we cannot tell if it is stale" must not read as "it is fresh".
    const fresh =
      proposal !== null &&
      PROPOSAL_IN_FLIGHT.has(proposal.status) &&
      proposal.ageSecs !== null &&
      proposal.ageSecs < PROPOSAL_FRESH_SECS;
    if (fresh) {
      // `queued` means accepted and landing imminently; the rest are mid-train.
      return proposal!.status === "queued" ? "ready" : "queued";
    }
    return "ready-but-unlanded";
  }
  return "unknown";
}

/** The verdict token to use for a PR, preferring coord's own. */
export function effectiveMergeStatus(
  pr: PrRow,
  proposal: LinkedProposal | null = null
): string {
  return pr.merge_status ?? fallbackMergeStatus(pr, proposal);
}

// ----------------------------------------------------------------------------
// Fleet summary
// ----------------------------------------------------------------------------

/**
 * coord's `ready_unmerged` totals, minus the entries the per-repo rows
 * EXONERATED.
 *
 * `buildRepoTrainRows` drops a health entry whose PR's own row carries a
 * {@link NOT_STALLED_STATUSES} token, or that stands in the queue, waits for
 * the change it is stacked on, or is skipped by the train: coord builds the list from frozen CLEAN/green signals with no verdict term,
 * so those PRs are listed but are not stalls. Reading the raw `count` here
 * would put them back one level up — in the headline KPI and in the
 * `suppressed-train` blocking banner.
 *
 * Why subtract rather than sum `rows[].readyUnmerged`: coord's `count` may
 * exceed the `prs` it lists, and a caller may pass health without rows. Only
 * an entry the rows POSITIVELY dropped is subtracted — an entry for a repo
 * with no row stays counted, which is the right direction for an alarm.
 */
function deriveReadyUnmergedTotals(
  health: TrainHealth | null,
  rows: RepoTrainRow[]
): { readyUnmergedCount: number; readyUnmergedMaxAgeSecs: number | null } {
  const rawCount = health?.ready_unmerged?.count ?? 0;
  const rawMaxAge = health?.ready_unmerged?.max_age_seconds ?? null;
  const listed = health?.ready_unmerged?.prs ?? [];
  const rowByRepo = new Map(rows.map((r) => [r.repo, r]));
  const exonerated = listed.filter((entry) => {
    const row = rowByRepo.get(entry.repo);
    if (!row) return false;
    return !row.readyUnmerged.some((r) => r.pr_number === entry.pr_number);
  });
  if (exonerated.length === 0) {
    return { readyUnmergedCount: rawCount, readyUnmergedMaxAgeSecs: rawMaxAge };
  }
  const dropped = new Set(exonerated);
  const remainingAges = listed
    .filter((entry) => !dropped.has(entry))
    .map((entry) => entry.age_seconds ?? null)
    .filter((a): a is number => a != null);
  // Keep coord's own max unless an exonerated entry provably OWNED it: coord
  // may count PRs it does not list, so the listed remainder can understate the
  // true oldest. Only when a dropped PR is at least that old is the raw max
  // known to be wrong — then recompute from the listed remainder, and with
  // nothing left carrying an age, the oldest age is unknown (null).
  const exonAges = exonerated
    .map((entry) => entry.age_seconds ?? null)
    .filter((a): a is number => a != null);
  const heldOwnedMax =
    rawMaxAge != null && exonAges.some((a) => a >= rawMaxAge);
  let maxAge: number | null;
  if (rawMaxAge != null && !heldOwnedMax) {
    maxAge = rawMaxAge;
  } else {
    maxAge = remainingAges.length ? Math.max(...remainingAges) : null;
  }
  return {
    readyUnmergedCount: Math.max(0, rawCount - exonerated.length),
    readyUnmergedMaxAgeSecs: maxAge,
  };
}

export function buildTrainSummary(
  health: TrainHealth | null,
  rows: RepoTrainRow[],
  now: number = Date.now(),
  economicsByRepo: Record<string, MergeEconomics> | undefined = undefined
): TrainSummary {
  const healthMissing = health === null || Object.keys(health).length === 0;
  // Derived from the economics map itself rather than from `rows`: a repo
  // coord measured churn for may have no train row (nothing in flight, no
  // open PR), and dropping its discards would under-report the waste.
  const churn = deriveCandidateChurn(economicsByRepo);

  const lastMergedAt = health?.last_merged_at ?? null;
  const sinceLastMergeSecs = secsSince(lastMergedAt, now);
  const lastPredicateEvalAt = health?.last_predicate_eval_at ?? null;
  const sinceEvalSecs = secsSince(lastPredicateEvalAt, now);
  const leaseFresh = health?.leader?.lease_fresh ?? null;
  const leaseAgeSecs = health?.leader?.heartbeat_age_seconds ?? null;
  const hydrationEnabled = health?.hydration_enabled ?? null;
  const staleBacklog = health?.pr_state_stale_backlog ?? null;
  // LEGACY WIRE KEYS. coord still sends `dry_run.repos` /
  // `dry_run.would_merge_blocked_by_dry_run` on `/pr-merge/health`, but the
  // tri-state they were named for is gone: the field now carries repos where
  // coord evaluated a PR as landable and then did NOT push, i.e.
  // `!merge_permitted()`. Renaming the keys needs coord and web to move
  // together, so the local names mirror the wire and only the operator-facing
  // strings below describe the real cause. Do not infer `rollout_state` from
  // these names.
  const mergeBlockedRepos = health?.dry_run?.repos ?? [];
  const mergeBlockedPrs = health?.dry_run?.would_merge_blocked_by_dry_run ?? 0;
  const { readyUnmergedCount, readyUnmergedMaxAgeSecs } =
    deriveReadyUnmergedTotals(health, rows);

  const activeRepoCount = rows.filter((r) => r.activity.kind !== "idle").length;
  const inFlightCount = rows.reduce((n, r) => n + r.inFlightCount, 0);

  const banners: TrainBanner[] = [];

  // 1. Leadership. A lapsed lease stalls every repo at once, so nothing below
  //    it is worth reading until it is fixed.
  if (leaseFresh === false) {
    banners.push({
      code: "leader-lease-stale",
      severity: "blocking",
      label: "Leader lease stale",
      detail:
        `No replica has heartbeated the merge-scheduler lease for ` +
        `${formatDuration(leaseAgeSecs)}. Leadership is lapsing, so NO repo ` +
        `is being driven — every per-repo reason below is a consequence, ` +
        `not a cause.`,
    });
  }

  // 2. Merge suppression (coord issue #776). The signature is a frozen
  //    `last_merged_at` alongside an ADVANCING `last_predicate_eval_at`: the
  //    engine is evaluating and deciding "would merge", then suppressing it.
  if (mergeBlockedPrs > 0 || mergeBlockedRepos.length > 0) {
    banners.push({
      code: "dry-run-freeze",
      severity: "blocking",
      label: "Merges suppressed",
      detail:
        `${mergeBlockedPrs} ready PR${mergeBlockedPrs === 1 ? "" : "s"} ` +
        `evaluated as landable and then NOT pushed, across ` +
        `${mergeBlockedRepos.length} repo` +
        `${mergeBlockedRepos.length === 1 ? "" : "s"} ` +
        `(${mergeBlockedRepos.map(shortRepo).join(", ")}). The predicate ` +
        `keeps evaluating; the merges are simply never executed. Two ` +
        `settings can cause this: the repo (or the whole tenant) has merges ` +
        `switched off, or the tenant never enabled auto-merge at all — ` +
        `check both in Merge settings.`,
    });
  }

  // 2b. Capacity. A saturated train explains a long gap WITHOUT anything being
  //     broken — but only when something is actually waiting. Saturated with an
  //     empty queue is a train at full throughput, and alarming about it would
  //     train the operator to ignore this banner.
  const slots = health?.slots ?? null;
  if (slots) {
    // The invariant tripwire, ABOVE every capacity reading below it: when
    // coord's occupancy count exceeds the ceiling that admitted it, the count
    // and the real semaphore have diverged, and every "N/M slots" number on
    // this tab is derived from the same suspect count. Saying so first stops an
    // operator chasing a throughput ceiling that may not exist.
    //
    // `> 0` rather than truthiness, and no fallback when the field is absent: a
    // coord predating it says nothing about the invariant, and inferring the
    // breach from `occupied > configured_cap` ourselves would re-derive the
    // comparison coord documents as ITS to make (against `configured_cap`,
    // never `effective_cap`, which legitimately shrinks under in-flight work).
    const overCap = slots.occupancy_over_cap ?? 0;
    if (overCap > 0) {
      banners.push({
        code: "occupancy-over-cap",
        severity: "blocking",
        label: "Slot count exceeds the ceiling",
        detail:
          `coord counts ${slots.occupied} permit-holding proposal` +
          `${slots.occupied === 1 ? "" : "s"} against a global ceiling of ` +
          `${slots.configured_cap} — ${overCap} over, which ` +
          `is IMPOSSIBLE: the global semaphore is built once and never ` +
          `resized, so this count and the real semaphore have diverged. Every ` +
          `slot number on this tab comes from that count, so read them as ` +
          `suspect until it clears. This is a coord defect, not a capacity ` +
          `limit — it sat on a Prometheus gauge through three incidents ` +
          `before anything asserted it.`,
      });
    }
    if (slots.saturated && slots.queued_depth > 0) {
      const waited = slots.oldest_queued_wait_seconds ?? null;
      const { label, meaning, severity } = slotsBusy(slots);
      banners.push({
        code: "slots-saturated",
        severity,
        label,
        detail:
          `${slots.occupied}/${slots.effective_cap} slots occupied with ` +
          `${slots.queued_depth} proposal${slots.queued_depth === 1 ? "" : "s"} ` +
          `in line${waited !== null ? `, oldest waiting ${formatDuration(waited)}` : ""}. ` +
          meaning,
        coordReason: NO_RUNNER_SEEN[slots.cap_basis ?? ""]
          ? note(slots.cap_basis_reason)
          : null,
      });
    }
    // Per-repo starvation, at the fleet level. ORTHOGONAL to global saturation
    // in BOTH directions: free slots + starved repos is the case operators
    // misread as "coord is broken", and a saturated train can be starved at the
    // same time — freeing a slot does nothing for work the repo's OWN cap will
    // skip anyway.
    //
    // Keyed off `queued_blocked_by_cap`, the COUNT of proposals the dequeue
    // will skip, rather than off `at_repo_cap`. #1147 mirrored that field and
    // read it on the per-repo row but left this banner on the flag — the same
    // shape of error it was fixing. `at_repo_cap` is `in_flight >= cap`, so a
    // repo with 0 in flight and 3 queued against a cap of 2 has one proposal
    // skipped while the flag is (correctly) false, and this banner said nothing
    // at all. coord's own `compute_headline` had already corrected exactly this
    // in itself: *"gating on that flag alone left the partial case with no
    // headline at all — the exact stall this field was added to make legible."*
    //
    // Present-vs-absent, not truthy-vs-zero: coord ALWAYS serializes the field,
    // so a payload without it is an older producer saying nothing rather than
    // one asserting zero. With no count to read, fall back to the flag-keyed
    // banner verbatim — degrading to silence would lose today's signal against
    // that deploy.
    const repoSlotRows = slots.repos ?? [];
    const capCountKnown = repoSlotRows.some(
      (r) => typeof r.queued_blocked_by_cap === "number"
    );
    const capBlockedRepos = repoSlotRows.filter(
      (r) => (r.queued_blocked_by_cap ?? 0) > 0
    );
    const capBlocked = capBlockedRepos.reduce(
      (n, r) => n + (r.queued_blocked_by_cap ?? 0),
      0
    );
    // Derived from `repos[]` when coord omits the summary list: both fields are
    // optional on the wire, and keying the banner off one while the per-repo
    // reason keys off the other means a deploy that sends only one gives half
    // the signal.
    const atCap =
      slots.repos_at_cap ??
      repoSlotRows.filter((r) => r.at_repo_cap).map((r) => r.repo);

    if (capCountKnown && capBlocked > 0) {
      const names = capBlockedRepos.map((r) => r.repo);
      const narrowed = narrowedRepos(slots, names);
      // NOT gated on `slots.available > 0`. That guard was this banner's other
      // defect: a saturated train has `available === 0` by construction, so the
      // one banner saying "a free slot will not release these" was suppressed
      // exactly while `slots-saturated` sat above it. coord hit
      // the identical guard and fixed it on
      // 2026-08-25 — *"the saturated branch returned and stranded the per-repo
      // clause exactly when it mattered: false saturation forced `available` to
      // 0, which is also this branch's own guard."* Both causes can hold at
      // once, so both are said.
      const lead =
        slots.available > 0
          ? `${slots.available} slot${slots.available === 1 ? " is" : "s are"} ` +
            `free, but `
          : `Every global merge slot is busy — and even once one frees, `;
      // The threshold these repos are at or past. Naming
      // the configured limit when coord's A2 term has narrowed every one of
      // them is wrong twice over: wrong number, and it credits the fairness
      // filter for a candidate-CI hold whose remedy is a green run, not
      // patience.
      const capClause =
        narrowed.length > 0 && narrowed.length === capBlockedRepos.length
          ? `the reduced cap coord is enforcing for them`
          : `the limit of ${slots.per_repo_cap} per repository`;
      banners.push({
        code: "repo-cap-starved",
        severity: "waiting",
        label: "Repos at their per-repo cap",
        detail:
          `${lead}${capBlocked} waiting proposal${capBlocked === 1 ? "" : "s"} ` +
          `across ${names.length} repo${names.length === 1 ? "" : "s"} ` +
          `(${names.map(shortRepo).join(", ")}) ` +
          `${capBlocked === 1 ? "is" : "are"} skipped by the dequeue: ` +
          `${names.length === 1 ? "it is" : "they are"} at or past ${capClause}, ` +
          `so that work waits on ${names.length === 1 ? "its" : "their"} own ` +
          `in-flight proposals rather than on a merge slot.` +
          narrowedRepoNote(narrowed),
      });
    } else if (!capCountKnown && atCap.length > 0 && slots.available > 0) {
      // Legacy arm — a coord predating `queued_blocked_by_cap`. It claims
      // only what the flag says: a producer that tells us less must not make
      // the copy worse.
      //
      // Both sources of `atCap` are derived against each repo's EFFECTIVE cap,
      // so a repo coord's A2 term has narrowed appears here BELOW the configured
      // cap. Naming the configured limit as the count they "already hold" is
      // then wrong twice over: wrong threshold, and it credits the fairness
      // filter for a candidate-CI hold whose remedy is a green run, not patience.
      const narrowed = narrowedRepos(slots, atCap);
      const capClause =
        narrowed.length > 0 && narrowed.length === atCap.length
          ? `already hold the reduced cap coord is enforcing for them`
          : `already hold the limit of ${slots.per_repo_cap} in-flight proposals per repository`;
      banners.push({
        code: "repo-cap-starved",
        severity: "waiting",
        label: "Repos at their per-repo cap",
        detail:
          `${slots.available} slot${slots.available === 1 ? " is" : "s are"} ` +
          `free, but ${atCap.length} repo${atCap.length === 1 ? "" : "s"} ` +
          `(${atCap.map(shortRepo).join(", ")}) ${capClause}, ` +
          `so the dequeue skips their waiting work.${narrowedRepoNote(narrowed)}`,
      });
    }
  }

  // 3. The suppressed-train signature, independent of merge enablement:
  //    evaluation is
  //    fresh but nothing has landed in a long time. This is what "long pauses
  //    between merges" looks like when the cause is NOT per-PR.
  const EVAL_FRESH_SECS = 15 * 60;
  const MERGE_STALE_SECS = 60 * 60;
  if (
    sinceLastMergeSecs !== null &&
    sinceLastMergeSecs > MERGE_STALE_SECS &&
    sinceEvalSecs !== null &&
    sinceEvalSecs < EVAL_FRESH_SECS &&
    readyUnmergedCount > 0
  ) {
    banners.push({
      code: "suppressed-train",
      severity: "blocking",
      label: "Evaluating but not landing",
      detail:
        `Nothing has landed for ${formatDuration(sinceLastMergeSecs)}, but ` +
        `the predicate ran ${formatDuration(sinceEvalSecs)} ago and ` +
        `${readyUnmergedCount} PR${readyUnmergedCount === 1 ? " is" : "s are"} ` +
        `ready. coord is deciding and then not executing — the train is ` +
        `suppressed, not idle.`,
    });
  }

  // 4. Hydration off ⇒ every `pr_state` below may be a stale cache, so the
  //    per-repo verdicts cannot be trusted. Worth saying loudly.
  if (hydrationEnabled === false) {
    banners.push({
      code: "hydration-stale",
      severity: "blocking",
      label: "PR hydration disabled",
      detail:
        `coord has no GitHub app client configured, so cached PR state is ` +
        `never refreshed${
          staleBacklog ? ` (${staleBacklog} rows already overdue)` : ""
        }. Treat every verdict below as possibly stale.`,
    });
  } else if (staleBacklog !== null && staleBacklog > 0) {
    banners.push({
      code: "hydration-stale",
      severity: "waiting",
      label: "PR state refresh backlog",
      detail:
        `${staleBacklog} open PR row${staleBacklog === 1 ? "" : "s"} are past ` +
        `their refresh TTL. Their verdicts may lag GitHub by a reconcile tick.`,
    });
  }

  if (banners.length === 0 && !healthMissing) {
    banners.push({
      code: "healthy",
      severity: "info",
      label: activeRepoCount > 0 ? "Train running" : "Train idle",
      detail:
        activeRepoCount > 0
          ? `${inFlightCount} proposal${inFlightCount === 1 ? "" : "s"} in ` +
            `flight across ${activeRepoCount} repo` +
            `${activeRepoCount === 1 ? "" : "s"}. Last land ` +
            `${formatDuration(sinceLastMergeSecs)} ago.`
          : `No proposals in flight. Last land ` +
            `${formatDuration(sinceLastMergeSecs)} ago — the pause is on the ` +
            `PR side, not the train's.`,
    });
  }

  return {
    lastMergedAt,
    sinceLastMergeSecs,
    lastPredicateEvalAt,
    leaseFresh,
    leaseAgeSecs,
    hydrationEnabled,
    staleBacklog,
    dryRunRepos: mergeBlockedRepos,
    readyUnmergedCount,
    readyUnmergedMaxAgeSecs,
    activeRepoCount,
    inFlightCount,
    slots,
    banners,
    healthMissing,
    churn,
  };
}

// ----------------------------------------------------------------------------
// Per-repo rows
// ----------------------------------------------------------------------------

interface Leg {
  proposal: ProposalDetail;
  branch: string;
  ciRunUrl: string | null;
  overlapPaths: string[];
}

/**
 * Fold the merge queue, the open-PR list, and train health into one row per
 * repo.
 *
 * A repo appears if the train has ANY signal for it: an in-flight or parked
 * proposal, an open PR, a ready-unmerged entry, or suppressed merges. Repos with
 * nothing at all are omitted rather than rendered as empty idle rows.
 */
export function buildRepoTrainRows(
  proposals: ProposalDetail[],
  prs: PrRow[],
  health: TrainHealth | null,
  now: number = Date.now(),
  /** `undefined` until coord first answers; `figures` says why. */
  economicsByRepo: Record<string, MergeEconomics> | undefined = undefined,
  figures: MergeFiguresRead = NOTHING_READ
): RepoTrainRow[] {
  const inFlightLegs = new Map<string, Leg[]>();
  const parkedLegs = new Map<string, Leg[]>();
  const lastTouch = new Map<string, string>();
  /**
   * `repo@head_sha` → the status of the in-flight proposal at that head.
   * coord's own join key for linking a PR to its proposal, and the input the
   * merge-status fallback needs to avoid accusing the orchestrator of stalling
   * on PRs the train is actively working.
   */
  const proposalByHead = new Map<string, LinkedProposal>();
  /** `repo@head_sha` → why the train skips the attempt at that head. */
  const skippedByHead = new Map<string, PauseReasonCode>();

  for (const p of proposals) {
    if (TERMINAL.has(p.status)) continue;
    for (const r of p.repos ?? []) {
      const leg: Leg = {
        proposal: p,
        branch: r.branch,
        ciRunUrl: r.ci_run_url ?? null,
        overlapPaths: r.overlap_paths ?? [],
      };
      if (PARKED.has(p.status)) {
        push(parkedLegs, r.repo, leg);
      } else if (isSkippedAttempt(p)) {
        // The train moves on without it, so it does not make the repo busy.
        const head = `${r.repo}@${r.head_sha}`;
        if (p.repos.length === 1) {
          skippedByHead.set(
            head,
            p.park_reason === "draft" ? "draft" : "conflicts"
          );
        } else if (!skippedByHead.has(head)) {
          // The change's own reason, where there is one, says more.
          skippedByHead.set(head, "bundle-skipped");
        }
      } else {
        // IN_FLIGHT, or an unrecognised non-terminal status — see TERMINAL.
        push(inFlightLegs, r.repo, leg);
        // Age from `created_at`, mirroring coord's `proposal_age` basis.
        proposalByHead.set(`${r.repo}@${r.head_sha}`, {
          status: p.status,
          ageSecs: secsSince(p.created_at, now),
        });
      }
      // Last train touch spans BOTH sets: a repo whose only recent proposal
      // died in conflict has still been worked on, and saying "no activity"
      // would be wrong.
      const prev = lastTouch.get(r.repo);
      if (prev === undefined || isAfter(p.updated_at, prev)) {
        lastTouch.set(r.repo, p.updated_at);
      }
    }
  }

  const prsByRepo = new Map<string, PrRow[]>();
  for (const pr of prs) {
    // Merged/closed rows are history — they describe no pause.
    if (pr.pr_state === "merged" || pr.pr_state === "closed") continue;
    push(prsByRepo, pr.repo, pr);
  }

  const readyByRepo = new Map<string, ReadyUnmergedPr[]>();
  for (const r of health?.ready_unmerged?.prs ?? []) {
    push(readyByRepo, r.repo, r);
  }

  const dryRunRepos = new Set(health?.dry_run?.repos ?? []);

  const slots = health?.slots ?? null;
  const slotsByRepo = new Map<string, RepoSlotSaturation>();
  for (const r of slots?.repos ?? []) slotsByRepo.set(r.repo, r);

  const repos = new Set<string>([
    // Every repo with a live, parked or skipped attempt.
    ...lastTouch.keys(),
    ...prsByRepo.keys(),
    ...readyByRepo.keys(),
    ...dryRunRepos,
    // A repo with only QUEUED proposals has no in-flight leg and may have no
    // open-PR row yet, but it is precisely the starved repo this tab exists to
    // surface — so coord's slot view seeds the row set too.
    ...slotsByRepo.keys(),
  ]);

  const rows: RepoTrainRow[] = [];
  for (const repo of repos) {
    const inFlight = inFlightLegs.get(repo) ?? [];
    const parked = parkedLegs.get(repo) ?? [];
    const repoPrs = prsByRepo.get(repo) ?? [];
    // A PR coord has LANDED at its current head is never "ready but
    // unlanded", whatever coord's health read still says about it.
    //
    // `ready_unmerged` is built from the FROZEN signals — coord's
    // `looks_ready` reads `merge_state_status` / the CI rollup /
    // `required_checks_satisfied` and carries no land-stamp term at all — so a
    // phantom-open whose signals froze CLEAN and green enters that list and
    // `deriveReasons` then pushes `orchestrator-stalled`: `blocking`, rank 3,
    // "The train should have taken it." That is the loudest wrong answer this
    // change exists to remove, and it would have outranked and out-shouted the
    // new `info` chip rather than being replaced by it.
    //
    // The `landed-open` token is the discriminator coord does have, so filter
    // on it here. Deliberately keyed on the PR's OWN row (not on the health
    // entry, which carries no verdict): absent a row, or absent the token,
    // nothing is filtered — the alarm keeps firing, which is the right
    // direction for an alarm.
    //
    // `terminal-proposal-held` is exonerated the same way and for the same
    // reason: its frozen signals are CLEAN and green too, but coord has
    // diagnosed a HELD terminal proposal it will not re-cut. Leaving it in
    // `ready` would re-raise exactly the `orchestrator-stalled` alarm the
    // token was split out of `ready-but-unlanded` to stop raising, and would
    // duplicate the PR under its own `terminal-proposal-held` reason.
    const notStalledPrNumbers = new Set(
      repoPrs
        .filter(
          (p) =>
            NOT_STALLED_STATUSES.has(effectiveMergeStatus(p, null)) ||
            reasonForRow(p) !== null ||
            skippedByHead.has(`${p.repo}@${p.head_sha}`)
        )
        .map((p) => p.pr_number)
    );
    const ready = (readyByRepo.get(repo) ?? [])
      .filter((r) => !notStalledPrNumbers.has(r.pr_number))
      .sort((a, b) => (b.age_seconds ?? 0) - (a.age_seconds ?? 0));

    const repoSlots = slotsByRepo.get(repo) ?? null;
    const activity = deriveActivity(inFlight, slots, repoSlots, now);
    const frozenDryRun = dryRunRepos.has(repo);
    const reasons = deriveReasons({
      repoPrs,
      parked,
      ready,
      frozenDryRun,
      hasInFlight: inFlight.length > 0,
      slots,
      repoSlots,
      queuedLegs: inFlight.filter((l) => isInLine(l.proposal)).length,
      proposalByHead,
      skippedByHead,
    });

    // The rawest "why": the newest parked proposal's error text. Redacted —
    // coord embeds the failing clone URL, credentials and all.
    const newestParked = parked
      .slice()
      .sort(
        (a, b) =>
          Date.parse(b.proposal.updated_at) - Date.parse(a.proposal.updated_at)
      )[0];
    // `||` not `??`: an empty-string `error` is not nullish, so `??` would let
    // it win the chain and suppress the real fallback text.
    const lastError =
      redactSecrets(newestParked?.proposal.error ?? null) ||
      redactSecrets(
        ready.find((r) => r.latest_proposal_error)?.latest_proposal_error ??
          null
      ) ||
      null;

    const severity: PauseSeverity = reasons.some(
      (r) => r.severity === "blocking"
    )
      ? "blocking"
      : reasons.some((r) => r.severity === "waiting")
        ? "waiting"
        : "info";

    rows.push({
      repo,
      repoShort: shortRepo(repo),
      activity,
      reasons,
      readyUnmerged: ready,
      lastError,
      lastActivityAt: lastTouch.get(repo) ?? null,
      openPrCount: repoPrs.length,
      inFlightCount: inFlight.length,
      conflictCount: parked.filter((l) => l.proposal.status === "conflict")
        .length,
      frozenDryRun,
      headline: headlineFor(activity, reasons, repoPrs.length),
      severity,
      // `economicsFor`, not a direct index: coord keys by `owner/name` while
      // some row sources carry the short name, and the severity model already
      // resolves that — one normalizer, not two.
      churn: economicsByRepo
        ? deriveRepoChurn(economicsFor(repo, economicsByRepo))
        : unreadChurn(figures),
      pace: economicsByRepo
        ? deriveMergePace(economicsFor(repo, economicsByRepo))
        : unreadFigure("merge pace", figures),
      queueTime: economicsByRepo
        ? deriveQueueTime(economicsFor(repo, economicsByRepo))
        : unreadBacklog(figures),
    });
  }

  return rows.sort(compareRepoRows);
}

/** A finite number as coord served it; anything else is UNKNOWN. */
function measured(v: number | null | undefined): number | null {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}

/** A non-blank note, or null. */
function note(v: string | null | undefined): string | null {
  return typeof v === "string" && v.trim() ? v.trim() : null;
}

/** The page has not asked for the merge figures, or still waits for them. */
const NOTHING_READ: MergeFiguresRead = { readAt: null, missed: 0 };

/** What a merge figure says while coord has never answered: the first reading
 *  is still on its way, or it failed. */
export function unreadFigure(
  name: string,
  { missed }: MergeFiguresRead
): { text: string; detail: string } {
  return missed === 0
    ? {
        text: `${name}: still reading`,
        detail: "Coord has not answered yet. The page asks again every minute.",
      }
    : {
        text: `${name} could not be read`,
        detail: "Coord did not answer. The page asks again every minute.",
      };
}

/**
 * The four per-repo churn readings from one economics row. An absent row
 * (coord served nothing for the repo, or the read failed) is all-unknown with
 * a note saying so — a `—` with no explanation is a dead end on hover.
 */
export function deriveRepoChurn(
  econ: MergeEconomics | undefined
): RepoCandidateChurn {
  if (!econ) {
    const absent = "coord served no merge economics for this repo";
    return {
      greenDiscarded: { value: null, note: absent },
      baseMoveDiscards: { value: null, note: absent },
      ciMinutesPerLand: { value: null, note: absent },
      proposalAgeAtLandP90: { value: null, note: absent },
    };
  }
  const coverage = note(econ.coverage_note);
  const ageBasis = note(econ.proposal_age_at_land_basis);
  const ageSamples = measured(econ.proposal_age_at_land_sample_size);
  const ageP90 = measured(econ.proposal_age_at_land_p90_secs);
  return {
    greenDiscarded: {
      value: measured(econ.green_candidates_discarded),
      note: note(econ.green_candidates_discarded_basis) ?? coverage,
    },
    baseMoveDiscards: {
      value: measured(econ.base_mismatch_discards),
      note: note(econ.base_mismatch_discards_basis) ?? coverage,
    },
    ciMinutesPerLand: ciMinutesReading(econ),
    proposalAgeAtLandP90: {
      // A negative age is coord clock skew, not a fast land: UNKNOWN.
      value: ageP90 !== null && ageP90 >= 0 ? ageP90 : null,
      note: proposalAgeNote(econ, ageP90, ageSamples, ageBasis),
    },
  };
}

/** The merge train's test time per land, with the two parts it is made of. */
function ciMinutesReading(econ: MergeEconomics): ChurnReading {
  const total = measured(econ.second_slot?.total_ci_minutes_per_land);
  const last = measured(econ.candidate_ci_minutes_per_land);
  if (total === null) {
    const why =
      econ.lands_in_window === 0
        ? "nothing landed in the time coord looked at"
        : (note(econ.second_slot?.total_ci_minutes_per_land_basis)?.replace(
            /^null — /,
            ""
          ) ?? "coord sent no reason");
    return {
      value: null,
      note:
        last === null
          ? `Unknown: ${why}.`
          : `The sum is unknown: ${why}. Test runs right before landing alone took ${formatChurnValue(last)} CI minutes per landed change.`,
    };
  }
  const sum = `${formatChurnValue(total)} CI minutes per landed change in the merge train`;
  const notCounted = "Tests on the pull request's own branch are not counted.";
  if (total === 0) {
    return {
      value: total,
      note: `${sum}: coord saw no finished test run. ${notCounted}`,
    };
  }
  if (last === null) {
    return {
      value: total,
      note: `${sum}. Coord did not say how it splits into test runs right before landing and test runs started early. ${notCounted}`,
    };
  }
  // From the rounded figures, so that the two parts add up to the sum.
  const early = (Math.round(total * 10) - Math.round(last * 10)) / 10;
  return {
    value: total,
    note:
      early <= 0
        ? `${sum}. It was for test runs right before landing; test runs started early have no measurable part. ${notCounted}`
        : `${sum}: ${formatChurnValue(last)} for test runs right before landing and ${formatChurnValue(early)} for test runs started early, while the changes ahead were still waiting. The early part is somewhat too high, because it counts every workflow from start to end. ${notCounted}`,
  };
}

function unreadChurn(figures: MergeFiguresRead): RepoCandidateChurn {
  const unread = { value: null, note: unreadFigure("", figures).detail };
  return {
    greenDiscarded: unread,
    baseMoveDiscards: unread,
    ciMinutesPerLand: unread,
    proposalAgeAtLandP90: unread,
  };
}

/** `8 h`, `1 h 51 min`, `57 min`; `round` says which way a part minute goes. */
function hoursAndMinutes(secs: number, round: (n: number) => number): string {
  const total = Math.max(1, round(secs / 60));
  const h = Math.floor(total / 60);
  const m = total % 60;
  if (h === 0) return `${m} min`;
  return m === 0 ? `${h} h` : `${h} h ${m} min`;
}

/** How often the train merges, beside how long its merge tests take. */
export function deriveMergePace(econ: MergeEconomics | undefined): MergePace {
  const lands = measured(econ?.lands_in_window);
  const hours = measured(econ?.window_hours);
  if (lands === null || hours === null || hours <= 0) {
    return {
      text: "merge pace unknown",
      detail:
        "Coord did not say how many changes the train merged in this repository.",
    };
  }
  const p90 = measured(econ?.candidate_ci_p90_secs);
  const runs = measured(econ?.sample_size);
  const test = p90 !== null && p90 > 0 ? hoursAndMinutes(p90, Math.ceil) : null;
  const pace =
    lands > 0
      ? `train merges every ${hoursAndMinutes((hours * 3600) / lands, Math.round)}`
      : `train merged nothing in ${hours} h`;
  const count =
    `${lands} ${lands === 1 ? "change" : "changes"} merged by the train ` +
    `in the last ${hours} hours.`;
  const backing =
    runs === null ? "" : ` (${runs} ${runs === 1 ? "run" : "runs"})`;
  return {
    text: `${pace}, ${test === null ? "test time unknown" : `most tests take under ${test}`}`,
    detail:
      test === null
        ? `${count} Coord measured no merge test run in that time.`
        : `${count} 9 of 10 merge test runs finished within ${test}${backing}.`,
  };
}

function unknownQueueTime(text: string, why: string): QueueTime {
  return {
    text,
    numbers: why,
    detail: why,
    over: false,
    days: null,
    limit: null,
  };
}

function unreadBacklog(figures: MergeFiguresRead): QueueTime {
  const { text, detail } = unreadFigure("backlog", figures);
  return unknownQueueTime(text, detail);
}

const daysText = (n: number): string => `${n} ${n === 1 ? "day" : "days"}`;

/** `47`, `3.3`; two decimals only where one would hide which side of the limit
 *  it is on. */
function roundedDays(days: number, limit: number): number {
  const shown = days >= 10 ? Math.round(days) : Number(days.toFixed(1));
  return shown === limit && days !== limit ? Number(days.toFixed(2)) : shown;
}

/** What coord's limit asks for, in the hover text of every backlog. */
const limitMeaning = (limit: number): string =>
  `Above ${daysText(limit)} coord asks for no new pull requests here; new work ` +
  `goes into shared branches, which this number does not count.`;

/**
 * A repository's backlog in days, beside the limit coord sets itself. `null`
 * where changes land without pull requests, so that a backlog says nothing.
 */
export function deriveQueueTime(
  econ: MergeEconomics | undefined
): QueueTime | null {
  const q = econ?.repo_intake;
  if (!q) {
    return unknownQueueTime(
      "backlog unknown",
      "Coord sent no backlog for this repository."
    );
  }
  if (q.basis === "lands_without_prs") return null;
  const days = measured(q.backlog_days);
  const limit = measured(q.max_days);
  const open = measured(q.open_nondraft_prs);
  const perDay = measured(q.lands_per_day);
  const window = measured(q.window_days);
  if (
    q.verdict === "UNKNOWN" ||
    days === null ||
    limit === null ||
    open === null ||
    perDay === null ||
    window === null
  ) {
    const reason = note(q.reason)?.replaceAll("_", " ");
    return unknownQueueTime(
      "backlog unknown",
      `Coord could not count the open pull requests or the landed changes of ` +
        `this repository${reason ? ` (${reason})` : ""}.`
    );
  }
  const shown = roundedDays(days, limit);
  const numbers =
    `${open} open pull ${open === 1 ? "request" : "requests"}, ` +
    `${Number(perDay.toFixed(1))} landed a day over the last ${daysText(window)}.` +
    // Coord divides by this floor, so the two numbers do not give the days.
    (perDay < 1 ? " Coord counts at least one landing a day." : "");
  return {
    text:
      `${perDay === 0 ? `nothing landed in ${daysText(window)}, ` : ""}` +
      `backlog takes ${daysText(shown)}, limit ${daysText(limit)}`,
    numbers,
    detail: `${numbers} ${limitMeaning(limit)}`,
    over: q.verdict === "HOLD",
    days: shown,
    limit,
  };
}

export interface BacklogBadge {
  text: string;
  tone: "waiting" | "muted";
  /** Every repository with its numbers, and what the limit means. */
  title: string;
}

/** How many repositories over the limit the badge names. */
const NAMED_BACKLOGS = 4;

/** The backlog of all repositories in one badge, the longest first. */
export function deriveBacklogBadge(
  economicsByRepo: Record<string, MergeEconomics>,
  figures: MergeFiguresRead
): BacklogBadge {
  const { readAt, missed } = figures;
  if (readAt === null) {
    const { text, detail } = unreadFigure("backlog", figures);
    return { text, tone: missed === 0 ? "muted" : "waiting", title: detail };
  }
  const answered = Object.keys(economicsByRepo).length > 0;
  const all: { repo: string; q: QueueTime }[] = [];
  for (const [repo, econ] of Object.entries(economicsByRepo)) {
    const q = deriveQueueTime(econ);
    if (q) all.push({ repo: shortRepo(repo), q });
  }
  // Unknown ones last: they have no place in an order by length.
  all.sort((a, b) => (b.q.days ?? -1) - (a.q.days ?? -1));
  const counted = all.filter(({ q }) => q.days !== null);
  const over = counted.filter(({ q }) => q.over);

  const limits = new Set(counted.map(({ q }) => q.limit));
  const [limit] = limits;
  const oneLimit = limits.size === 1 && limit != null ? limit : null;
  const limitName = oneLimit === null ? "limit" : `${oneLimit}-day limit`;

  const unknown = all.length - counted.length;
  const notKnown = unknown > 0 ? `; ${unknown} unknown` : "";

  let text: string;
  if (all.length === 0 && answered) {
    text = "no backlog to count";
  } else if (counted.length === 0) {
    text = "backlog unknown";
  } else if (over.length === 0) {
    text = `no backlog over the ${limitName}${notKnown}`;
  } else {
    const named = over
      .slice(0, NAMED_BACKLOGS)
      .map(({ repo, q }, i) =>
        i === 0 ? `${repo} ${daysText(q.days!)}` : `${repo} ${q.days}`
      );
    const more = over.length - named.length;
    text =
      `backlog over the ${limitName}: ${named.join(", ")}` +
      (more > 0 ? `, and ${more} more` : "") +
      notKnown;
  }

  const stale = missed >= 2;
  if (stale) text += ` · not read since ${clockTime(readAt)}`;
  else if (counted.length > 0) text += ` · read ${clockTime(readAt)}`;

  return {
    text,
    tone: over.length > 0 || stale ? "waiting" : "muted",
    title:
      all.length === 0
        ? answered
          ? "Changes land without pull requests in every repository."
          : "Coord sent no backlog for any repository."
        : [
            ...all.map(({ repo, q }) => `${repo}: ${q.text}. ${q.numbers}`),
            ...(oneLimit === null ? [] : [limitMeaning(oneLimit)]),
          ].join("\n"),
  };
}

/** The one line that dates every merge figure of the Train tab. */
export function mergeFiguresLine(figures: MergeFiguresRead): {
  text: string;
  waiting: boolean;
} {
  const { readAt, missed } = figures;
  if (readAt === null) {
    const { text } = unreadFigure("merge figures", figures);
    return { text, waiting: missed > 0 };
  }
  // One missed reading is ordinary; two mean the figures are over 10 minutes old.
  return missed >= 2
    ? {
        text: `merge figures not read since ${clockTime(readAt)}`,
        waiting: true,
      }
    : { text: `merge figures read ${clockTime(readAt)}`, waiting: false };
}

/**
 * The hover for the proposal→land p90: how many lands back it, then coord's
 * basis — a p90 over two lands reads very differently from one over forty.
 * A coord that never SERVED the field says so, rather than borrowing the
 * candidate-CI coverage note, which is about something else.
 */
function proposalAgeNote(
  econ: MergeEconomics,
  p90: number | null,
  samples: number | null,
  basis: string | null
): string {
  if (econ.proposal_age_at_land_p90_secs === undefined && basis === null) {
    return "coord did not serve proposal→land age for this repo (its build predates the field)";
  }
  if (p90 !== null && p90 < 0) {
    return `coord served a negative age (${p90} s) — clock skew, shown as unknown`;
  }
  // Only an explicit null means "nothing landed"; a malformed value that
  // `measured` rejected is unreadable, not empty.
  if (
    econ.proposal_age_at_land_p90_secs === null &&
    samples === null &&
    basis === null
  ) {
    return "nothing landed in the window";
  }
  const lands =
    samples === null ? null : `${samples} land${samples === 1 ? "" : "s"}`;
  if (lands && basis) return `${lands} — ${basis}`;
  return lands ?? basis ?? "coord served no basis for proposal→land age";
}

/**
 * Render one churn reading: the number, or `—` for UNKNOWN. A ratio keeps one
 * decimal (`47.4` train CI min / land); a count prints whole.
 */
export function formatChurnValue(value: number | null): string {
  if (value === null) return "—";
  return Number.isInteger(value) ? String(value) : value.toFixed(1);
}

function push<K, V>(m: Map<K, V[]>, k: K, v: V): void {
  const cur = m.get(k);
  if (cur) cur.push(v);
  else m.set(k, [v]);
}

function activityLabel(p: ProposalDetail): string {
  if (p.status === "queued" && !isInLine(p)) {
    return stackWaitWords(p) ?? "Held by the merge train";
  }
  return ACTIVITY_LABEL[p.status as TrainActivityKind] ?? p.status;
}

function deriveActivity(
  inFlight: Leg[],
  slots: SlotSaturation | null,
  repoSlots: RepoSlotSaturation | null,
  now: number
): TrainActivity {
  if (inFlight.length === 0) {
    return {
      kind: "idle",
      label: ACTIVITY_LABEL.idle,
      detail: "No proposal in flight",
      since: null,
      dwellSecs: null,
      proposalId: null,
      branch: null,
      ciRunUrl: null,
      overlapPaths: [],
      behind: 0,
      requeueCount: 0,
    };
  }

  // Most-advanced phase wins; ties break to the most recently updated leg.
  // `inFlight` is non-empty here, so `reduce` without a seed is total — and it
  // avoids the `sort()[0]` shape that `noUncheckedIndexedAccess` (correctly)
  // types as possibly-undefined.
  const driver = inFlight.reduce((best, leg) => {
    const rank =
      (PHASE_RANK[leg.proposal.status] ?? 0) -
      (PHASE_RANK[best.proposal.status] ?? 0);
    if (rank !== 0) return rank > 0 ? leg : best;
    return isAfter(leg.proposal.updated_at, best.proposal.updated_at)
      ? leg
      : best;
  });

  const p = driver.proposal;
  const kind = p.status as TrainActivityKind;
  const dwellSecs = secsSince(p.updated_at, now);

  let detail: string;
  switch (p.status) {
    case "landing":
      detail = `Fast-forwarding ${driver.branch} onto main`;
      break;
    case "awaiting-ci":
      detail = `Candidate CI running on ${driver.branch}`;
      break;
    case "speculative-ci":
      detail = `Speculative CI on ${driver.branch}, stacked on an unlanded predecessor`;
      break;
    case "dry-rebasing":
      detail = `Trial-rebasing ${driver.branch} onto current main`;
      break;
    case "blocked-by-overlap":
      detail = driver.overlapPaths.length
        ? `Serialized behind an in-flight proposal touching ${driver.overlapPaths
            .slice(0, 3)
            .join(", ")}${
            driver.overlapPaths.length > 3
              ? ` +${driver.overlapPaths.length - 3} more`
              : ""
          }`
        : "Serialized behind an overlapping in-flight proposal";
      break;
    case "queued":
      if (!isInLine(p)) {
        detail = stackWaitWords(p)
          ? "The merge train takes it once that change has landed"
          : `Coord names the reason "${redactSecrets(p.park_reason)}"`;
        break;
      }
      // Name the ACTUAL constraint. "Waiting for a merge slot" alone leaves an
      // operator unable to tell a busy train from a fairness skip — the two
      // have completely different fixes (raise the cap vs wait for this repo's
      // own in-flight work to finish).
      if (repoSlots?.at_repo_cap && slots) {
        const eff = effectiveRepoCap(repoSlots, slots);
        detail =
          `Accepted, but skipped by the dequeue: this repo is at its ` +
          `per-repo cap (${repoSlots.in_flight}/${eff.cap} in flight)` +
          `${slots.available > 0 ? `, despite ${slots.available} free global slot${slots.available === 1 ? "" : "s"}` : ""}` +
          narrowedCapNote(eff.narrowed, slots.per_repo_cap);
      } else if (slots?.saturated) {
        detail =
          `Accepted, waiting for a merge slot — all ${slots.effective_cap} ` +
          `are busy (${slots.queued_depth} in line fleet-wide)`;
      } else {
        detail = `Accepted, waiting for a merge slot`;
      }
      break;
    default:
      detail = driver.branch;
  }

  return {
    kind,
    label: activityLabel(p),
    detail,
    since: p.updated_at,
    dwellSecs,
    proposalId: p.proposal_id,
    branch: driver.branch,
    ciRunUrl: driver.ciRunUrl,
    overlapPaths: driver.overlapPaths,
    behind: inFlight.length - 1,
    requeueCount: p.requeue_count ?? 0,
  };
}

/**
 * Threshold past which a `conflicts` verdict is reported as a STRAND rather
 * than a fresh conflict.
 *
 * coord re-proposes a conflicting PR indefinitely, so the newest proposal is
 * always minutes old even for a PR stranded for weeks — `conflict_age_secs` is
 * the only field that separates the two, and it is absent on older coord
 * deploys (treat absence as "no evidence", never as "not stranded").
 */
const STRAND_SECS = 24 * 60 * 60;

/**
 * Best-effort label for a coord token this bundle has no copy for: kebab-case
 * to a sentence, matching how `PrsTable`'s `mergeStatusLabel` already renders
 * an unknown badge. Deliberately mechanical — inventing prose for a token
 * whose meaning we do not know would be a guess presented as a diagnosis.
 */
function humanizeToken(status: string): string {
  const words = status.replace(/[-_]+/g, " ").trim();
  if (!words) return "Unknown status";
  return words.charAt(0).toUpperCase() + words.slice(1);
}

function deriveReasons(args: {
  repoPrs: PrRow[];
  parked: Leg[];
  ready: ReadyUnmergedPr[];
  frozenDryRun: boolean;
  hasInFlight: boolean;
  slots: SlotSaturation | null;
  repoSlots: RepoSlotSaturation | null;
  /** Count of this repo's `queued` legs seen in the merge queue — the
   *  fallback when coord omits the per-repo slot breakdown. */
  queuedLegs: number;
  proposalByHead: Map<string, LinkedProposal>;
  skippedByHead: Map<string, PauseReasonCode>;
}): PauseReason[] {
  const {
    repoPrs,
    ready,
    frozenDryRun,
    hasInFlight,
    slots,
    repoSlots,
    queuedLegs,
    proposalByHead,
    skippedByHead,
  } = args;
  const reasons: PauseReason[] = [];

  // `slots.repos` is optional on the wire. When coord omits it we still know
  // this repo's queued legs from the merge queue, so a saturated fleet is not
  // silently reported as "this repo has nothing waiting" — absence of the
  // per-repo breakdown must not read as absence of a backlog.
  const queuedHere = repoSlots?.queued ?? queuedLegs;

  // Capacity first — when the train has no room for this repo, the per-PR
  // states below are not what is holding it up.
  if (repoSlots?.at_repo_cap && slots) {
    const eff = effectiveRepoCap(repoSlots, slots);
    reasons.push({
      code: "repo-cap-starved",
      severity: "waiting",
      label: eff.narrowed ? "At narrowed per-repo cap" : "At per-repo cap",
      detail:
        `This repo already holds ${repoSlots.in_flight} in-flight proposal` +
        `${repoSlots.in_flight === 1 ? "" : "s"}, its cap ` +
        `${
          eff.narrowed
            ? `(${eff.cap}, narrowed from the usual ${slots.per_repo_cap} per repository)`
            : `(${eff.cap} per repository)`
        }. The dequeue SKIPS ` +
        `its remaining ${repoSlots.queued} waiting proposal` +
        `${repoSlots.queued === 1 ? "" : "s"} ` +
        `${eff.narrowed ? "until its candidate CI recovers" : "until one finishes"} — ` +
        `${
          slots.available > 0
            ? `even though ${slots.available} global slot` +
              `${slots.available === 1 ? " is" : "s are"} free. ` +
              `${
                eff.narrowed
                  ? `coord has TEMPORARILY narrowed this repo's cap because its ` +
                    `recent candidate CI has been failing repeatedly; it widens ` +
                    `again on its own as candidate CI recovers. Not the fairness ` +
                    `filter, and not a fault.`
                  : `This is the fairness filter working as designed, not a fault.`
              }`
            : `and every global slot is busy too.`
        }`,
      prCount: repoSlots.queued,
      oldestSecs: repoSlots.oldest_queued_wait_seconds ?? null,
      prNumbers: [],
    });
  } else if (slots?.saturated && queuedHere > 0) {
    reasons.push({
      code: "slots-saturated",
      severity: "waiting",
      label: "Waiting for a slot",
      detail:
        `All ${slots.effective_cap} global merge slot` +
        `${slots.effective_cap === 1 ? " is" : "s are"} occupied, so this ` +
        `repo's ${queuedHere} waiting proposal` +
        `${queuedHere === 1 ? "" : "s"} cannot be dispatched. ` +
        `Fleet-wide, ${slots.queued_depth} wait in line for the merge train.`,
      prCount: queuedHere,
      oldestSecs: repoSlots?.oldest_queued_wait_seconds ?? null,
      prNumbers: [],
    });
  }

  // The PARTIAL cap case, which neither arm above can state.
  //
  // `at_repo_cap` is scoped to the HEAD of this repo's queue by coord's own
  // definition, so a repo whose first proposal is admitted while three behind
  // it wait on the same cap reports `at_repo_cap: false` — and the arms above
  // then say either nothing at all (slots free) or "waiting for a slot" (slots
  // busy), which points at the global semaphore for work its OWN cap is
  // skipping. Freeing a global slot does not release these.
  //
  // A separate `if`, not another `else if`: when `at_repo_cap` is true the arm
  // above already tells the whole story and this would only repeat it, but the
  // saturated case is genuinely two causes at once and deserves both.
  const blockedBehind = repoSlots?.queued_blocked_by_cap ?? 0;
  if (slots && repoSlots && !repoSlots.at_repo_cap && blockedBehind > 0) {
    const eff = effectiveRepoCap(repoSlots, slots);
    reasons.push({
      code: "queued-behind-repo-cap",
      severity: "waiting",
      label: eff.narrowed
        ? "Held behind a narrowed per-repo cap"
        : "Held behind the per-repo cap",
      detail:
        `This repo's next proposal is admitted, but ${blockedBehind} of its ` +
        `${repoSlots.queued} waiting proposal` +
        `${repoSlots.queued === 1 ? "" : "s"} sit behind its own per-repo cap ` +
        `${
          eff.narrowed
            ? `(${eff.cap}, narrowed from the usual ${slots.per_repo_cap} per repository)`
            : `(${eff.cap} per repository)`
        } and will be skipped on the next tick. ` +
        `Freeing a global slot does NOT release them` +
        `${
          eff.narrowed
            ? ` — and neither does this repo's in-flight work finishing, while ` +
              `the cap stays narrowed; it widens again on its own as candidate ` +
              `CI recovers.`
            : `; they move as this repo's own in-flight work finishes.`
        }`,
      prCount: blockedBehind,
      oldestSecs: repoSlots.oldest_queued_wait_seconds ?? null,
      prNumbers: [],
    });
  }

  if (frozenDryRun) {
    reasons.push({
      code: "dry-run-freeze",
      severity: "blocking",
      label: "Merges suppressed",
      detail:
        "coord evaluates every PR in this repo and then suppresses the " +
        "merge, so nothing will land. Either merges are switched off for " +
        "this repo or paused tenant-wide (Merge settings → the repo card, or " +
        "the tenant pause), or the tenant has never enabled auto-merge.",
      prCount: 0,
      oldestSecs: null,
      prNumbers: [],
    });
  }

  // Bucket open PRs by verdict.
  const buckets = new Map<PauseReasonCode, PrRow[]>();
  // Verdicts this bundle has no mapping for, keyed by the RAW coord token so
  // two different unknown tokens stay two distinguishable rows rather than
  // collapsing into one uninterpretable pile.
  const unmapped = new Map<string, PrRow[]>();
  for (const pr of repoPrs) {
    // Prefer coord's own `proposal_status`; fall back to the queue join on
    // `(repo, head_sha)` for coord deploys that emit neither verdict field.
    const linked: LinkedProposal | null = pr.proposal_status
      ? { status: pr.proposal_status, ageSecs: pr.proposal_age_secs ?? null }
      : (proposalByHead.get(`${pr.repo}@${pr.head_sha}`) ?? null);
    const status = effectiveMergeStatus(pr, linked);
    let code = reasonForRow(pr) ?? STATUS_TO_REASON[status];
    // Coord calls a skipped attempt `ready` too; its reason to skip is truer.
    const head = `${pr.repo}@${pr.head_sha}`;
    if (!code && PROGRESS_STATUSES.has(status) && !proposalByHead.has(head)) {
      code = skippedByHead.get(head);
    }
    if (!code) {
      // NOT `continue`. `STATUS_TO_REASON` is keyed on bare `string` and
      // explicitly partial, so nothing makes it complete against a coord newer
      // than this bundle — `MergeStatusToken` went over a month without
      // `repo-unreachable` and no build ever broke over it. Dropping the PR
      // here would erase it from the breakdown entirely, leaving the operator
      // a train that is visibly stalled with no reason stated at all: strictly
      // worse than a vague reason, because there is nothing to chase.
      //
      // `ready`/`queued` are absent from the map on purpose (they are
      // progress, not a pause) and must not be swept in here.
      if (!PROGRESS_STATUSES.has(status)) push(unmapped, status, pr);
      continue;
    }
    // Promote a long-lived conflict to a strand — a different problem with a
    // different fix (the PR needs a human, not another rebase attempt).
    if (
      code === "conflicts" &&
      pr.conflict_age_secs != null &&
      pr.conflict_age_secs > STRAND_SECS
    ) {
      code = "conflict-strand";
    }
    push(buckets, code, pr);
  }

  for (const [code, bucketPrs] of buckets) {
    let prsIn = bucketPrs;
    // The orchestrator-stalled bucket is enriched below from health, which has
    // a real readiness-onset clock. Skip the generic path only for the PRs
    // health ALREADY covers — coord's `ready_unmerged` is tenant-scoped and
    // may be narrower than this bucket, and dropping the whole bucket made
    // those extra PRs vanish from the reasons entirely rather than merge.
    if (code === "orchestrator-stalled" && ready.length > 0) {
      const covered = new Set(ready.map((r) => r.pr_number));
      const uncovered = prsIn.filter((p) => !covered.has(p.pr_number));
      if (uncovered.length === 0) continue;
      prsIn = uncovered;
    }
    const meta =
      code === "orchestrator-stalled"
        ? { label: "Ready but unlanded", severity: "blocking" as PauseSeverity }
        : REASON_META[code as keyof typeof REASON_META];
    if (!meta) continue;

    // Only the conflict buckets have a real age. `last_refreshed_at` is when
    // coord last re-HYDRATED the row (bounded by the freshness TTL, minutes at
    // most) — not how long the PR has been red or pending. Reporting it as an
    // age rendered "CI red 1 · 4m" for a PR that had been red three days, and
    // sorted idle repos by hydration staleness. No age is better than a wrong
    // one, so the chip simply omits the duration for the other buckets.
    const ages =
      code === "conflict-strand" || code === "conflicts"
        ? prsIn
            .map((pr) => pr.conflict_age_secs ?? null)
            .filter((a): a is number => a != null)
        : [];

    // A freshen token coord SERVED a refusal for is graded as the PR pages
    // grade it (`behind-freshen-refused`, author red): nobody else is coming,
    // so it is a block on this axis, not a wait.
    const freshenRefused =
      (code === "behind-base" || code === "ci-failed-stale-base") &&
      prsIn.some((p) => readBehindFreshen(p).kind === "behind-freshen-refused");

    reasons.push({
      code,
      severity: freshenRefused ? "blocking" : meta.severity,
      label: meta.label,
      detail: detailFor(code, prsIn),
      prCount: prsIn.length,
      oldestSecs: ages.length ? Math.max(...ages) : null,
      prNumbers: prsIn.map((p) => p.pr_number).sort((a, b) => a - b),
    });
  }

  // One row per unrecognised token. The label and detail are derived from the
  // token itself — all the meaning we actually have — rather than from
  // `REASON_META`, which cannot hold a row for a string that did not exist
  // when this bundle was built. Severity is `blocking`: coord emits a verdict
  // token to explain why a PR is NOT landing, so "we cannot read it" is a
  // block we cannot characterise, not a wait we can promise will end.
  for (const [status, statusPrs] of unmapped) {
    const n = statusPrs.length;
    const plural = n === 1 ? "" : "s";
    reasons.push({
      code: "unrecognized-status",
      severity: "blocking",
      label: humanizeToken(status),
      detail:
        `${n} PR${plural} reported by coord as "${status}", a merge status ` +
        `this dashboard does not know. coord is likely newer than this ` +
        `frontend build — read the PR${plural} in the PRs tab for the ` +
        `blocking summary coord itself gives.`,
      prCount: n,
      oldestSecs: null,
      prNumbers: statusPrs.map((p) => p.pr_number).sort((a, b) => a - b),
    });
  }

  // Health-derived orchestrator stall — the authoritative version, with a
  // readiness-onset age and coord's own error text for the head.
  const oldest = ready[0];
  if (oldest) {
    const withError = ready.find((r) => r.latest_proposal_error);
    const detail = withError?.latest_proposal_error
      ? `coord judges ${ready.length} PR${ready.length === 1 ? "" : "s"} ready ` +
        `but ${ready.length === 1 ? "it is" : "they are"} unlanded. Latest ` +
        `proposal error: ${redactSecrets(withError.latest_proposal_error)}`
      : `coord judges ${ready.length} PR${ready.length === 1 ? "" : "s"} ready ` +
        `(CLEAN, checks complete, no blocking label) but ` +
        `${ready.length === 1 ? "it is" : "they are"} still unlanded` +
        `${
          hasInFlight
            ? " — a proposal IS in flight, so this may just be slot contention."
            : " and NO proposal is in flight. This is the orchestrator stalling."
        }`;
    reasons.push({
      code: "orchestrator-stalled",
      severity: "blocking",
      label: "Ready but unlanded",
      detail,
      prCount: ready.length,
      oldestSecs: oldest.age_seconds ?? null,
      prNumbers: ready.map((r) => r.pr_number).sort((a, b) => a - b),
    });
  }

  if (reasons.length === 0 && !hasInFlight) {
    reasons.push({
      code: "no-candidates",
      severity: "info",
      label: "No candidates",
      detail:
        repoPrs.length === 0
          ? "No open PRs — the train has nothing to do for this repo."
          : `${repoPrs.length} open PR${repoPrs.length === 1 ? "" : "s"}, none ` +
            `currently eligible to land.`,
      prCount: repoPrs.length,
      oldestSecs: null,
      prNumbers: [],
    });
  }

  return reasons.sort((a, b) => REASON_RANK[a.code] - REASON_RANK[b.code]);
}

function detailFor(code: PauseReasonCode, prs: PrRow[]): string {
  const n = prs.length;
  const plural = n === 1 ? "" : "s";
  switch (code) {
    case "ci-failed": {
      const contexts = [
        ...new Set(prs.flatMap((p) => p.failing_contexts ?? [])),
      ].slice(0, 4);
      return contexts.length
        ? `${n} PR${plural} with red CI (${contexts.join(", ")}). Nothing can ` +
            `be proposed until they go green.`
        : `${n} PR${plural} with red CI — not proposable until green.`;
    }
    case "ci-failed-infra-kill": {
      const contexts = [
        ...new Set(prs.flatMap((p) => p.failing_contexts ?? [])),
      ].slice(0, 4);
      const which = contexts.length ? ` (${contexts.join(", ")})` : "";
      return (
        `${n} PR${plural} with red CI${which} where every failing job died ` +
        `on a self-hosted runner with no step failing — an infrastructure ` +
        `failure, not the author's code. Re-run the failed jobs once the ` +
        `runner is healthy.`
      );
    }
    case "ci-failed-stale-base":
      return (
        `${n} PR${plural} with red CI on a stale base — main has moved past ` +
        `the CI base, so the red may be main's; not the author's move unless ` +
        `coord will not update the branch. ${freshenGroupClause(prs)}`
      );
    case "ci-pending": {
      const contexts = [
        ...new Set(prs.flatMap((p) => p.pending_contexts ?? [])),
      ].slice(0, 4);
      return contexts.length
        ? `${n} PR${plural} still running checks (${contexts.join(", ")}). ` +
            `This is a normal wait — long CI is the usual cause of long gaps.`
        : `${n} PR${plural} still running checks — a normal wait.`;
    }
    case "conflict-strand":
      return (
        `${n} PR${plural} stranded in conflict for over a day. coord will ` +
        `keep re-proposing and failing; ${n === 1 ? "it needs" : "they need"} ` +
        `a manual rebase.`
      );
    case "conflicts": {
      // Absent `conflict_age_secs` is NO EVIDENCE, not evidence of freshness —
      // coord omits it on older deploys and on any PR with no conflict
      // proposal at its head. Claiming "needs a rebase" flatly would quietly
      // assert the PR is not stranded, which is the very inference the strand
      // promotion exists to avoid.
      const unknownAge = prs.every((p) => p.conflict_age_secs == null);
      return (
        `${n} PR${plural} conflict with main and need a rebase before the ` +
        `train can take ${n === 1 ? "it" : "them"}.` +
        (unknownAge
          ? " coord reported no conflict age, so how long they have been this" +
            " way is unknown — they may be stranded."
          : "")
      );
    }
    case "behind-base":
      return (
        `${n} PR${plural} behind base — needs an update before landing. ` +
        freshenGroupClause(prs)
      );
    // The "or a required check" hedge this copy used to carry was the
    // conflation showing through the prose. The token now separates the two
    // causes, so the copy can name one actor each.
    case "review-required":
      return (
        `${n} PR${plural} awaiting approval from a reviewer — no amount of ` +
        `CI will clear ${n === 1 ? "it" : "them"}.`
      );
    case "required-checks-missing":
      return (
        `${n} PR${plural} with a REQUIRED status check that is not ` +
        `satisfied. No review is required — chase the check (a re-run left ` +
        `pending, or a required context that never ran).`
      );
    case "blast-radius-block":
      return (
        `${n} PR${plural} blocked by the blast-radius gate (removes a ` +
        `referenced export).`
      );
    case "draft":
      return `${n} draft PR${plural} — intentionally held, not a stall.`;
    case "landed-open":
      return (
        `${n} PR${plural} coord has already LANDED at ${
          n === 1 ? "its" : "their"
        } current head, still shown open by GitHub. Not backlog and not the ` +
        `author's move: coord's own sweep closes ${n === 1 ? "it" : "them"} — ` +
        `read the pr_merge_phantom_open_stuck alert when it does not.`
      );
    case "terminal-proposal-held":
      return (
        `${n} PR${plural} green and CLEAN whose only merge proposal at ` +
        `${n === 1 ? "its" : "their"} current head is terminal and held — ` +
        `coord will not re-cut it. Not an orchestrator stall: the move is ` +
        `the author's or the operator's, and coord names it in each PR's ` +
        `blocking summary (PRs tab).`
      );
    case "ci-abandoned":
      return (
        `${n} PR${plural} with a check that will never finish. Nobody restarts ` +
        `it: push a commit, or re-run the workflow run.`
      );
    case "predicate-blocked":
      return (
        `${n} PR${plural} held by a merge rule: ${blockReasonCounts(prs)}. ` +
        `Whose move it is depends on the rule.`
      );
    case "base-not-default":
      return (
        `${n} PR${plural} aimed at a branch the merge train does not land on. ` +
        `The author's move: point ${n === 1 ? "it" : "them"} at the default ` +
        `branch.`
      );
    case "stacked-on-open-parent":
      return (
        `${n} PR${plural} stacked on a change that has not landed yet. ` +
        `Nothing is wrong: the change below lands first.`
      );
    case "bundle-skipped":
      return (
        `${n} PR${plural} landing together with changes in other repositories. ` +
        `The merge train skips the bundle while one of them is a draft or in ` +
        `conflict.`
      );
    case "in-queue":
      return (
        `${n} PR${plural} in the queue before main. Each lands with the next ` +
        `run that passes.`
      );
    case "dependency-upstream-closed":
      return (
        `${n} PR${plural} held by a dependency label naming an upstream PR ` +
        `that is closed and did not land, so the edge can never clear on its ` +
        `own. The author's move: re-anchor the label onto the successor PR, ` +
        `or remove it if the upstream's content already landed (each PR's ` +
        `blocking summary names the dead parent).`
      );
    // Reached only when coord's health read is unavailable, so there is no
    // readiness-onset clock and no proposal error to quote — but this is the
    // single most important reason, so it still gets real copy.
    case "orchestrator-stalled":
      return (
        `${n} PR${plural} green, CLEAN and unlanded with no fresh merge ` +
        `proposal. The train should have taken ${n === 1 ? "it" : "them"}.`
      );
    default:
      return `${n} PR${plural}.`;
  }
}

function headlineFor(
  activity: TrainActivity,
  reasons: PauseReason[],
  openPrCount: number
): string {
  if (activity.kind !== "idle") {
    const dwell = formatDuration(activity.dwellSecs);
    const behind = activity.behind > 0 ? `, ${activity.behind} behind it` : "";
    return `${activity.label} for ${dwell}${behind}`;
  }
  const top = reasons[0];
  if (!top) {
    return openPrCount === 0 ? "Nothing to do" : "Idle";
  }
  if (top.code === "no-candidates") return top.detail;
  const age =
    top.oldestSecs != null ? `, oldest ${formatDuration(top.oldestSecs)}` : "";
  return `Idle — ${top.prCount || ""} ${top.label.toLowerCase()}${age}`.replace(
    /\s+/g,
    " "
  );
}

/**
 * Busiest and most-broken first: a repo the train is actively working sorts
 * above one that is merely blocked, and blocking reasons sort above waiting
 * ones.
 *
 * Within a tie, active rows order by phase dwell. IDLE rows order by the top
 * reason's age where one exists — but most reasons now carry no age at all
 * (only the conflict buckets and the capacity/health-derived ones have a real
 * clock; reporting a hydration timestamp as an age was worse than reporting
 * none), so idle ties commonly fall through to the repo name. That is
 * deliberate: a stable alphabetical order beats one keyed on a number that
 * does not mean what it says.
 */
function compareRepoRows(a: RepoTrainRow, b: RepoTrainRow): number {
  const active =
    Number(b.activity.kind !== "idle") - Number(a.activity.kind !== "idle");
  if (active !== 0) return active;

  const SEV: Record<PauseSeverity, number> = {
    blocking: 0,
    waiting: 1,
    info: 2,
  };
  const sev = SEV[a.severity] - SEV[b.severity];
  if (sev !== 0) return sev;

  if (a.activity.kind !== "idle" && b.activity.kind !== "idle") {
    return (b.activity.dwellSecs ?? 0) - (a.activity.dwellSecs ?? 0);
  }
  const aOldest = a.reasons[0]?.oldestSecs ?? 0;
  const bOldest = b.reasons[0]?.oldestSecs ?? 0;
  if (aOldest !== bOldest) return bOldest - aOldest;
  return a.repo.localeCompare(b.repo);
}

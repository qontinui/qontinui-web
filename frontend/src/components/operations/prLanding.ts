/**
 * prLanding — will this pull request land by itself, and if not, what has to be
 * solved FIRST? The one rule `/admin/coord/prs` and `/admin/coord/pipeline`
 * count, filter and label by, so the two pages cannot name different numbers
 * for the same changes. It reads only the row both pages get from coord
 * (`GET /pr-merge/prs`). Pure.
 *
 * One change often has several problems. They are named in the order they have
 * to be solved:
 * 1. a merge conflict: checks on a head that cannot be merged say nothing about
 *    what would land, and the fix is a new head with new checks;
 * 2. red checks on a base that `main` moved past: bring it up to date first;
 * 3. failed checks; 4. a review or a missing check; 5. the rest.
 * The problems after the first are in `also`, so a row can show both.
 */

import type { Attention } from "@/components/console/attention";
import { redactSecrets, type NextStep, type PrFreshen } from "./mergeTypes";
import { actionLabel, actorKindOf, parseNextStep } from "./nextStepStatus";
import { holdViewOf, type PrHoldFields } from "./prHold";
import { branchTitle } from "./prNames";
import {
  isFreshenPromiseToken,
  PR_ATTENTION_BY_MERGE_STATUS,
  readBehindFreshen,
} from "./prMergeStatus";

/**
 * - `stuck`: somebody has to fix it;
 * - `held`: a hold, a merge rule or another change has to let it go;
 * - `unknown`: nothing observed answers the question;
 * - `moving`: it gets there by itself;
 * - `draft`: not offered for landing;
 * - `landed`: done.
 */
export type LandingStanding =
  | "stuck"
  | "held"
  | "unknown"
  | "moving"
  | "draft"
  | "landed";

export type LandingProblem =
  | "conflict"
  | "checks"
  | "behind"
  | "requirements"
  | "overlap"
  | "other";

export const LANDING_PROBLEM_LABEL: Record<LandingProblem, string> = {
  conflict: "Merge conflict",
  checks: "Failed checks",
  behind: "Behind main",
  requirements: "Review or missing check",
  overlap: "Waits too long for another change",
  other: "Other",
};

export interface Landing {
  standing: LandingStanding;
  /** What to solve first. Set exactly when `standing` is `stuck`. */
  problem: LandingProblem | null;
  /** The other problems it has, in the order to solve them. */
  also: LandingProblem[];
}

/** The fields the rule reads; each page's own row type has them. */
export interface LandingInput extends PrHoldFields {
  pr_state?: string | null;
  merge_commit_sha?: string | null;
  merge_status?: string | null;
  merge_state_status?: string | null;
  mergeable?: boolean | null;
  review_decision?: string | null;
  ci_lifecycle?: string | null;
  ci_conclusion?: string | null;
  failing_contexts?: string[];
  pending_contexts?: string[];
  blocking_summary?: string | null;
  base_branch?: string | null;
  freshen?: PrFreshen | null;
  proposal_status?: string | null;
  last_activity_secs?: number | null;
  conflict_age_secs?: number | null;
  next_step?: unknown;
}

/**
 * True when the PR has checks that are still RUNNING (no verdict yet).
 * Prefers coord's named `pending_contexts`; falls back to the aggregate
 * `ci_lifecycle` when the arrays are absent (older coord deploys omit them).
 * This is the "just wait" signal — it must never be reported as a failure.
 */
export function hasPendingChecks(
  pr: Pick<LandingInput, "pending_contexts" | "ci_lifecycle">
): boolean {
  return (
    (pr.pending_contexts?.length ?? 0) > 0 || pr.ci_lifecycle === "pending"
  );
}

/**
 * True when this PR has LANDED.
 *
 * `closed` counts as merged, and that is deliberate — it rests on a guarantee
 * from the FEED, not on GitHub's own flag. coord's two land paths close a PR
 * differently: the merge button sets `pr_state = "merged"`, while coord's
 * rebase-fast-forward land pushes straight to the base branch, so GitHub
 * reports the PR `closed` with `merged = false`. ff-lands are the MAJORITY of
 * this fleet's landings. The only way a non-open row reaches this list at all
 * is coord's `query_recently_merged_prs`, whose WHERE clause already requires
 * `merge_commit_sha IS NOT NULL` — so a closed row here has landed, whether
 * or not the sha is serialized in the payload.
 *
 * A merge sha counts too, and it is the signal that catches what `pr_state`
 * cannot: coord's ff-land pushes a REBASED sha to the base branch, so GitHub's
 * merge-detection never fires and the PR sits "phantom-open" — landed, with
 * `pr_state` still `open` — until the reconcile straggler sweep closes it.
 * Those rows are exactly what coord's `query_recently_merged_prs` deliberately
 * stopped gating on `pr_state` to surface, and reading them as live work made
 * a just-landed PR look unfinished for the whole window.
 *
 * The two clauses are an OR, not a replacement: the open-PR listing never
 * projects `merge_commit_sha`, so this can only fire on a row from the merged
 * read, and gating on the sha ALONE would miss any coord deploy that does not
 * serialize it (older deploys did not) — there the ff-landed rows would fall
 * through to the GitHub derivation and pollute the LIVE list as "Ready".
 *
 * coord's `landed-open` merge_status is the third signal, and the only one a
 * phantom-open row on the OPEN listing carries: coord keeps
 * `merge_commit_sha` null on open rows, while `classify_merge_status` emits
 * `landed-open` when coord ff-landed the PR at its CURRENT head (`land_stamp
 * == current_head`). Without it the row fell through to `statusFromGitHub`,
 * whose GitHub signals froze at the moment before the land — and read as
 * `conflict`, red, about work already on the base branch. Keyed on the
 * current head by coord, so a PR pushed to after its land is NOT covered and
 * falls back to its live signals, as it should.
 */
export function isMergedPr(
  pr: Pick<LandingInput, "pr_state" | "merge_commit_sha" | "merge_status">
): boolean {
  return (
    pr.pr_state === "merged" ||
    pr.pr_state === "closed" ||
    pr.merge_commit_sha != null ||
    pr.merge_status === "landed-open"
  );
}

/**
 * Floor for how long the other two waiting kinds (`needs-rebase`, `blocked`)
 * may sit with no observed activity before their promise reads as expired.
 * 24h, deliberately conservative: a BEHIND branch that coord does freshen
 * moves within minutes and overlaps clear within a few land cycles, so a full
 * day of silence means nothing is demonstrably bringing this PR along — while the goal is catching 340-hour
 * lies, not nagging at hour seven. Per-repo the real cutoff is
 * `max(this, 4 × candidate-CI p90)` — see `waitingDwellCapMs`.
 */
export const WAITING_STALE_MAX_MS = 24 * 60 * 60 * 1000;

/** Attempts the merge train is working on now, not only holding in line. */
export const IN_TEST: ReadonlySet<string> = new Set([
  "dry-rebasing",
  "speculative-ci",
  "awaiting-ci",
  "landing",
]);

/** coord's own next step, when it serves one, in this rule's words. */
const PROBLEM_BY_ACTION: Readonly<Record<string, LandingProblem>> = {
  resolve_conflict: "conflict",
  fix_red: "checks",
  rerun_infra: "checks",
  freshen: "behind",
  rebase_stale_base: "behind",
  escalate_review: "requirements",
  wait_dependency: "overlap",
};

/** Tokens that ask for a review or a check nobody has started. */
const REQUIREMENT_TOKENS: ReadonlySet<string> = new Set([
  "review-required",
  "blast-radius-block",
  "required-checks-missing",
]);

function hasConflict(pr: LandingInput): boolean {
  return (
    pr.mergeable === false ||
    pr.merge_state_status?.toUpperCase() === "DIRTY" ||
    pr.merge_status === "conflicts"
  );
}

/**
 * A failed check, also while others still run: that one has to be fixed
 * whatever they say. Not when coord blames the machine that ran it.
 */
function hasFailedChecks(pr: LandingInput): boolean {
  if (pr.merge_status === "ci-failed-infra-kill") return false;
  return (
    (pr.failing_contexts?.length ?? 0) > 0 ||
    pr.merge_status === "ci-failed" ||
    pr.merge_status === "ci-failed-stale-base" ||
    (pr.ci_lifecycle !== "pending" && pr.ci_conclusion === "failure")
  );
}

/** Nobody touched it for longer than any wait may last. No clock: not so. */
function isQuietTooLong(pr: LandingInput): boolean {
  const secs = pr.last_activity_secs;
  return (
    secs != null && Number.isFinite(secs) && secs * 1000 > WAITING_STALE_MAX_MS
  );
}

/** Behind its base, with no other block that coord names. */
function isOnlyBehind(pr: LandingInput): boolean {
  if (isFreshenPromiseToken(pr.merge_status)) return true;
  return (
    pr.merge_state_status?.toUpperCase() === "BEHIND" &&
    (!pr.merge_status ||
      ["ready", "queued", "unknown"].includes(pr.merge_status))
  );
}

/**
 * Behind, and nobody will bring it up to date: coord said so, or nothing
 * happened for too long. An attempt of the merge train brings its own copy up
 * to date, so a change with one is not stuck for this.
 */
function isLeftBehind(pr: LandingInput): boolean {
  if (!isOnlyBehind(pr) || pr.proposal_status === "queued") return false;
  if (pr.proposal_status === "blocked-by-overlap") return false;
  return (
    readBehindFreshen(pr).kind === "behind-freshen-refused" ||
    isQuietTooLong(pr)
  );
}

function needsReview(pr: LandingInput): boolean {
  if (pr.merge_status === "required-checks-missing" && hasPendingChecks(pr))
    return false;
  if (REQUIREMENT_TOKENS.has(pr.merge_status ?? "")) return true;
  if (pr.merge_state_status?.toUpperCase() !== "BLOCKED") return false;
  if (
    pr.review_decision === "CHANGES_REQUESTED" ||
    pr.review_decision === "REVIEW_REQUIRED"
  )
    return true;
  // GitHub blocks it and nothing says why: no check runs, and coord names no
  // hold of its own that would explain it.
  return (
    !hasPendingChecks(pr) &&
    (!pr.merge_status ||
      ["ready", "queued", "unknown"].includes(pr.merge_status))
  );
}

/** Every problem the row shows, in the order they have to be solved. */
function problemsOf(pr: LandingInput): LandingProblem[] {
  const problems: LandingProblem[] = [];
  const conflict = hasConflict(pr);
  if (conflict) problems.push("conflict");
  // Resolving the conflict brings the branch up to date as well.
  if (!conflict && isLeftBehind(pr)) problems.push("behind");
  // Red on an old base is not known to be this change's own failure: it counts
  // beside another problem, and alone only once the branch is left behind.
  if (
    hasFailedChecks(pr) &&
    (pr.merge_status !== "ci-failed-stale-base" || problems.length > 0)
  )
    problems.push("checks");
  if (needsReview(pr)) problems.push("requirements");
  if (pr.proposal_status === "blocked-by-overlap" && isQuietTooLong(pr))
    problems.push("overlap");
  // The train's last attempt failed and coord gives no verdict that explains
  // it. With a verdict, that one is the newer word.
  if (
    problems.length === 0 &&
    pr.proposal_status === "conflict" &&
    (!pr.merge_status || pr.merge_status === "unknown")
  )
    problems.push("conflict");
  return problems;
}

function tokenAttention(token: string | null | undefined) {
  return token &&
    Object.prototype.hasOwnProperty.call(PR_ATTENTION_BY_MERGE_STATUS, token)
    ? PR_ATTENTION_BY_MERGE_STATUS[
        token as keyof typeof PR_ATTENTION_BY_MERGE_STATUS
      ]
    : null;
}

function standing(s: Exclude<LandingStanding, "stuck">): Landing {
  return { standing: s, problem: null, also: [] };
}

function stuckOn(problem: LandingProblem, all: LandingProblem[]): Landing {
  return { standing: "stuck", problem, also: all.filter((p) => p !== problem) };
}

/** coord's own step as an answer to this rule's question. */
function landingOfStep(step: NextStep, all: LandingProblem[]): Landing {
  switch (actorKindOf(step.actor)) {
    case "author":
    case "agent_session":
    case "operator":
      return stuckOn(PROBLEM_BY_ACTION[step.action] ?? "other", all);
    case "coord":
    case "coord_train":
    case "ci":
      return standing(
        step.action === "hold" || step.action === "wait_dependency"
          ? "held"
          : "moving"
      );
    case "nobody":
      return standing("held");
    case "unknown":
      return standing("unknown");
  }
}

export function landingOf(pr: LandingInput): Landing {
  if (isMergedPr(pr)) return standing("landed");
  if (
    pr.pr_state === "draft" ||
    pr.merge_status === "draft" ||
    pr.merge_state_status?.toUpperCase() === "DRAFT"
  )
    return standing("draft");

  const problems = problemsOf(pr);
  // coord's step is its own answer to this very question, so it decides.
  const step = parseNextStep(pr.next_step);
  if (step) return landingOfStep(step, problems);

  // The train tests its own merged copy, so what the branch lacks is history.
  if (IN_TEST.has(pr.proposal_status ?? ""))
    return standing(holdViewOf(pr).state === "held" ? "held" : "moving");
  if (problems[0]) return stuckOn(problems[0], problems);

  const attention = tokenAttention(pr.merge_status);
  const inLine =
    pr.proposal_status === "queued" ||
    pr.proposal_status === "blocked-by-overlap";
  if (
    attention === "author" &&
    !inLine &&
    !REQUIREMENT_TOKENS.has(pr.merge_status ?? "")
  )
    return stuckOn("other", []);
  if (holdViewOf(pr).state === "held") return standing("held");
  if (inLine) return standing("moving");
  if (isFreshenPromiseToken(pr.merge_status))
    return standing(readBehindFreshen(pr).kind === null ? "unknown" : "moving");
  if (attention === null || pr.merge_status === "unknown")
    return standing("unknown");
  return standing(attention === "waiting" ? "held" : "moving");
}

/**
 * The problem in words. `other` covers too many cases to help on a row, so
 * there coord's step says what to do, else its own word for the state.
 */
export function landingProblemLabel(
  problem: LandingProblem,
  pr: Pick<LandingInput, "merge_status" | "next_step">
): string {
  if (problem !== "other") return LANDING_PROBLEM_LABEL[problem];
  const step = parseNextStep(pr.next_step);
  if (step) return actionLabel(step.action);
  if (!pr.merge_status) return LANDING_PROBLEM_LABEL.other;
  const words = pr.merge_status.replace(/-/g, " ");
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** The problem coord's own sentence (`blocking_summary`) is about. */
function problemOfToken(
  token: string | null | undefined
): LandingProblem | null {
  if (token === "conflicts") return "conflict";
  if (token === "ci-failed") return "checks";
  if (isFreshenPromiseToken(token)) return "behind";
  if (REQUIREMENT_TOKENS.has(token ?? "")) return "requirements";
  return tokenAttention(token) === "author" ? "other" : null;
}

/** " for 5d", once a conflict is a day old. */
function conflictAge(pr: LandingInput): string {
  const days = Math.floor((pr.conflict_age_secs ?? 0) / 86_400);
  return days >= 1 ? ` for ${days}d` : "";
}

/**
 * What coord says about its own update, unless that is still a promise: the row
 * is here because the promise was not kept for over a day.
 */
function leftBehindReason(pr: LandingInput): string | null {
  const reading = readBehindFreshen(pr);
  return reading.kind === "behind-freshening" ? null : reading.reason;
}

/**
 * Why, in one sentence. coord names one problem per change and often not the
 * first one; its sentence about failed checks beside "Merge conflict" would
 * explain the wrong thing, or promise an update that cannot help.
 */
export function landingReason(
  problem: LandingProblem,
  pr: LandingInput
): string {
  const step = parseNextStep(pr.next_step);
  if (step?.summary) return redactSecrets(step.summary);
  const rerun = step?.action === "rerun_infra";
  // For a conflict coord gives GitHub's code only ("rebase needed (DIRTY)").
  if (
    !rerun &&
    problem !== "conflict" &&
    problemOfToken(pr.merge_status) === problem
  ) {
    const own =
      problem === "behind" ? leftBehindReason(pr) : landingSummary(pr);
    if (own) return own;
  }
  // A stacked change: its base is an agent's branch, whose name is two ids.
  const base =
    pr.base_branch && branchTitle(pr.base_branch) !== pr.base_branch
      ? "the change it is stacked on"
      : pr.base_branch || "main";
  switch (problem) {
    case "conflict":
      return pr.proposal_status === "conflict" && !hasConflict(pr)
        ? "the last merge attempt failed: a conflict, or a failed check on the merged copy"
        : `conflict with ${base}${conflictAge(pr)}: resolve that first, then its checks run again`;
    case "checks":
      return rerun
        ? "the machine that ran a check failed; run the check again"
        : "a check failed; push a fix";
    case "behind":
      return `behind ${base}, and nothing has brought it up to date`;
    case "requirements":
      return pr.review_decision === "CHANGES_REQUESTED"
        ? "a reviewer requested changes"
        : "a review or a required check is missing";
    case "overlap":
      return "another change touches the same files and has not landed; no activity here for over a day";
    case "other":
      return "";
  }
}

const STANDING_WORDS: Record<LandingStanding, string> = {
  stuck: "Needs someone",
  held: "Held back",
  unknown: "Unknown",
  moving: "Moving",
  draft: "Draft",
  landed: "Merged",
};

/** What both pages count a row as: "Needs someone: Merge conflict", "Moving". */
export function landingWords(landing: Landing, pr: LandingInput): string {
  const standing = STANDING_WORDS[landing.standing];
  return landing.problem === null
    ? standing
    : `${standing}: ${landingProblemLabel(landing.problem, pr)}`;
}

/**
 * Who has to act on a row, for its accent: the rule's answer, else `own` — but
 * never somebody, when the rule does not count the row.
 */
export function landingAttention(landing: Landing, own: Attention): Attention {
  if (landing.standing === "stuck") return "author";
  if (own !== "author") return own;
  return landing.standing === "draft" ? "none" : "waiting";
}

/** "also failed checks", or `null` when the first problem is the only one. */
export function alsoWords(landing: Landing): string | null {
  return landing.also.length === 0
    ? null
    : `also ${landing.also.map((p) => LANDING_PROBLEM_LABEL[p].toLowerCase()).join(", ")}`;
}

/** coord's sentence about the row, safe to show. */
export function landingSummary(
  pr: Pick<LandingInput, "blocking_summary">
): string {
  return redactSecrets(pr.blocking_summary?.trim() ?? "");
}

/** The sentence of a row with a step: coord's about it, else the rule's. */
export function stepReason(
  step: NextStep,
  pr: LandingInput
): string | undefined {
  if (step.summary) return step.summary;
  const { problem } = landingOf(pr);
  const own = problem ? landingReason(problem, pr) : landingSummary(pr);
  return own || undefined;
}

// ---- the same figures on both pages ---------------------------------------

export type LandingCounts = Record<LandingStanding, number> & {
  /** Offered for landing and not landed: no drafts. */
  open: number;
  /** Stuck ones by what has to be solved first, most first. */
  problems: Array<{ problem: LandingProblem; count: number }>;
  /** Conflicts that have failed checks too. */
  conflictAndChecks: number;
};

export function countLandings(landings: readonly Landing[]): LandingCounts {
  const counts: LandingCounts = {
    stuck: 0,
    held: 0,
    unknown: 0,
    moving: 0,
    draft: 0,
    landed: 0,
    open: 0,
    problems: [],
    conflictAndChecks: 0,
  };
  const byProblem = new Map<LandingProblem, number>();
  for (const landing of landings) {
    counts[landing.standing] += 1;
    if (landing.standing !== "draft" && landing.standing !== "landed")
      counts.open += 1;
    if (landing.problem === null) continue;
    byProblem.set(landing.problem, (byProblem.get(landing.problem) ?? 0) + 1);
    if (landing.problem === "conflict" && landing.also.includes("checks"))
      counts.conflictAndChecks += 1;
  }
  counts.problems = sortProblems(byProblem);
  return counts;
}

/** Most frequent first, then by name, so equal counts keep their place. */
export function sortProblems(
  byProblem: ReadonlyMap<LandingProblem, number>
): Array<{ problem: LandingProblem; count: number }> {
  return [...byProblem]
    .map(([problem, count]) => ({ problem, count }))
    .sort((a, b) => b.count - a.count || a.problem.localeCompare(b.problem));
}

/** What is open and not counted as stuck: "70 held back · 17 unknown". */
export function notStuckWords(counts: LandingCounts): string[] {
  return [
    counts.held > 0 ? `${counts.held} held back` : null,
    counts.unknown > 0 ? `${counts.unknown} unknown` : null,
  ].filter((w): w is string => w !== null);
}

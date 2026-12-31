// ============================================================================
// prPipeline — pure derivation for the unified PR pipeline view.
// ============================================================================
//
// Plan: qontinui-dev-notes/prompts/coord-fleet-page-redesign-2026-07-14.md.
// The fleet page used to render two parallel PR lists — GitHub's view
// (`GET /pr-merge/prs`) and coord's merge-scheduler view (`GET /merge/queue`)
// — with different terminology. This module fuses them: one row per PR (or
// per multi-repo proposal group), one user-facing status per row, past
// proposals collapsed into attempt history, and a derived traffic-light
// health summary for the whole pipeline.
//
// Everything here is pure and side-effect free (timestamps are passed in),
// so the status table and health heuristics are unit-testable without a DOM.

import type { Attention } from "@/components/console/attention";
import { redactSecrets } from "./mergeTypes";
import {
  actorKindOf,
  nextStepAttention,
  parseNextStep,
  type NextStepActorKind,
} from "./nextStepStatus";
import { blockReasonWords } from "./blockReasonWords";
import {
  freshenStateOf,
  IN_THE_QUEUE_WORDS,
  isFreshenPromiseToken,
  readBehindFreshen,
  checksAbandoned,
  readMergeStatus,
  standsInQueue,
  STACKED_WORDS,
  waitsForParent,
} from "./prMergeStatus";
import { isInLine, isSkippedAttempt, stackWaitWords } from "./trainAttempt";
import type {
  FreshenState,
  MergeEconomics,
  NextStep,
  PrRow,
  ProposalDetail,
  ProposalStatus,
  RepoDetail,
} from "./mergeTypes";

// ----------------------------------------------------------------------------
// Unified status
// ----------------------------------------------------------------------------

export type UnifiedStatusKind =
  | "ready"
  | "queued"
  | "rebasing"
  | "awaiting-ci"
  | "landing"
  | "merged"
  | "conflict"
  | "blocked"
  | "needs-rebase"
  | "not-mergeable"
  // A TRUE merge conflict that is DE-ESCALATED to amber: the repo's candidate
  // CI is long and the PR is not near the front of the land queue, so coord
  // won't try to merge it for a while — resolving the conflict now would just
  // go stale. "Resolve just-before-merge", not "act now". See statusFromGitHub.
  | "conflict-deferred"
  // The `conflict-deferred` de-escalation with an EXPIRED premise. Deferral is
  // justified only by "coord reaches this PR soon"; coord cannot rebase past a
  // TRUE conflict, so such a PR never advances to the front where the amber
  // label says to fix it — it just sits, marked "waiting", excluded from the
  // needs-attention count. Past the deferral window we re-escalate to red.
  | "conflict-stranded"
  // A `needs-rebase` or `behind-freshening` whose wait outlived its dwell cap.
  // `needs-rebase` makes no promise (coord served no freshen reading, so
  // whether it will act is UNKNOWN — plan
  // `2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act`),
  // but it is still amber and outside the needs-attention count; past the
  // dwell cap with no observed GitHub activity nothing has demonstrably
  // brought the branch current, so we re-escalate to red.
  | "needs-rebase-stale"
  // BEHIND (or red on a stale base), and coord SERVED that it is updating or will
  // update the branch: `freshen.state` is `eligible` or `in_progress`. The one reading
  // where a wait on coord is observed rather than assumed. Dwell-capped all the
  // same, because a served intention is not a moved branch.
  | "behind-freshening"
  // BEHIND (or red on a stale base), and coord SERVED that it will not update
  // the branch: `exhausted`, `ineligible`, `suppressed` or `disabled`. Red from
  // the first second; there is no wait here to expire. See `readBehindFreshen`.
  | "behind-freshen-refused"
  // BEHIND, and coord's merge predicate holds the PR for ANOTHER reason (its
  // `merge_status` is a real block token, not `behind-base`). Coord's BEHIND
  // freshen refuses any predicate-blocked PR, so nothing updates the branch
  // until that block clears. Three kinds, one per attention grade, because the
  // grade is read from the audited per-token table both PR pages share
  // (`PR_ATTENTION_BY_MERGE_STATUS`) and this module's palette and
  // `ATTENTION_BY_KIND` are keyed by KIND — a single kind with a per-row
  // attention would paint a red hold amber (or the reverse). See
  // `behindHeldStatus`.
  | "behind-held-author"
  | "behind-held-waiting"
  | "behind-held-none"
  // A `behind-held-waiting` whose hold outlived its dwell cap. The waiting
  // grade covers holds that never clear on their own (a blocking label,
  // dry-run mode, a cross-repo edge that never moves); past the cap with no
  // observed activity the hold has demonstrably not cleared — re-escalated to
  // red for an author look.
  | "behind-held-stale"
  // Green and current, but coord names a block (its `merge_status` is a hold
  // token), or its train waits for a stacked change. Split by who acts, like
  // the `behind-held-*` kinds. `held-author` has no time limit, because it
  // already asks the author; `held-waiting` expires into `held-stale`.
  | "held-author"
  | "held-waiting"
  | "held-stale"
  // Waits for another change to land first: the one it is stacked on, or one in
  // its bundle. Nothing is wrong with this PR, however long that takes, so it
  // has no time limit; the change it waits for carries its own status.
  | "waits-for-parent"
  // A `blocked` whose premise expired. "lands after the other PR" holds only
  // while the overlapping PR is actually moving; past the dwell cap the
  // overlap has demonstrably not cleared and the waiting promise is dead —
  // re-escalated to red for an author look.
  | "blocked-stale"
  | "requirements"
  | "checks-failing"
  | "checks-pending"
  | "draft"
  | "unknown";

/**
 * Who (if anyone) the status is waiting on — drives the row accent.
 *
 * Declared in `@/components/console/attention` (the console's base layer) and
 * re-exported here so this module's long-standing importers do not move. The
 * vocabulary is shared with every other console surface by construction, not
 * by two identical unions that can drift.
 */
export type { Attention } from "@/components/console/attention";

/**
 * Whether a still-`waiting` row's DWELL CLOCK exists at all.
 *
 * Orthogonal to `attention`: it does not say who must act, it says whether
 * this module was able to ask the question. `measured` — coord reported an
 * age, the dwell cap was evaluated against real evidence, and the row is
 * genuinely inside its window. `unknown` — coord reported no age, so
 * `escalateStaleWaiting` correctly declined to invent one and the row will
 * stay amber FOREVER no matter how old it actually is.
 *
 * Absent on any row where the question does not arise (a non-waiting status,
 * or a kind with no entry in `STALE_ESCALATION` and therefore no cap).
 *
 * Why the distinction has to reach the screen: nine `qontinui-runner` PRs sat
 * conflicted for up to a MONTH rendering as amber *"conflict — resolve at
 * merge (… far back in the train)"* — a phrase whose plain meaning is "no action
 * needed" — because coord only populates `conflict_age_secs` for a PR that
 * once had a merge proposal, and these never did (plan
 * `2026-07-27-coord-conflict-bookkeeping-is-proposal-scoped-four-blind-spots`,
 * F3). Refusing to escalate on absence is right; drawing that refusal
 * IDENTICALLY to a genuinely-young PR is what hid them. Every operator who
 * scanned the page correctly skipped all nine.
 */
export type DwellEvidence = "measured" | "unknown";

/**
 * The audited kind → attention table. Every status this module constructs
 * MUST carry the attention listed here (enforced by a unit test), because the
 * badge palette in MergePipeline is keyed off the SAME table: `author` → red,
 * `waiting` → amber, `none` → never red or amber. Keeping the mapping in one
 * exported constant is what stops the two surfaces from drifting into the
 * bug this replaced — a red badge on a state that needs nobody (CI still
 * running) and an amber one on a state that does (a failed check).
 *
 * The audit, one line per kind:
 *
 * | kind             | why it exists                        | author acts? |
 * |------------------|--------------------------------------|--------------|
 * | ready            | CLEAN, coord will pick it up         | no           |
 * | queued           | in coord's queue                     | no           |
 * | rebasing         | coord dry-rebasing the candidate     | no           |
 * | awaiting-ci      | candidate CI running                 | no           |
 * | checks-pending   | branch CI still running              | no           |
 * | landing          | coord pushing the land               | no           |
 * | merged           | landed                               | no           |
 * | draft            | intentionally parked by the author   | no           |
 * | unknown          | GitHub still recomputing             | no           |
 * | blocked          | overlaps another PR; coord serializes| no — waits   |
 * | needs-rebase     | BEHIND / red on a stale base; whether| no — waits   |
 * |                  | coord's freshen acts is UNKNOWN      | (dwell-capped)|
 * | behind-freshening| coord served it is updating or will  | no — waits   |
 * |                  |                                      | (dwell-capped)|
 * | behind-freshen-refused| coord served that it will not   | YES          |
 * | conflict-deferred| true conflict, but far from merging  | no — waits   |
 * | conflict-stranded| deferred so long the premise expired | YES          |
 * | needs-rebase-stale| BEHIND past the dwell cap, unmoved  | YES          |
 * | blocked-stale    | blocked so long the promise expired  | YES          |
 * | conflict         | rebase/candidate CI failed           | YES          |
 * | not-mergeable    | conflicts, and it blocks now         | YES          |
 * | checks-failing   | a check reported failure             | YES          |
 * | requirements     | review demanded / ruleset unmet      | YES          |
 * | behind-held-author| BEHIND, held by an author-owned block| YES          |
 * | behind-held-waiting| BEHIND, held by a block nobody owns | no — waits   |
 * |                  | or that clears without the author    |              |
 * | behind-held-none | BEHIND, held only by running CI      | no           |
 * | behind-held-stale| held-waiting so long the hold expired| YES          |
 * | held-author      | current, held by an author-owned block| YES         |
 * | held-waiting     | current, held by a block nobody owns | no — waits   |
 * |                  | or that clears without the author    | (dwell-capped)|
 * | held-stale       | held-waiting so long the hold expired| YES          |
 * | waits-for-parent | another change lands first           | no — waits   |
 *
 * The `behind-held-*` and `held-*` grades are not chosen here: they are
 * `PR_ATTENTION_BY_MERGE_STATUS[merge_status]` (./prMergeStatus.ts),
 * mapped onto the kind whose name carries that grade, so the two pages
 * cannot grade the same hold differently and this table stays a pure
 * function of kind.
 */
export const ATTENTION_BY_KIND: Record<UnifiedStatusKind, Attention> = {
  ready: "none",
  queued: "none",
  rebasing: "none",
  "awaiting-ci": "none",
  "checks-pending": "none",
  landing: "none",
  merged: "none",
  draft: "none",
  unknown: "none",
  blocked: "waiting",
  "needs-rebase": "waiting",
  "behind-freshening": "waiting",
  "behind-freshen-refused": "author",
  "conflict-deferred": "waiting",
  "conflict-stranded": "author",
  "needs-rebase-stale": "author",
  "blocked-stale": "author",
  conflict: "author",
  "not-mergeable": "author",
  "checks-failing": "author",
  requirements: "author",
  "behind-held-author": "author",
  "behind-held-waiting": "waiting",
  "behind-held-none": "none",
  "behind-held-stale": "author",
  "held-author": "author",
  "held-waiting": "waiting",
  "held-stale": "author",
  "waits-for-parent": "waiting",
};

/**
 * The kinds that mean "this PR has a TRUE merge conflict and the author must
 * act", derived from GitHub state rather than from a live merge proposal.
 *
 * These rows are invisible to the in-flight queue feed: they arise only on
 * rows with NO active proposal — `not-mergeable` straight from
 * `statusFromGitHub`; `conflict-stranded` via the dwell escalation over a
 * `conflict-deferred` that `statusFromGitHub` produced (`statusFromProposal`
 * never emits `conflict-deferred`, so no active-proposal row can strand) —
 * and coord's `GET /merge/queue` excludes terminal
 * proposals. So any health/severity roll-up that counts conflicts by scanning
 * active proposals alone silently reports zero for every one of them — the
 * exact defect that let a 17-strand fleet render "Merging normally".
 *
 * Membership is deliberately narrow: `conflict-deferred` is a true conflict too
 * but is de-escalated ON PURPOSE (coord won't reach it for a while, resolving
 * now would go stale), and `conflict-stranded` already covers the case where
 * that deferral outlives its premise. A unit test asserts every member carries
 * `attention: "author"`, so a kind cannot be added here without also being red.
 */
export const GITHUB_CONFLICT_KINDS: ReadonlySet<UnifiedStatusKind> = new Set([
  "not-mergeable",
  "conflict-stranded",
]);

export interface UnifiedStatus {
  kind: UnifiedStatusKind;
  /** User-facing label. Never a raw coord/GitHub enum value. */
  label: string;
  /** Brief plain-language reason / next step. May be empty. */
  reason: string;
  attention: Attention;
  /**
   * Set on every still-`waiting` row that HAS a dwell cap — see
   * `DwellEvidence`. Deliberately NOT part of `kind` or `attention`: an
   * unknown clock is not proof of a problem any more than it is proof of
   * freshness, so the row keeps its kind, its amber, its sort rank and its
   * exclusion from the needs-attention count. Only the presentation changes.
   */
  dwellEvidence?: DwellEvidence;
}

/**
 * Map an ACTIVE proposal's scheduler state to the user-facing status.
 * Coordinator terminology is translated here and nowhere else:
 * "dry-rebasing" → "Testing merge", "blocked-by-overlap" → "Waiting on
 * another PR". `cancelled` is intentionally absent — a cancelled proposal is
 * never the active one (see `pickActiveProposal`).
 */
function statusFromProposal(p: ProposalDetail): UnifiedStatus {
  switch (p.status) {
    case "queued":
      return statusFromQueuedProposal(p);
    case "dry-rebasing":
      return {
        kind: "rebasing",
        label: "Testing merge",
        reason: "coord is rebasing onto latest main",
        attention: "none",
      };
    case "awaiting-ci":
      return {
        kind: "awaiting-ci",
        label: "Awaiting CI",
        reason: "running on the merge candidate, not your branch",
        attention: "none",
      };
    case "landing":
      return {
        kind: "landing",
        label: "Landing",
        reason: "coord is pushing the merge — no action needed",
        attention: "none",
      };
    case "merged":
      return {
        kind: "merged",
        label: "Merged",
        reason: "landed by the merge train",
        attention: "none",
      };
    case "conflict":
      return {
        kind: "conflict",
        label: "Conflict",
        // Redacted: coord stores the failing git command verbatim in
        // `merge_proposals.error`, credentials included.
        reason: p.error
          ? redactSecrets(p.error)
          : "rebase or candidate CI failed — expand for details",
        attention: "author",
      };
    case "blocked-by-overlap": {
      const paths = p.repos.flatMap((r) => r.overlap_paths ?? []);
      return {
        kind: "blocked",
        label: "Waiting on another PR",
        reason:
          paths.length > 0
            ? `overlapping files: ${paths.slice(0, 2).join(", ")}${paths.length > 2 ? "…" : ""}`
            : // `||` not `??` — an empty-string error is not nullish and would
              // otherwise win, yielding a blank reason instead of this copy.
              redactSecrets(p.error) ||
              "overlapping files — lands after the other PR",
        attention: "waiting",
      };
    }
    default:
      return {
        kind: "unknown",
        label: "Syncing",
        reason: "",
        attention: "none",
      };
  }
}

/**
 * A `queued` attempt, by why the train passes over it. The two skipped forms
 * are reached only by a row without a PR of its own (a multi-repo group, a
 * proposal nobody opened a PR for): a PR row shows GitHub's answer instead.
 */
function statusFromQueuedProposal(p: ProposalDetail): UnifiedStatus {
  if (isSkippedAttempt(p)) {
    return p.park_reason === "draft"
      ? {
          kind: "draft",
          label: "Draft",
          reason: "the merge train skips it while a change in it is a draft",
          attention: "none",
        }
      : {
          kind: "conflict",
          label: "Conflict",
          reason: "the merge train skips it until its conflict is resolved",
          attention: "author",
        };
  }
  const stack = stackWaitWords(p);
  if (stack) {
    return {
      kind: "waits-for-parent",
      label: stack,
      reason: "the merge train takes it once that change has landed",
      attention: "waiting",
    };
  }
  if (!isInLine(p)) {
    // A reason this build does not know. It has no place in line that we
    // could vouch for, so it is not promised one.
    return {
      kind: "held-waiting",
      label: "Held by the merge train",
      reason: `coord names the reason "${redactSecrets(p.park_reason)}"`,
      attention: "waiting",
    };
  }
  return {
    kind: "queued",
    label: "In line for the merge train",
    reason: "waiting for its turn",
    attention: "none",
  };
}

/**
 * True when an UNSTABLE (or aggregate-failing) PR actually has a FAILED
 * check — as opposed to checks that are merely still running. Prefers
 * coord's named `failing_contexts` (new optional field); falls back to the
 * aggregate `ci_conclusion` when the arrays are absent (older coord
 * deploys omit them entirely). Shared by prPipeline, PrsTable, and
 * MergePipeline so "failed" vs "still running" never drifts between
 * surfaces.
 *
 * One deliberate exception: the CLEAN arm of the status classifier does NOT
 * use this helper. A CLEAN row whose lifecycle is still `pending` is the
 * just-pushed-head shape (whitespace-engine#59), where an aggregate `failure`
 * may be the previous head's run; there only a NAMED failure counts. Whether
 * that rule should become this helper's is a separate change across the
 * surfaces that share it.
 */
export function unstableHasFailure(
  pr: Pick<PrRow, "failing_contexts" | "ci_conclusion">
): boolean {
  return (
    (pr.failing_contexts?.length ?? 0) > 0 || pr.ci_conclusion === "failure"
  );
}

/** "security, test (windows) +2 more" — at most 3 named check contexts. */
export function formatContextNames(names: readonly string[]): string {
  const shown = names.slice(0, 3).join(", ");
  return names.length > 3 ? `${shown} +${names.length - 3} more` : shown;
}

// ----------------------------------------------------------------------------
// CI-duration-aware conflict severity (plan
// 2026-07-17-fleet-ci-duration-aware-severity).
//
// A TRUE merge conflict (`DIRTY` / `mergeable===false`) is NOT uniformly
// "act now". Coord rebases each candidate when it cuts it, just before it
// tests+merges it (it never resolves a textual conflict itself),
// so on a repo whose candidate CI runs ~2h and whose PR is deep in the land
// queue, resolving the conflict *now* only means it goes stale again before
// coord reaches it. The severity model:
//   - long CI DAMPENS conflict urgency  → amber ("resolve at merge")
//   - front-of-queue AMPLIFIES it       → red   ("blocks now")
// Everything is driven by the optional per-repo `MergeEconomics` read, with a
// hardcoded fallback so the feature works before that read deploys.
// ----------------------------------------------------------------------------

/**
 * A repo whose candidate CI p90 at/above this reads as "long CI", where a
 * conflict deep in the queue de-escalates to amber. Default 30m; overridden
 * per-repo by `MergeEconomics.candidate_ci_p90_secs` when present.
 */
export const LONG_CI_THRESHOLD_MS = 30 * 60 * 1000;

/**
 * Static long-CI repo hints used ONLY when economics is absent (the common
 * case until `coord_query_merge_economics` deploys). qontinui-runner's windows
 * job runs ~60–120m — see MEMORY: "runner windows CI ~2h serializes the train".
 */
export const LONG_CI_REPO_HINTS: readonly string[] = ["qontinui-runner"];

/**
 * Queue depth at/below which a repo's land queue is "near the front": the merge
 * train reaches this repo's PRs soon, so a conflict here blocks imminently and
 * stays RED even on a long-CI repo. Only consulted when economics carries
 * `queue_depth`; absent ⇒ proximity defaults to "not-front".
 */
export const FRONT_QUEUE_DEPTH_THRESHOLD = 2;

/**
 * Floor for how long a TRUE conflict may stay de-escalated to amber before it
 * re-escalates to red. Per-repo the real cutoff is `max(this, 2 × candidate-CI
 * p90)` — see `waitingDwellCapMs`.
 *
 * Why a hatch is needed at all: `conflict-deferred` says "resolve this at
 * merge", which is sound ONLY while "coord reaches this PR soon" holds. coord
 * lands by rebase and cannot rebase past a true conflict — its dry-rebase ends
 * `could not apply` and the proposal goes terminal. So the PR never reaches the
 * front of the queue, the amber label never converts to red, and the row stays
 * out of the needs-attention count indefinitely. Measured 2026-07-20: 17 open
 * PRs stranded fleet-wide, oldest 752h; the trigger case (coord#1066) sat 4
 * days on a textual conflict with its fix fully implemented. Deferral is a
 * scheduling optimisation, not a terminal state — it has to expire.
 */
export const CONFLICT_DEFERRAL_MAX_MS = 6 * 60 * 60 * 1000;

/**
 * Look up a repo's economics by full `owner/name` then by short name.
 *
 * coord keys the economics map by `owner/name`; some row sources carry the
 * short name only. Exported so the Train tab resolves repo keys through the
 * SAME normalizer as the severity model, rather than a second spelling.
 */
export function economicsFor(
  repo: string,
  economics: Record<string, MergeEconomics> | undefined
): MergeEconomics | undefined {
  if (!economics) return undefined;
  return economics[repo] ?? economics[shortRepo(repo)];
}

// ---------------------------------------------------------------------------
// Candidate-CI churn — the fleet-wide "green CI discarded" reading.
//
// Plan 2026-07-27-coord-green-candidates-discarded-always-zero. coord's
// `green_candidates_discarded` is `Option<u64>`: `null` means coord could not
// measure it, and it is NEVER 0. The reading therefore sums only the repos
// that MEASURED a value and counts the rest as unknown, and when nothing was
// measured it says "unknown" rather than printing a zero — an absent number
// on a page about waste reading as "no waste" is the failure mode the plan
// documented. The health strip and the Train tab both render THIS reading,
// so the two surfaces show one number.
// ---------------------------------------------------------------------------

export interface CandidateChurn {
  /**
   * Sum of `green_candidates_discarded` over the repos that measured it.
   * `null` when NO repo did (including an empty economics map — coord's read
   * failed entirely). Never coerce to 0.
   */
  greenDiscarded: number | null;
  /** Repos in the map whose `green_candidates_discarded` was null/absent. */
  greenDiscardedUnknownRepos: number;
  /** Same shape for `base_mismatch_discards`. */
  baseMoveDiscards: number | null;
  baseMoveDiscardsUnknownRepos: number;
  /** Repos that measured `green_candidates_discarded`. */
  measuredRepos: number;
  /**
   * coord's own statement of what the green count counted — the distinct
   * `green_candidates_discarded_basis` strings (or `coverage_note` where a
   * repo served no basis), joined. `null` when coord served neither for any
   * repo.
   */
  basis: string | null;
}

/** Sum a nullable counter over repos: measured total + unknown-repo count. */
function sumMeasured(
  economics: MergeEconomics[],
  pick: (e: MergeEconomics) => number | null | undefined
): { total: number | null; unknownRepos: number } {
  let total: number | null = null;
  let unknownRepos = 0;
  for (const e of economics) {
    const v = pick(e);
    if (typeof v === "number" && Number.isFinite(v)) {
      total = (total ?? 0) + v;
    } else {
      unknownRepos += 1;
    }
  }
  return { total, unknownRepos };
}

export function deriveCandidateChurn(
  economicsByRepo: Record<string, MergeEconomics> | undefined
): CandidateChurn {
  const all = Object.values(economicsByRepo ?? {}).filter(
    (e): e is MergeEconomics => e != null && typeof e === "object"
  );
  const green = sumMeasured(all, (e) => e.green_candidates_discarded);
  const base = sumMeasured(all, (e) => e.base_mismatch_discards);

  const bases = new Set<string>();
  for (const e of all) {
    const b = e.green_candidates_discarded_basis ?? e.coverage_note;
    if (typeof b === "string" && b.trim()) bases.add(b.trim());
  }

  return {
    greenDiscarded: green.total,
    greenDiscardedUnknownRepos: green.unknownRepos,
    baseMoveDiscards: base.total,
    baseMoveDiscardsUnknownRepos: base.unknownRepos,
    measuredRepos: all.length - green.unknownRepos,
    basis: bases.size > 0 ? [...bases].join("; ") : null,
  };
}

/**
 * The health-strip badge text for the churn reading, exactly:
 *
 * - `green CI discarded 15`
 * - `green CI discarded 15 (2 repos unknown)` — some repo served null
 * - `green CI discarded unknown` — coord answered and NO repo measured it.
 *   Shown, not omitted: honesty about uncertainty is the rule. Before the first
 *   answer the strip says so itself and does not ask here.
 */
export function candidateChurnBadgeLabel(churn: CandidateChurn): string {
  if (churn.greenDiscarded === null) return "green CI discarded unknown";
  const k = churn.greenDiscardedUnknownRepos;
  const unknown = k > 0 ? ` (${k} repo${k === 1 ? "" : "s"} unknown)` : "";
  return `green CI discarded ${churn.greenDiscarded}${unknown}`;
}

/**
 * The badge's hover text: coord's basis when it served one, otherwise a plain
 * statement of WHY the number is unknown — never an empty title.
 */
export function candidateChurnBadgeTitle(churn: CandidateChurn): string {
  if (churn.basis) return churn.basis;
  if (churn.greenDiscarded === null) {
    return (
      "coord did not measure green-candidate discards for any repo. " +
      "Unknown, not zero."
    );
  }
  return (
    `Merge candidates whose CI reached green and were then discarded, ` +
    `summed over ${churn.measuredRepos} repo` +
    `${churn.measuredRepos === 1 ? "" : "s"} that measured it.`
  );
}

/**
 * Is this a long-CI repo? Prefers the measured `candidate_ci_p90_secs`; falls
 * back to the static repo-name hint when economics is absent for the repo.
 */
export function isLongCiRepo(
  repo: string,
  economics?: Record<string, MergeEconomics>
): boolean {
  const econ = economicsFor(repo, economics);
  if (econ?.candidate_ci_p90_secs != null) {
    return econ.candidate_ci_p90_secs * 1000 >= LONG_CI_THRESHOLD_MS;
  }
  const short = shortRepo(repo);
  return LONG_CI_REPO_HINTS.some((h) => short === h || repo === h);
}

/**
 * Is this repo's land queue near the front? A conflict on a near-front repo
 * stays RED regardless of CI duration. Derived from the economics `queue_depth`
 * (shallow queue ⇒ near front); "not-front" when economics is absent — a
 * conflicted PR has no active proposal, so it has no per-PR queue position of
 * its own (report §Grounding: "no proposal + conflict" ⇒ NOT-front).
 */
export function isNearFrontOfQueue(
  repo: string,
  economics?: Record<string, MergeEconomics>
): boolean {
  const econ = economicsFor(repo, economics);
  return (
    econ?.queue_depth != null && econ.queue_depth <= FRONT_QUEUE_DEPTH_THRESHOLD
  );
}

/**
 * True when the PR has checks that are still RUNNING (no verdict yet).
 * Prefers coord's named `pending_contexts`; falls back to the aggregate
 * `ci_lifecycle` when the arrays are absent (older coord deploys omit them).
 * This is the "just wait" signal — it must never be reported as a failure.
 */
export function hasPendingChecks(
  pr: Pick<PrRow, "pending_contexts" | "ci_lifecycle">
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
  pr: Pick<PrRow, "pr_state" | "merge_commit_sha" | "merge_status">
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

/**
 * Base kind → the kind it escalates to once its dwell cap is exceeded.
 *
 * Every `waiting` kind but `waits-for-parent` is a wait on the near future ("behind — coord may
 * freshen it", "lands after the other PR", "resolve at merge") that decays
 * into a falsehood when the future doesn't arrive — so every one of them gets
 * an expiry here — `behind-held-waiting` included: its grade spans holds
 * that never clear on their own (a blocking label, dry-run mode), so without
 * an expiry it would sit amber, outside the needs-attention count, forever.
 * A kind absent from this map never escalates.
 */
export const STALE_ESCALATION: Partial<
  Record<UnifiedStatusKind, UnifiedStatusKind>
> = {
  "needs-rebase": "needs-rebase-stale",
  "behind-freshening": "needs-rebase-stale",
  blocked: "blocked-stale",
  "conflict-deferred": "conflict-stranded",
  "behind-held-waiting": "behind-held-stale",
  "held-waiting": "held-stale",
};

/**
 * The kinds that can escalate — exactly `STALE_ESCALATION`'s key set. Cap
 * lookups take this instead of the full union so asking for a dwell cap on a
 * kind that has none is unrepresentable, not silently defaulted.
 */
export type EscalatableKind =
  | "needs-rebase"
  | "behind-freshening"
  | "blocked"
  | "conflict-deferred"
  | "behind-held-waiting"
  | "held-waiting";

function isEscalatable(kind: UnifiedStatusKind): kind is EscalatableKind {
  return STALE_ESCALATION[kind] !== undefined;
}

/**
 * How long a waiting kind may dwell before it escalates; per-repo where
 * economics allows.
 *
 * `conflict-deferred`: two full worst-case candidate runs (long enough that a
 * genuinely-queued PR would have been reached), floored at
 * `CONFLICT_DEFERRAL_MAX_MS` so a fast repo still gets a grace window rather
 * than flipping red the moment a conflict appears — unchanged from web#813.
 * `needs-rebase` / `blocked`: four candidate runs, floored at
 * `WAITING_STALE_MAX_MS` — a longer leash, since coord may genuinely service
 * these (the BEHIND freshen; the overlap serializer) and only a full day of
 * silence shows it is not.
 */
export function waitingDwellCapMs(
  kind: EscalatableKind,
  repo: string,
  economics?: Record<string, MergeEconomics>
): number {
  const econ = economicsFor(repo, economics);
  const p90Ms =
    econ?.candidate_ci_p90_secs != null ? econ.candidate_ci_p90_secs * 1000 : 0;
  if (kind === "conflict-deferred") {
    return Math.max(CONFLICT_DEFERRAL_MAX_MS, 2 * p90Ms);
  }
  return Math.max(WAITING_STALE_MAX_MS, 4 * p90Ms);
}

/**
 * How long this PR has been stuck in conflict, in ms, or `null` when nothing
 * can say.
 *
 * Reads coord's strand clock (`conflict_age_secs`) and nothing else. The
 * proposal history carried in `attempts` CANNOT answer this: coord's terminal
 * `conflict` proposals are excluded from the in-flight queue feed, so a
 * stranded PR arrives here with an EMPTY attempts array — which is exactly why
 * it renders via `statusFromGitHub` in the first place.
 *
 * `null` means "no evidence" and the caller must keep the existing amber
 * rather than invent a strand. Absence is not proof of freshness — an older
 * coord deploy omits the field entirely.
 */
export function conflictStrandedForMs(
  pr: Pick<PrRow, "conflict_age_secs">
): number | null {
  const secs = pr.conflict_age_secs;
  if (secs == null || !Number.isFinite(secs) || secs < 0) return null;
  return secs * 1000;
}

/**
 * How long since coord last observed GitHub activity on this PR, in ms, or
 * `null` when nothing can say.
 *
 * Reads coord's universal staleness clock (`last_activity_secs` — a
 * `pr_events` ingest/review floor, so a comment or review resets it) and
 * nothing else. This is the dwell clock for the non-conflict waiting kinds;
 * `conflict-deferred` keeps its more precise per-conflict sibling
 * `conflictStrandedForMs`.
 *
 * `null` means "no evidence" and the caller must keep the existing amber
 * rather than invent a stall. Absence is not proof of freshness — an older
 * coord deploy omits the field entirely, and so does a PR with no recorded
 * events.
 */
export function lastActivityForMs(
  pr: Pick<PrRow, "last_activity_secs">
): number | null {
  const secs = pr.last_activity_secs;
  if (secs == null || !Number.isFinite(secs) || secs < 0) return null;
  return secs * 1000;
}

/**
 * The single decision point for dwell-cap escalation. Pure.
 *
 * Returns the input status unchanged unless ALL of: the kind has an
 * escalation target in `STALE_ESCALATION`, the status is actually `waiting`
 * (a running check is not a stale promise, and escalation only ever moves
 * `waiting → author` — never the reverse, never from `none`), and `dwellMs`
 * is finite evidence past the cap. Absence of a clock (`null`, `NaN`,
 * negative) is never evidence of staleness — the row renders exactly as it
 * does today.
 */
export function escalateStaleWaiting(
  status: UnifiedStatus,
  dwellMs: number | null,
  cap: number
): UnifiedStatus {
  const target = STALE_ESCALATION[status.kind];
  if (target === undefined) return status;
  if (status.attention !== "waiting") return status;
  if (dwellMs === null || !Number.isFinite(dwellMs) || dwellMs <= cap) {
    return status;
  }
  const dur = formatDurationShort(dwellMs);
  switch (target) {
    case "needs-rebase-stale":
      return {
        kind: target,
        label: "Behind (stalled)",
        reason:
          `no observed activity for ${dur} while behind its base — nothing ` +
          `has brought it current; needs an author look`,
        attention: "author",
      };
    case "blocked-stale":
      return {
        kind: target,
        label: "Blocked (stalled)",
        reason:
          `no observed activity for ${dur} while waiting on an overlapping PR ` +
          `— the overlap should have cleared by now; needs an author look`,
        attention: "author",
      };
    case "behind-held-stale":
      return {
        kind: target,
        label: "Behind main — held (stalled)",
        reason:
          `no observed activity for ${dur} while behind its base and held by ` +
          `another block — the hold has not cleared; needs an author look`,
        attention: "author",
      };
    case "held-stale":
      return {
        kind: target,
        label: "Held (stalled)",
        reason:
          `no observed activity for ${dur} while held (${status.label}) — ` +
          `the hold has not cleared; needs an author look`,
        attention: "author",
      };
    case "conflict-stranded":
      return {
        kind: target,
        label: "Conflict (stranded)",
        reason:
          `conflict unresolved for ${dur} — coord cannot ` +
          `rebase past it and will not reach it on its own; needs an author rebase`,
        attention: "author",
      };
    default:
      return status;
  }
}

/**
 * The user-facing sentence behind `dwellEvidence: "unknown"`. Lives here
 * with every other piece of user-facing copy this module owns; rendered by
 * `MergePipeline` on the badge title and in the expanded row.
 *
 * Deliberately NOT appended to `reason`. The inline reason is CSS-truncated at
 * 22–40 characters in the collapsed row, so a suffix there would be clipped
 * away in exactly the scan this exists to fix, while still forcing every
 * consumer that compares against `reason` to account for it (the row detail's
 * duplicate-error guard does exactly that). One bit — `dwellEvidence` — drives
 * every surface instead, so the flag and the text can never disagree.
 */
export const UNKNOWN_DWELL_NOTE =
  "coord reports no age for this wait, so this row can never escalate on " +
  "its own — check it by hand";

/**
 * Record whether a still-waiting row's dwell clock EXISTS. Pure; runs after
 * `escalateStaleWaiting`, so an already-escalated row is out of scope by
 * construction (its kind is no longer escalatable — a strand is measured by
 * definition).
 *
 * Purely additive: `kind`, `label`, `reason`, `attention`, `KIND_RANK` and the
 * needs-attention count are untouched in BOTH branches, because absence of a
 * clock is not proof of a problem any more than it is proof of freshness. It
 * does NOT invent a strand from `null` — that refusal (`escalateStaleWaiting`,
 * `conflictStrandedForMs`) is correct and stays. `measured` is ASSERTED rather
 * than implied by absence, so a later reader cannot mistake "this module never
 * looked" for "this module looked and the clock was fine".
 */
export function withDwellEvidence(
  status: UnifiedStatus,
  dwellMs: number | null
): UnifiedStatus {
  // Only a WAITING kind that has a dwell cap can be misread as "fine" — a
  // status with no cap was never going to escalate and promises nothing.
  if (!isEscalatable(status.kind)) return status;
  if (status.attention !== "waiting") return status;
  // Non-finite / negative is absence, matching the clock readers (which
  // already collapse those to `null`; this stays defensive because the
  // function is exported and its `dwellMs` is a plain number).
  const measured = dwellMs !== null && Number.isFinite(dwellMs) && dwellMs >= 0;
  return { ...status, dwellEvidence: measured ? "measured" : "unknown" };
}

/**
 * `merge_status` tokens that, on a BEHIND row, do NOT name a hold:
 * `behind-base` (coord knows of no other block — which includes a verdict it
 * never evaluated) and `ci-failed-stale-base` (its own arm) are the two the
 * freshen may act on; `ready` / `queued` say nothing blocks; `draft` /
 * `landed-open` are settled by earlier arms; `unknown` is coord saying it has
 * no verdict, which is the UNKNOWN reading, not a named hold; `conflicts` is
 * routed to the conflict arm (CI-duration-aware deferral / strand) before
 * this set is consulted. Every other token — including one this build does
 * not know — is a real predicate block, which coord's BEHIND freshen refuses
 * to act past.
 */
const BEHIND_NON_HOLD_TOKENS: ReadonlySet<string> = new Set([
  "behind-base",
  "ci-failed-stale-base",
  "ready",
  "queued",
  "draft",
  "landed-open",
  "unknown",
  "conflicts",
]);

function isBehindHoldToken(token: string | undefined): token is string {
  return !!token && !BEHIND_NON_HOLD_TOKENS.has(token);
}

const BEHIND_HELD_KIND_BY_ATTENTION: Record<Attention, UnifiedStatusKind> = {
  author: "behind-held-author",
  waiting: "behind-held-waiting",
  none: "behind-held-none",
};

/**
 * A BEHIND PR coord's predicate holds for another reason (plan
 * `2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act`,
 * D2 step 1).
 *
 * Attention is NOT decided here: it is the audited per-token grade both PR
 * pages share, read by `readMergeStatus`, which falls to that table's
 * `unknown` row (the ignorance floor) for a token this build does not know and
 * turns a healthy stack amber.
 * The grade then picks the kind (`BEHIND_HELD_KIND_BY_ATTENTION`), so
 * `ATTENTION_BY_KIND[kind] === attention` holds by construction and the
 * kind-keyed badge palette paints the hold in that grade's colour family.
 */
function behindHeldStatus(pr: PrRow, token: string): UnifiedStatus {
  const { attention } = readMergeStatus(pr);
  const stacked = waitsForParent(pr);
  // Redacted like every other coord-authored sentence this module renders.
  const block = redactSecrets(pr.blocking_summary?.trim() ?? "") || token;
  return {
    kind: stacked
      ? "waits-for-parent"
      : BEHIND_HELD_KIND_BY_ATTENTION[attention],
    label: stacked ? STACKED_WORDS : "Behind main — held",
    reason: `behind ${pr.base_branch} — coord updates it only once this clears: ${block}`,
    attention,
  };
}

/**
 * A PR that is current and green while coord names a block: the words and
 * colour both PR pages share, the merge rule in words, and how long nothing
 * has happened on it.
 */
function heldStatus(pr: PrRow): UnifiedStatus {
  const { words, attention } = readMergeStatus(pr);
  const rule = blockReasonWords(pr.block_reason_code);
  const summary = redactSecrets(pr.blocking_summary?.trim() ?? "");
  const idleMs = lastActivityForMs(pr);
  return {
    kind: waitsForParent(pr)
      ? "waits-for-parent"
      : attention === "author"
        ? "held-author"
        : "held-waiting",
    label: words.charAt(0).toUpperCase() + words.slice(1),
    reason: [
      rule,
      idleMs === null
        ? "last activity not reported"
        : `last activity ${formatDurationShort(idleMs)} ago`,
      summary && summary !== pr.block_reason_code && `coord: ${summary}`,
    ]
      .filter(Boolean)
      .join(" · "),
    attention: attention === "author" ? "author" : "waiting",
  };
}

function checksFailingStatus(pr: PrRow): UnifiedStatus {
  const failing = pr.failing_contexts ?? [];
  return {
    kind: "checks-failing",
    label: "Checks failing",
    reason:
      failing.length > 0
        ? `failing: ${formatContextNames(failing)} — push a fix`
        : "branch CI reports a failing check — push a fix",
    attention: "author",
  };
}

/** Tokens about the checks themselves: while checks run, those say it better. */
const CHECK_TOKENS: ReadonlySet<string> = new Set([
  "ci-failed",
  "ci-failed-infra-kill",
  "required-checks-missing",
]);

/**
 * The hold coord names on a PR in which GitHub sees no failure, else `null`.
 * `ci-pending` never counts: the checks GitHub knows of say the same or have
 * all passed, so coord's view only lags.
 */
function coordHold(pr: PrRow, checksRunning: boolean): UnifiedStatus | null {
  const token = pr.merge_status;
  if (!isBehindHoldToken(token) || token === "ci-pending") return null;
  if (checksRunning && CHECK_TOKENS.has(token)) return null;
  if (token === "ci-failed") {
    return {
      kind: "checks-failing",
      label: "Checks failing",
      reason: "coord sees a failing check — push a fix",
      attention: "author",
    };
  }
  return heldStatus(pr);
}

/**
 * A BEHIND or stale-base row with no hold: what coord served about the freshen,
 * read through the function `/admin/coord/prs` renders from. The UNKNOWN
 * reading keeps kind `needs-rebase`, so its dwell cap still re-escalates it.
 * The dwell-evidence bit is left to `withDwellEvidence`: it describes whether
 * a dwell CLOCK exists, and forcing it to `unknown` here would claim "coord
 * reports no age" for a row whose clock coord does report.
 */
function behindFreshenStatus(pr: PrRow): UnifiedStatus {
  const reading = readBehindFreshen(pr);
  return {
    kind: reading.kind ?? "needs-rebase",
    label: reading.label ?? "Needs rebase",
    reason: reading.reason,
    attention: reading.attention,
  };
}

/**
 * Status for a PR with NO merge attempt that counts — GitHub's view decides.
 * Precedence (report §C/§7): merged (terminal, and it outranks the stale
 * pr_state a fast-forward land leaves behind) > draft > in the queue >
 * behind-main >
 * hard-unmergeable > BLOCKED (itself split by cause: review demanded /
 * checks failed / checks still running) > failing checks > held by coord >
 * clean.
 *
 * `economics` (optional; default `{}`) drives CI-duration-aware conflict
 * severity — see the DIRTY branch below.
 */
function statusFromGitHub(
  pr: PrRow,
  economics: Record<string, MergeEconomics> = {}
): UnifiedStatus {
  // Merged wins over draft: a landed PR is terminal, and coord's
  // recently-merged rows keep whatever pr_state GitHub last mirrored.
  if (isMergedPr(pr)) {
    return {
      kind: "merged",
      label: "Merged",
      reason: pr.merge_commit_sha
        ? `landed on ${pr.base_branch} as ${pr.merge_commit_sha.slice(0, 7)}`
        : pr.merge_status === "landed-open"
          ? `landed on ${pr.base_branch} by coord — GitHub has not closed the PR yet`
          : `landed on ${pr.base_branch}`,
      attention: "none",
    };
  }
  if (pr.pr_state === "draft" || pr.merge_state_status === "DRAFT") {
    return {
      kind: "draft",
      label: "Draft",
      reason: "parked by the author — not in the pipeline until marked ready",
      attention: "none",
    };
  }
  if (standsInQueue(pr)) {
    return {
      kind: "queued",
      label: IN_THE_QUEUE_WORDS,
      reason: "it lands with the next run that passes",
      attention: "none",
    };
  }
  // BEHIND is NOT a promise that coord will bring the branch current. Coord's
  // BEHIND freshen (`PUT update-branch`) refuses every PR its merge predicate
  // blocks, gives up after a per-PR attempt ceiling, is suppressed by a content
  // gate and has kill switches; the train's candidate rebase reaches only an
  // admitted PR and never resolves a conflict. So the arm reads what coord
  // DOES serve — `merge_status`, then `freshen` — and never says "no action
  // needed" (plan
  // `2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act`,
  // D2). A BEHIND row carrying `ci-failed-stale-base` falls through to
  // the more specific stale-base arm directly below, and a conflicted one
  // (`mergeable === false`, or coord's `conflicts`) to the conflict arm, so
  // its CI-duration-aware deferral / strand logic still applies.
  const behindConflicted =
    pr.mergeable === false || pr.merge_status === "conflicts";
  if (
    pr.merge_state_status === "BEHIND" &&
    pr.merge_status !== "ci-failed-stale-base" &&
    !behindConflicted
  ) {
    if (isBehindHoldToken(pr.merge_status)) {
      return behindHeldStatus(pr, pr.merge_status);
    }
    // `behind-base` (no other block coord knows of), or no verdict at all.
    return behindFreshenStatus(pr);
  }
  // coord's `ci-failed-stale-base` merge_status overrides the raw CI fields the
  // same way `landed-open` overrides them in `isMergedPr`: coord diagnosed the
  // red as sitting on a base `main` has moved past, so the red may be main's
  // rather than the author's. Coord's stale-base freshen MAY update the branch
  // and re-run CI, but it refuses a whole sub-population (a distance-only stale
  // base is never freshened), so the row reads what coord served rather than
  // promising the freshen. Without the override the frozen red falls through to `checks-failing` and
  // asks the author to "push a fix" for main's failure.
  if (pr.merge_status === "ci-failed-stale-base") {
    return behindFreshenStatus(pr);
  }
  if (
    pr.mergeable === false ||
    pr.merge_state_status === "DIRTY" ||
    (pr.merge_state_status === "BEHIND" && behindConflicted)
  ) {
    const longCi = isLongCiRepo(pr.repo, economics);
    const nearFront = isNearFrontOfQueue(pr.repo, economics);
    // RED — "act now": short-CI repo (a conflict blocks the fast train), OR
    // near the front of the land queue (coord reaches it imminently). long CI
    // dampens, front-of-queue amplifies.
    if (!longCi || nearFront) {
      return {
        kind: "not-mergeable",
        label: "Not mergeable",
        reason:
          longCi && nearFront
            ? "conflict — blocks now (near the front of the merge train)"
            : "conflict — blocks now",
        attention: "author",
      };
    }
    // AMBER — "resolve just-before-merge": long-CI repo, not near the front.
    // coord only rebases this candidate right before it merges it, so resolving
    // the conflict now would just go stale. De-escalated: NOT counted as
    // "needs attention" (that count stays true-urgency only). Bounded by the
    // shared dwell-cap escalation in `buildPipelineRows` (deferred →
    // conflict-stranded past the per-repo window, on the precise
    // `conflictStrandedForMs` clock), so this can never become a permanent
    // parking state.
    const econ = economicsFor(pr.repo, economics);
    const ciMs =
      econ?.candidate_ci_p90_secs != null
        ? econ.candidate_ci_p90_secs * 1000
        : CI_WAIT_RED_MS;
    const queuePart =
      econ?.queue_depth != null
        ? `${econ.queue_depth} in the merge train`
        : "far back in the merge train";
    return {
      kind: "conflict-deferred",
      label: "Conflict (resolve at merge)",
      reason: `conflict — resolve at merge (repo CI ~${formatDurationShort(ciMs)}, ${queuePart})`,
      attention: "waiting",
    };
  }
  // Its sibling: the runner died under the checks. Nothing in the code to fix,
  // and running checks without a red one are the re-run. A review that GitHub
  // blocks on is the author's all the same, so that one reads below.
  const runnerDied = pr.merge_status === "ci-failed-infra-kill";
  const reviewBlocks =
    pr.merge_state_status === "BLOCKED" &&
    (pr.review_decision === "CHANGES_REQUESTED" ||
      pr.review_decision === "REVIEW_REQUIRED");
  if (
    runnerDied &&
    !reviewBlocks &&
    (pr.failing_contexts?.length || !hasPendingChecks(pr))
  ) {
    return heldStatus(pr);
  }
  // Its unfinished checks look like running ones and never report.
  if (checksAbandoned(pr) && !reviewBlocks && !pr.failing_contexts?.length) {
    return heldStatus(pr);
  }
  if (pr.merge_state_status === "BLOCKED") {
    const failing = pr.failing_contexts ?? [];
    // GitHub reports BLOCKED for the WHOLE window in which required checks
    // have not yet reported — and on this fleet the overwhelmingly common
    // cause is simply "CI is still running", which needs nobody. Collapsing
    // all of BLOCKED into one red "Blocked by requirements" is what trained
    // the eye to ignore red. Split it by cause; only a real failure or a
    // review demand is an author-action state.
    if (pr.review_decision === "CHANGES_REQUESTED") {
      return {
        kind: "requirements",
        label: "Changes requested",
        reason:
          "a reviewer requested changes — address them and re-request review",
        attention: "author",
      };
    }
    if (pr.review_decision === "REVIEW_REQUIRED") {
      return {
        kind: "requirements",
        label: "Review required",
        reason: "a required approving review is missing — request one",
        attention: "author",
      };
    }
    if (failing.length > 0) {
      return {
        kind: "checks-failing",
        label: "Checks failing",
        reason: `required checks failing: ${formatContextNames(failing)} — push a fix`,
        attention: "author",
      };
    }
    if (hasPendingChecks(pr)) {
      const pending = pr.pending_contexts ?? [];
      return {
        kind: "checks-pending",
        label: "Checks in progress",
        reason:
          pending.length > 0
            ? `required checks still running: ${formatContextNames(pending)}`
            : "required checks still running — no action needed",
        attention: "none",
      };
    }
    // GitHub blocks a PR whose base is another PR's branch for its base alone.
    // Any other hold of coord's stays unnamed here: GitHub reports an unmet
    // requirement of its own, and that one is the author's.
    if (waitsForParent(pr)) return heldStatus(pr);
    return {
      kind: "requirements",
      label: "Blocked by requirements",
      reason:
        pr.required_checks_satisfied === false
          ? "a required check has not reported and none is running — re-run CI on the head commit"
          : "a branch ruleset / protection requirement is unmet — the PR's merge box on GitHub names it",
      attention: "author",
    };
  }
  if (
    pr.merge_state_status === "UNSTABLE" ||
    (pr.ci_lifecycle === "complete" && pr.ci_conclusion === "failure")
  ) {
    // Under a re-run, the aggregate failure is still the dead runner's.
    if (unstableHasFailure(pr) && !runnerDied) {
      return checksFailingStatus(pr);
    }
    // Optional checks do not hold a PR back; what coord names does.
    const hold = coordHold(pr, hasPendingChecks(pr));
    if (hold) return hold;
    // No named failure and no aggregate failure — the non-required checks
    // are merely still running. This branch also covers the old-coord
    // fallback where the context arrays are absent and `ci_lifecycle` is
    // still "pending": never claim "failing" without a failure signal.
    const pending = pr.pending_contexts ?? [];
    return {
      kind: "checks-pending",
      label: "Checks in progress",
      reason:
        pending.length > 0
          ? `still running: ${formatContextNames(pending)}`
          : "non-required checks still running — no action needed",
      attention: "none",
    };
  }
  if (pr.merge_state_status === "CLEAN") {
    // "Ready" is a claim that CI is green, and `CLEAN` alone does not make
    // it: coord can serve a CLEAN merge state alongside named failing or
    // running checks (whitespace-engine#59 read CLEAN with both checks QUEUED
    // on a just-pushed head). Never call such a row ready. An aggregate
    // `failure` while the lifecycle is still `pending` may be the previous
    // head's run, so only a NAMED failure outranks running checks there.
    const aggregateFailure =
      pr.ci_lifecycle !== "pending" && pr.ci_conclusion === "failure";
    if ((pr.failing_contexts?.length ?? 0) > 0 || aggregateFailure) {
      return checksFailingStatus(pr);
    }
    if (hasPendingChecks(pr)) {
      const hold = coordHold(pr, true);
      if (hold) return hold;
      const pending = pr.pending_contexts ?? [];
      return {
        kind: "checks-pending",
        label: "Checks in progress",
        reason:
          pending.length > 0
            ? `still running: ${formatContextNames(pending)}`
            : "checks still running — no action needed",
        attention: "none",
      };
    }
    // GitHub sees nothing wrong, but coord may.
    const hold = coordHold(pr, false);
    if (hold) return hold;
    return {
      kind: "ready",
      label: "Ready",
      reason: "clean and green — waiting for coord to pick it up",
      attention: "none",
    };
  }
  if (pr.failing_contexts?.length) return checksFailingStatus(pr);
  const hold = coordHold(pr, hasPendingChecks(pr));
  if (hold) return hold;
  return {
    kind: "unknown",
    label: "Syncing",
    reason:
      "GitHub is still recomputing mergeability — this resolves on its own",
    attention: "none",
  };
}

// ----------------------------------------------------------------------------
// Row building (the join)
// ----------------------------------------------------------------------------

/** One member of a multi-repo proposal group, with its PR when one exists. */
export interface GroupMember {
  repo: RepoDetail;
  pr: PrRow | null;
}

export interface PipelineRow {
  /** Stable identity: `repo::branch` for PRs, the repo-set signature for groups. */
  key: string;
  /** Full `owner/name` (first member repo for a group). */
  repo: string;
  /** Repo without the owner prefix — the scan-friendly display form. */
  repoShort: string;
  prNumber: number | null;
  branch: string;
  baseBranch: string | null;
  status: UnifiedStatus;
  /** Most recent signal — proposal state change if active, else PR refresh. */
  updatedAt: string | null;
  /**
   * When this row LANDED, for the merged tab's ordering + timestamp. Null on
   * every non-merged row, and also on a merged row whose coord deploy does not
   * yet project `merged_at` (the tab degrades to "merge time unknown" rather
   * than inventing one from `updatedAt`, which is a refresh time, not a land
   * time).
   */
  mergedAt: string | null;
  /**
   * When this row was SUBMITTED — the key the All PRs tab orders by. For a PR,
   * GitHub's open time (`PrRow.opened_at`); for a proposal-only row (no PR to
   * carry one) the earliest attempt's `created_at`, i.e. when it was submitted
   * to the merge train. Null when coord reports none: unknown, not "just now".
   */
  submittedAt: string | null;
  pr: PrRow | null;
  activeProposal: ProposalDetail | null;
  /** All proposals ever seen for this key, newest first (attempt history). */
  attempts: ProposalDetail[];
  /** Merge-candidate CI run when coord is (or was) testing this PR. */
  ciRunUrl: string | null;
  agentId: string | null;
  /** Non-null for a multi-repo proposal group (renders as sub-rows). */
  members: GroupMember[] | null;
}

function shortRepo(repo: string): string {
  return repo.includes("/") ? repo.split("/").slice(1).join("/") : repo;
}

/**
 * The identity of a single-repo pipeline row, and the React key it renders
 * under. Exported so a caller de-duplicating rows BEFORE they are built (the
 * open list and the merged list can carry the same PR at once) collapses on
 * exactly the key that would otherwise collide.
 */
export function singleKey(repo: string, branch: string): string {
  return `${repo}::${branch}`;
}

function proposalKey(p: ProposalDetail): string {
  const parts = p.repos.map((r) => singleKey(r.repo, r.branch));
  parts.sort();
  return parts.join("|");
}

/** Coord's own merge-candidate refs sometimes ingest as branches — they are
 *  scheduler plumbing, never a user's PR, and must not render as rows. */
function isMergeCandidateRef(branch: string): boolean {
  return branch.startsWith("merge-candidate/");
}

/** Newest-first sort by `updated_at` (missing timestamps sink to the end). */
function byUpdatedDesc(a: ProposalDetail, b: ProposalDetail): number {
  return (
    new Date(b.updated_at ?? 0).getTime() -
    new Date(a.updated_at ?? 0).getTime()
  );
}

/**
 * The proposal whose state IS the row's state: the newest one that wasn't
 * cancelled. Older attempts (and cancelled ones) become expandable history —
 * the fact that coord mints a fresh proposal_id per attempt is an internal
 * detail the row must not leak (report §B).
 */
export function pickActiveProposal(
  attempts: ProposalDetail[]
): ProposalDetail | null {
  return attempts.find((p) => p.status !== "cancelled") ?? null;
}

const TERMINAL: ReadonlySet<ProposalStatus> = new Set(["merged", "cancelled"]);

/**
 * Is a proposal status still LIVE — i.e. coord may still act on this attempt?
 *
 * Reads the same `TERMINAL` set the pipeline rows use, so the two can never
 * disagree about what "active" means. Deliberately treats `conflict` as ACTIVE:
 * a conflict row still occupies the head and still blocks a re-enqueue, so from
 * the operator's point of view the attempt has not gone away.
 *
 * Exported for callers that only have a bare status string — `PrRow` carries
 * `proposal_status` but no `ProposalDetail` — notably `PrHoldControl`, which
 * warns that a merge attempt already pushing cannot be recalled by a hold.
 * A null/absent status means no proposal at all, which is not active.
 */
export function proposalIsActive(status: string | null | undefined): boolean {
  if (!status) return false;
  return !TERMINAL.has(status as ProposalStatus);
}

/**
 * The attempt that says where the row stands with the merge train, or `null`:
 * a skipped attempt does not, and neither does any attempt of a PR that stands
 * in the queue before main. `PipelineRow.activeProposal` keeps the raw one.
 */
function countingAttempt(
  active: ProposalDetail | null,
  pr: PrRow | null
): ProposalDetail | null {
  if (active === null || isSkippedAttempt(active)) return null;
  return pr !== null && standsInQueue(pr) ? null : active;
}

/** {@link countingAttempt} for a built row. */
export function trainAttemptOf(row: PipelineRow): ProposalDetail | null {
  return countingAttempt(row.activeProposal, row.pr);
}

/**
 * The land time for a row, or null when it has not landed / no source carries
 * one. Two independent sources, because the two land paths stamp different
 * tables: coord's own fast-forward land stamps `merge_proposals.merged_at`,
 * while `repo_branches.merged_at` is written by whichever path closed the PR.
 * We never substitute `updated_at` — a refresh time presented as a merge time
 * would silently mis-order the merged tab on every poll.
 */
function pickMergedAt(
  status: UnifiedStatus,
  pr: PrRow | null,
  attempts: ProposalDetail[]
): string | null {
  if (status.kind !== "merged") return null;
  const newestProposalMerge = attempts.reduce<string | null>(
    (acc, a) =>
      a.merged_at && (acc === null || a.merged_at > acc) ? a.merged_at : acc,
    null
  );
  return pr?.merged_at ?? newestProposalMerge;
}

/**
 * Apply the dwell-cap escalation exactly once, at the end of the status
 * derivation — the shared exit BOTH `statusFromProposal` and
 * `statusFromGitHub` flow through, so every waiting kind is covered no matter
 * which side produced it (`blocked` comes from proposals; the other two from
 * GitHub — a hatch in only one of them is the 6-of-16 miss this generalizes).
 *
 * Clock selection: `conflict-deferred` keeps its precise per-conflict clock
 * (`conflict_age_secs`); the other kinds read the universal activity clock
 * (`last_activity_secs`). A proposal-only row has no PrRow, hence no clock,
 * hence never escalates — by design, since absence is not evidence.
 *
 * Whatever the escalation decides, a PR row is then STAMPED with whether that
 * decision rested on evidence at all (`withDwellEvidence`). The two steps are
 * separate on purpose: escalation may only fire on a real clock, while the
 * stamp is precisely the report that there wasn't one.
 *
 * The stamp is for PR ROWS ONLY. `unknown` has to mean "coord could have
 * aged this PR and didn't" — the F3 defect. A proposal-only or multi-repo
 * group row has no PrRow to age in the first place, so marking it would be
 * "not applicable" wearing the badge of "coord has a gap here", and since
 * those rows are a routine, healthy, permanent state it would paint the marker
 * over the whole page — restoring the very "everything is amber and explained,
 * move on" scan this is meant to break. It also keeps the marked set exactly
 * one row per PR, which is what `PipelineHealth.unknownDwell` reports as a PR
 * count.
 *
 * And those rows are not blind the way the F3 population was: a proposal-only
 * row's `updatedAt` is `active.updated_at`, a real scheduler state-change
 * timestamp the row renders — so its age IS on screen. The F3 PR rows showed
 * `pr.last_refreshed_at`, coord's always-fresh mirror stamp, which is exactly
 * why a month-old conflict looked minutes old.
 */
function escalateIfStale(
  status: UnifiedStatus,
  repo: string,
  pr: PrRow | null,
  economics: Record<string, MergeEconomics>
): UnifiedStatus {
  const kind = status.kind;
  if (!isEscalatable(kind)) return status;
  const dwellMs =
    pr === null
      ? null
      : kind === "conflict-deferred"
        ? conflictStrandedForMs(pr)
        : lastActivityForMs(pr);
  const escalated = escalateStaleWaiting(
    status,
    dwellMs,
    waitingDwellCapMs(kind, repo, economics)
  );
  return pr === null ? escalated : withDwellEvidence(escalated, dwellMs);
}

/**
 * Of two rows coord served for the SAME PR, is `candidate` the more truthful?
 *
 * The only discriminator that matters is `merge_commit_sha`. A phantom-open
 * row knows the PR landed (coord classified it `landed-open`) but not WHERE or
 * WHEN; its landed twin carries the sha and `merged_at`. Rendering the former
 * on the Merged tab shows strictly less than coord reported, on the one
 * surface whose entire purpose is the landing record.
 *
 * Deliberately NOT a general "newer wins": both rows come from one response,
 * so there is no ordering between them to appeal to, and `merged_at` is absent
 * from exactly the row we want to lose. Ties keep the incumbent, which makes
 * the collapse stable and order-independent.
 */
function landedRowWins(candidate: PrRow, held: PrRow): boolean {
  return held.merge_commit_sha == null && candidate.merge_commit_sha != null;
}

/**
 * Fuse the pipeline's two PR reads into ONE row per PR.
 *
 * ## The duplicate this exists for
 *
 * coord ff-lands by pushing rebased commits straight to the base branch, so
 * GitHub never auto-closes the PR: it sits "phantom-open" until coord's
 * straggler sweep. `GET /pr-merge/prs?include_merged=` then returns the SAME
 * PR twice **inside one response** — once in the open/draft list it always
 * serves, and once among the recently-landed rows it appends. `isMergedPr`
 * accepts both (one for `merge_status === "landed-open"`, one for its sha), so
 * both reach the caller's merged array.
 *
 * Two PrRows sharing a `singleKey` become two `PipelineRow`s sharing a React
 * key, and the PR renders twice — operator-reported 2026-09-20 against
 * `qontinui-runner#1538` and `qontinui-coord#2258`, each appearing once as
 * "landed on main by coord — GitHub has not closed the PR yet" and once as
 * "landed on main as <sha>".
 *
 * ## Why the previous fix did not cover it
 *
 * The caller already subtracted `merged` from `open`, with a comment about
 * this exact ff-land mechanic. That collapse is real and still applies — but
 * it only ever compared the two ARRAYS. When coord puts both copies in the
 * SAME array, the comparison never looks at them, and the guard reads as
 * complete while the duplicate walks straight through it. Collapsing within
 * `merged` first is what closes that, and doing it here rather than in the
 * component is R8: the derivation is exhaustively testable without a render.
 *
 * Returns live-open rows first, then one row per landed PR, preserving each
 * input's relative order — the same shape the caller built by hand before.
 */
export function fusePipelinePrs(open: PrRow[], merged: PrRow[]): PrRow[] {
  const landedByKey = new Map<string, PrRow>();
  for (const pr of merged) {
    const key = singleKey(pr.repo, pr.branch);
    const held = landedByKey.get(key);
    if (!held || landedRowWins(pr, held)) landedByKey.set(key, pr);
  }
  // A PR whose land coord already knows about is not live work, whichever of
  // its two shapes survived above.
  const liveOpen = open.filter(
    (pr) => !landedByKey.has(singleKey(pr.repo, pr.branch))
  );
  return [...liveOpen, ...landedByKey.values()];
}

/** Earliest `created_at` across proposal attempts, or null when there are none. */
function earliestCreatedAt(attempts: ProposalDetail[]): string | null {
  let best: string | null = null;
  let bestMs = Infinity;
  for (const a of attempts) {
    const ms = new Date(a.created_at).getTime();
    if (!Number.isNaN(ms) && ms < bestMs) {
      best = a.created_at;
      bestMs = ms;
    }
  }
  return best;
}

/**
 * One PR row's status: its counting attempt's, else GitHub's answer. `bundle`
 * is the attempt of the multi-repo group the PR belongs to, if any.
 */
function statusOfPrRow(
  pr: PrRow,
  active: ProposalDetail | null,
  counting: ProposalDetail | null,
  bundle: ProposalDetail | null,
  economicsByRepo: Record<string, MergeEconomics>
): UnifiedStatus {
  if (counting && !isMergedPr(pr)) return statusFromProposal(counting);
  const github = statusFromGitHub(pr, economicsByRepo);
  // GitHub can lag behind the conflict (or draft) the train already tripped
  // over. A change the train skips is not ready, whatever GitHub still says.
  if (github.kind !== "ready") return github;
  if (active && isSkippedAttempt(active)) return statusFromProposal(active);
  if (!bundle || !proposalIsActive(bundle.status)) return github;
  const parked = bundle.status === "queued" && !isInLine(bundle);
  if (parked || bundle.status === "conflict") {
    // Coord does not say which change of the bundle is the cause, so the
    // bundle's own row carries it and this one only waits.
    return {
      kind: "waits-for-parent",
      label: "Waits for its bundle",
      reason: `it lands together with its bundle: ${statusFromProposal(bundle).reason}`,
      attention: "waiting",
    };
  }
  // The train has it, through the bundle.
  return statusFromProposal(bundle);
}

export function buildPipelineRows(
  prs: PrRow[],
  proposals: ProposalDetail[],
  economicsByRepo: Record<string, MergeEconomics> = {}
): PipelineRow[] {
  // Group every proposal (any status — history included) by its repo-set key.
  const byKey = new Map<string, ProposalDetail[]>();
  for (const p of proposals) {
    if (p.repos.length === 0) continue;
    if (p.repos.every((r) => isMergeCandidateRef(r.branch))) continue;
    const key = proposalKey(p);
    const list = byKey.get(key);
    if (list) list.push(p);
    else byKey.set(key, [p]);
  }
  for (const list of byKey.values()) list.sort(byUpdatedDesc);

  const prByKey = new Map<string, PrRow>();
  for (const pr of prs) {
    if (!isMergeCandidateRef(pr.branch)) {
      prByKey.set(singleKey(pr.repo, pr.branch), pr);
    }
  }

  const bundleByPrKey = new Map<string, ProposalDetail>();
  for (const attempts of byKey.values()) {
    const active = pickActiveProposal(attempts);
    if (!active || active.repos.length < 2) continue;
    for (const r of active.repos) {
      bundleByPrKey.set(singleKey(r.repo, r.branch), active);
    }
  }

  const rows: PipelineRow[] = [];
  const consumedProposalKeys = new Set<string>();

  // --- one row per PR -------------------------------------------------------
  for (const pr of prs) {
    if (isMergeCandidateRef(pr.branch)) continue;
    const key = singleKey(pr.repo, pr.branch);
    const attempts = byKey.get(key) ?? [];
    if (attempts.length > 0) consumedProposalKeys.add(key);
    const active = pickActiveProposal(attempts);
    // A landed PR is terminal, and terminal outranks any proposal state. The
    // proposal branch used to win unconditionally, so a PR merged by the merge
    // button while a coord proposal still sat `queued`/`conflict` rendered as
    // unfinished work — and, once the merged tab's count came from coord, as a
    // landing the tab claimed but did not show. `statusFromGitHub` already
    // encodes "merged wins"; this just stops the proposal from pre-empting it.
    const counting = countingAttempt(active, pr);
    const status = escalateIfStale(
      statusOfPrRow(
        pr,
        active,
        counting,
        bundleByPrKey.get(key) ?? null,
        economicsByRepo
      ),
      pr.repo,
      pr,
      economicsByRepo
    );
    rows.push({
      key,
      repo: pr.repo,
      repoShort: shortRepo(pr.repo),
      prNumber: pr.pr_number,
      branch: pr.branch,
      baseBranch: pr.base_branch,
      status,
      updatedAt: active ? active.updated_at : pr.last_refreshed_at,
      mergedAt: pickMergedAt(status, pr, attempts),
      submittedAt: pr.opened_at ?? null,
      pr,
      activeProposal: active,
      attempts,
      ciRunUrl:
        active?.repos.find((r) => r.ci_run_url)?.ci_run_url ??
        attempts.flatMap((a) => a.repos).find((r) => r.ci_run_url)
          ?.ci_run_url ??
        null,
      agentId: active?.agent_id ?? attempts[0]?.agent_id ?? null,
      members: null,
    });
  }

  // --- proposal-only rows (no matching PR) + multi-repo groups --------------
  for (const [key, attempts] of byKey) {
    if (consumedProposalKeys.has(key)) continue;
    const active = pickActiveProposal(attempts);
    if (!active) continue; // every attempt cancelled and no PR → nothing to show
    const first = active.repos[0];
    if (!first) continue; // unreachable: zero-repo proposals never enter byKey
    const isGroup = active.repos.length > 1;
    // Same escalation path as the PR rows, with no PrRow → no dwell clock →
    // never escalates here. Uniform code, absence-is-no-evidence semantics.
    // NB for GROUP rows the member PRs (looked up below for `members`) DO
    // carry clocks; not feeding them is deliberate under-escalation — the
    // safe direction. Feeding `max(member clocks)` is a product decision,
    // not a bug fix.
    const status = escalateIfStale(
      statusFromProposal(active),
      first.repo,
      null,
      economicsByRepo
    );
    rows.push({
      key,
      repo: first.repo,
      repoShort: shortRepo(first.repo),
      prNumber: null,
      branch: first.branch,
      baseBranch: null,
      status,
      updatedAt: active.updated_at,
      mergedAt: pickMergedAt(status, null, attempts),
      submittedAt: earliestCreatedAt(attempts),
      pr: null,
      activeProposal: active,
      attempts,
      ciRunUrl: active.repos.find((r) => r.ci_run_url)?.ci_run_url ?? null,
      agentId: active.agent_id,
      members: isGroup
        ? active.repos.map((r) => ({
            repo: r,
            pr: prByKey.get(singleKey(r.repo, r.branch)) ?? null,
          }))
        : null,
    });
  }

  // --- queue positions -------------------------------------------------------
  const queued = rows
    .filter((r) => {
      const attempt = trainAttemptOf(r);
      return attempt !== null && isInLine(attempt);
    })
    .sort(
      (a, b) =>
        new Date(a.activeProposal!.created_at).getTime() -
        new Date(b.activeProposal!.created_at).getTime()
    );
  queued.forEach((row, i) => {
    row.status = {
      ...row.status,
      reason: `${ordinal(i + 1)} in line for the merge train — no action needed`,
    };
  });

  rows.sort(compareRows);
  return rows;
}

function ordinal(n: number): string {
  const rem10 = n % 10;
  const rem100 = n % 100;
  if (rem10 === 1 && rem100 !== 11) return `${n}st`;
  if (rem10 === 2 && rem100 !== 12) return `${n}nd`;
  if (rem10 === 3 && rem100 !== 13) return `${n}rd`;
  return `${n}th`;
}

/**
 * Triage order (report §8 — "scanning 20+ rows and immediately spotting the
 * blocked ones"): rows needing the author first, then waiting-on-others, then
 * in-flight by pipeline position, idle, and finally terminal/dormant states.
 */
const KIND_RANK: Record<UnifiedStatusKind, number> = {
  conflict: 0,
  // A strand is act-now by definition — it has already waited longer than the
  // deferral window, so it sorts with the other author-blocked rows.
  "conflict-stranded": 0,
  // Same for the expired waiting promises: each has already dwelled past its
  // cap, so both sort with the author-blocked cluster.
  "needs-rebase-stale": 0,
  "blocked-stale": 0,
  "not-mergeable": 0,
  requirements: 0,
  "checks-failing": 0,
  "needs-rebase": 0,
  // Refused from the first second: the author-blocked cluster.
  "behind-freshen-refused": 0,
  "behind-held-author": 0,
  "behind-held-stale": 0,
  "held-author": 0,
  "held-stale": 0,
  blocked: 1,
  "behind-held-waiting": 1,
  "held-waiting": 1,
  "waits-for-parent": 1,
  // Coord said it is on it: the waiting band, not the author-blocked one.
  "behind-freshening": 1,
  // De-escalated conflict: "soon, not now" — sorts with the waiting-on-others
  // band, below the true act-now (rank 0) rows, above in-flight/idle.
  "conflict-deferred": 1,
  landing: 2,
  "awaiting-ci": 3,
  "checks-pending": 4,
  // Held only by running CI: the same band as the checks it waits on.
  "behind-held-none": 4,
  rebasing: 5,
  queued: 6,
  ready: 7,
  unknown: 8,
  draft: 9,
  merged: 10,
};

/**
 * Where a row coord served a next step for sorts, by WHO acts — the same
 * bands `KIND_RANK` uses (0 act-now, 1 waiting on others, 2 landing, 3-4 CI,
 * 6 queued/idle, 9 parked), so a row with coord's step and a row without one
 * interleave on one scale.
 */
const NEXT_STEP_ACTOR_RANK: Readonly<Record<NextStepActorKind, number>> = {
  author: 0,
  agent_session: 0,
  operator: 0,
  coord: 1,
  unknown: 1,
  coord_train: 2,
  ci: 3,
  nobody: 9,
};

/**
 * coord's server-side next step for a row (plan
 * `2026-12-21-coord-derives-each-prs-next-step-and-a-plan-of-attack`, D1), or
 * `null` — absent (an older coord), malformed, a multi-repo group (no single
 * PR to read it from), a LANDED row, whose "Merged" status coord's step
 * must not overwrite, or a PR in the queue, where the step is the train's. `null` means the page's own derivation stands.
 */
export function rowNextStep(row: PipelineRow): NextStep | null {
  if (row.members !== null || row.pr === null) return null;
  if (row.status.kind === "merged" || standsInQueue(row.pr)) return null;
  return parseNextStep(row.pr.next_step);
}

/**
 * The row's EFFECTIVE attention: coord's actor attention when it served a
 * next step, else the derived status's. Every consumer of "who must act" —
 * the accent, the Needs-attention tab, the health strip's count, the sort —
 * reads this one value, so the page cannot disagree with itself.
 */
export function rowAttention(row: PipelineRow): Attention {
  const step = rowNextStep(row);
  return step ? nextStepAttention(step) : row.status.attention;
}

function rowRank(row: PipelineRow): number {
  const step = rowNextStep(row);
  return step
    ? NEXT_STEP_ACTOR_RANK[actorKindOf(step.actor)]
    : KIND_RANK[row.status.kind];
}

function compareRows(a: PipelineRow, b: PipelineRow): number {
  const rank = rowRank(a) - rowRank(b);
  if (rank !== 0) return rank;
  // Merged rows order by LAND time, newest first — that is what the merged
  // tab is a record of. Rows whose coord deploy carries no `merged_at` fall
  // back to `updatedAt` so they still interleave sanely instead of sinking.
  if (a.status.kind === "merged" && b.status.kind === "merged") {
    return (
      new Date(b.mergedAt ?? b.updatedAt ?? 0).getTime() -
      new Date(a.mergedAt ?? a.updatedAt ?? 0).getTime()
    );
  }
  return (
    new Date(b.updatedAt ?? 0).getTime() - new Date(a.updatedAt ?? 0).getTime()
  );
}

/**
 * The row's ACTIVITY clock as epoch ms: LAND time for a merged row (falling
 * back to `updatedAt` when coord projects no `merged_at`, matching
 * `compareRows`), otherwise `updatedAt` — the active proposal's last state
 * change or, for a PR with no proposal, coord's `last_refreshed_at` mirror
 * stamp, which moves whenever coord re-hydrates the row. Rows with no timestamp
 * read as 0. This is what the working tabs show; it is NOT a submission time.
 */
export function rowActivityMs(row: PipelineRow): number {
  const at =
    row.status.kind === "merged"
      ? (row.mergedAt ?? row.updatedAt)
      : row.updatedAt;
  const ms = at ? new Date(at).getTime() : 0;
  return Number.isNaN(ms) ? 0 : ms;
}

/** The row's SUBMITTED time as epoch ms, or null when unknown/unparseable. */
export function rowSubmittedMs(row: PipelineRow): number | null {
  if (!row.submittedAt) return null;
  const ms = new Date(row.submittedAt).getTime();
  return Number.isNaN(ms) ? null : ms;
}

/**
 * Newest-SUBMITTED first across EVERY row, ignoring status. `buildPipelineRows`
 * returns triage order (`compareRows`: status band first, time only within a
 * band), which suits the working tabs but not "All PRs" — there a merged PR
 * must interleave with the open ones by when it was submitted.
 *
 * A row with no known submitted time sorts AFTER every row that has one:
 * absence is no evidence, and ranking it first would put a PR whose age we do
 * not know above ones we do. Those rows order among themselves by their
 * activity clock, then by `key`, so equal rows keep a stable order across polls
 * instead of swapping under the operator's cursor.
 */
export function compareBySubmitted(a: PipelineRow, b: PipelineRow): number {
  const sa = rowSubmittedMs(a);
  const sb = rowSubmittedMs(b);
  if (sa !== null && sb !== null) {
    if (sa !== sb) return sb - sa;
  } else if (sa !== null) {
    return -1;
  } else if (sb !== null) {
    return 1;
  } else {
    const byActivity = rowActivityMs(b) - rowActivityMs(a);
    if (byActivity !== 0) return byActivity;
  }
  return a.key < b.key ? -1 : a.key > b.key ? 1 : 0;
}

// ----------------------------------------------------------------------------
// Filtering
// ----------------------------------------------------------------------------

/**
 * The pipeline's tabs.
 *
 * `train` is the odd one out: it is NOT a filter over `PipelineRow`s. It
 * selects a row-per-REPO view of the merge train itself (see
 * `MergeTrainActivity`), because the questions it answers — what phase is the
 * train in, and why are the gaps between merges so long — are properties of
 * the train, not of any PR. `matchesFilter` therefore never sees it; the
 * caller branches on it before filtering.
 */
export type PipelineFilter =
  | "all"
  | "attention"
  | "in-flight"
  | "merged"
  | "train";

/** The tabs that ARE per-PR filters. `train` is excluded by construction. */
export type RowPipelineFilter = Exclude<PipelineFilter, "train">;

export function matchesFilter(row: PipelineRow, f: PipelineFilter): boolean {
  switch (f) {
    // "All PRs" is every row, landed ones included (they also stay listed on
    // their own Merged tab). The caller orders this tab by submitted time, not
    // by the triage bands — see `compareBySubmitted`.
    case "all":
      return true;
    case "attention":
      return rowAttention(row) !== "none";
    case "in-flight": {
      // A landed PR is never in flight, whatever its proposal still says. The
      // proposal can lag the land — a PR merged by the merge button leaves
      // coord's proposal sitting `queued` until the reconcile sweep — and
      // since a merged row now reports `merged` rather than the proposal's
      // state, keying this arm on the proposal alone would file the same row
      // under both "Merged" and "In flight".
      if (row.status.kind === "merged") return false;
      const s = trainAttemptOf(row)?.status;
      return s !== undefined && !TERMINAL.has(s);
    }
    case "merged":
      return row.status.kind === "merged";
    // Not a per-PR filter — the Train tab renders its own component. Returning
    // false keeps any accidental caller from silently rendering the full list.
    case "train":
      return false;
  }
}

/** Case-insensitive match on repo, branch, #number, and the status label. */
export function matchesQuery(row: PipelineRow, query: string): boolean {
  const q = query.trim().toLowerCase();
  if (!q) return true;
  return [
    row.repo,
    row.repoShort,
    row.branch,
    row.prNumber !== null ? `#${row.prNumber}` : "",
    row.prNumber !== null ? String(row.prNumber) : "",
    row.status.label,
  ]
    .join(" ")
    .toLowerCase()
    .includes(q);
}

// ----------------------------------------------------------------------------
// Pipeline health (the traffic light)
// ----------------------------------------------------------------------------

export type HealthLevel = "green" | "amber" | "red";

export interface PipelineHealth {
  level: HealthLevel;
  /** e.g. "Merging normally" / "Pipeline slow" / "Pipeline stuck". */
  headline: string;
  /** The signals behind the verdict, plain language, comma-joined. */
  detail: string;
  /** Active (non-terminal) merge attempts, without the ones the train skips. */
  queueDepth: number;
  /** Proposals past the queue: rebasing / awaiting CI / landing. */
  inFlight: number;
  /** Rows whose status needs the author. */
  needsAttention: number;
  /**
   * PRs blocked on a merge conflict — author-side backlog.
   *
   * Reported SEPARATELY from `level` on purpose. A conflicted PR never enters
   * the merge train (coord cannot rebase past a conflict, so no candidate is
   * ever cut), which means it cannot slow the pipeline down and its count says
   * nothing about pipeline throughput. Folding it into the level is what made
   * the page announce "Pipeline stuck · 7 conflicts accumulating" while all
   * three trains were landing normally (measured 2026-07-20: three lands inside
   * 1h40m, and every one of the conflicts was days old).
   */
  conflicted: number;
  /**
   * Waiting rows whose dwell clock does not exist (`dwellEvidence:
   * "unknown"`) — the count of rows the page CANNOT age, and therefore
   * cannot ever escalate.
   *
   * Reported separately from `level` for the same reason `conflicted` is: an
   * unknown age is not a pipeline-throughput fact, and — unlike a conflict —
   * it is not even proof that anything is wrong. It is a coverage number. It
   * exists so the top-of-page scan, which is where the nine month-old runner
   * PRs were repeatedly skipped, can say "N of these amber rows are amber by
   * default, not by measurement".
   */
  unknownDwell: number;
  /**
   * The BEHIND rows by what coord will do about them — plan
   * `2026-10-27-behind-main-no-action-needed-is-promised-without-reading-whether-coord-will-act`,
   * D4. A coverage number like `unknownDwell`, and never a `level` input: a
   * branch being behind says nothing about pipeline throughput.
   */
  behind: BehindCounts;
  lastMergedAt: string | null;
}

/** Every `freshen.state`, plus `held`: a named block stands in front of it. */
export type BehindBucket = FreshenState | "held";
export type BehindCounts = Record<BehindBucket, number>;

/** Display order: coord acting, coord refusing, held, then what nobody read. */
const BEHIND_BUCKET_LABEL: ReadonlyArray<
  readonly [BehindBucket, string, string]
> = [
  ["eligible", "eligible", "coord will update the branch"],
  ["in_progress", "in progress", "coord is updating the branch"],
  ["exhausted", "exhausted", "coord stopped after its attempt ceiling"],
  ["ineligible", "ineligible", "coord does not freshen this kind"],
  ["suppressed", "suppressed", "coord found nothing to update"],
  ["disabled", "disabled", "coord's branch updater is switched off"],
  ["held", "held", "another block holds it; coord will not update it yet"],
  ["unknown", "unknown", "coord served no reading"],
];

/** The states where coord said it will not act: rows that are already red. */
const BEHIND_REFUSED_BUCKETS: readonly BehindBucket[] = [
  "exhausted",
  "ineligible",
  "suppressed",
  "disabled",
];

/**
 * Which bucket a PR counts in, or `null` when it is not a BEHIND row.
 *
 * The population is GitHub's BEHIND plus coord's `ci-failed-stale-base`, which
 * GitHub may report as anything: this tenant's rulesets rarely make GitHub say
 * BEHIND, and `ineligible` only ever lands on a stale-base row, so a BEHIND-only
 * filter would make that bucket unreachable. Settled rows are not behind in any
 * sense worth counting.
 *
 * `held` agrees with the row: `behindHeldStatus` (a real block), and a conflict
 * (coord's freshen will not take it). A BEHIND row whose token names no block
 * (`ready`, `queued`, `unknown`, or none at all) renders UNKNOWN, so it counts
 * `unknown` here. A count that disagreed with its row would be this plan's
 * defect in a second place.
 */
export function behindBucketOf(pr: PrRow): BehindBucket | null {
  if (isMergedPr(pr) || pr.pr_state === "draft") return null;
  if (pr.merge_state_status === "DRAFT") return null;
  if (pr.merge_status === "ci-failed-stale-base") {
    return freshenStateOf(pr.freshen);
  }
  if (pr.merge_state_status !== "BEHIND") return null;
  if (pr.mergeable === false || pr.merge_status === "conflicts") return "held";
  if (isBehindHoldToken(pr.merge_status)) return "held";
  return isFreshenPromiseToken(pr.merge_status)
    ? freshenStateOf(pr.freshen)
    : "unknown";
}

/**
 * D4's count, one per PR. Only PR rows carry a `pr`; a multi-repo group's own
 * row has none, and each of its members has a row of its own.
 *
 * A row whose merge attempt counts is rendered from that attempt
 * (`trainAttemptOf`, the same predicate `buildPipelineRows` uses), not
 * from GitHub's BEHIND, so it is not counted: the train holds it, and a
 * bucket here would contradict what its row says.
 */
export function deriveBehindCounts(rows: PipelineRow[]): BehindCounts {
  const counts = Object.fromEntries(
    BEHIND_BUCKET_LABEL.map(([bucket]) => [bucket, 0])
  ) as BehindCounts;
  for (const row of rows) {
    if (!row.pr) continue;
    if (trainAttemptOf(row) && !isMergedPr(row.pr)) continue;
    if (standsInQueue(row.pr)) continue;
    const bucket = behindBucketOf(row.pr);
    if (bucket) counts[bucket] += 1;
  }
  return counts;
}

export function behindCountsTotal(counts: BehindCounts): number {
  return BEHIND_BUCKET_LABEL.reduce((sum, [b]) => sum + counts[b], 0);
}

/** How many BEHIND rows coord has refused — the part that is already red. */
export function behindRefusedCount(counts: BehindCounts): number {
  return BEHIND_REFUSED_BUCKETS.reduce((sum, b) => sum + counts[b], 0);
}

/** `behind 5 · in progress 1 · held 3 · unknown 1`; zero buckets stay out. */
export function behindCountsBadgeLabel(counts: BehindCounts): string {
  const parts = BEHIND_BUCKET_LABEL.filter(([b]) => counts[b] > 0).map(
    ([b, label]) => `${label} ${counts[b]}`
  );
  return [`behind ${behindCountsTotal(counts)}`, ...parts].join(" · ");
}

/** Every bucket with its meaning, so a zero is readable as a measured zero. */
export function behindCountsBadgeTitle(counts: BehindCounts): string {
  return BEHIND_BUCKET_LABEL.map(
    ([b, label, meaning]) => `${label} ${counts[b]}: ${meaning}`
  ).join("\n");
}

// Thresholds. The fleet's slowest CI (runner windows job) runs ~60–120m, so
// "amber" fires at half that and "red" only past a full worst-case runtime.
export const CI_WAIT_AMBER_MS = 30 * 60 * 1000;
export const CI_WAIT_RED_MS = 2 * 60 * 60 * 1000;
// "Nothing is moving": newest state change across ACTIVE proposals is older
// than this while the queue is non-empty.
export const STALL_AMBER_MS = 30 * 60 * 1000;
export const STALL_RED_MS = 90 * 60 * 1000;
/**
 * A land inside this window proves the pipeline is passing work through, so a
 * red signal is reported as "degraded" rather than "stuck". Sized to the
 * fleet's slowest candidate CI (~2h) so a long-CI repo mid-cycle is not called
 * stopped merely for being slow.
 */
export const LAND_RECENCY_MS = 2 * 60 * 60 * 1000;

/** Requeue count at which leader-takeover churn reads as an infra problem. */
export const REQUEUE_CHURN_THRESHOLD = 3;

/**
 * Per-repo CI-wait thresholds. When economics carries a
 * `suggested_stuck_threshold_secs` (coord's own timing-derived cutoff) that is
 * the red line, amber at half; else derive from `candidate_ci_p90_secs` (red at
 * a full worst-case p90 runtime, amber at half); else the fleet-wide fallback
 * constants. A long-CI repo therefore no longer trips "stuck" at the global 2h
 * when its candidate runs are legitimately that long.
 *
 * A suggestion whose arm is `unknown` is no measurement, only a number coord
 * had to fill in, so the page keeps its own constants.
 */
function ciWaitThresholds(
  repo: string,
  economics: Record<string, MergeEconomics> | undefined
): { amberMs: number; redMs: number } {
  const econ = economicsFor(repo, economics);
  if (econ?.suggested_stuck_threshold_arm === "unknown") {
    return { amberMs: CI_WAIT_AMBER_MS, redMs: CI_WAIT_RED_MS };
  }
  if (econ?.suggested_stuck_threshold_secs != null) {
    const redMs = econ.suggested_stuck_threshold_secs * 1000;
    return { amberMs: redMs / 2, redMs };
  }
  if (econ?.candidate_ci_p90_secs != null) {
    const redMs = econ.candidate_ci_p90_secs * 1000;
    return { amberMs: redMs / 2, redMs };
  }
  return { amberMs: CI_WAIT_AMBER_MS, redMs: CI_WAIT_RED_MS };
}

export function derivePipelineHealth(
  rows: PipelineRow[],
  nowMs: number,
  economicsByRepo: Record<string, MergeEconomics> = {}
): PipelineHealth {
  const active = rows
    .map(trainAttemptOf)
    .filter((p): p is ProposalDetail => p !== null && !TERMINAL.has(p.status));

  // Conflicts come from BOTH sides, for the same reason `lastMergedAt` does.
  // `active` only sees the in-flight queue feed, which EXCLUDES terminal
  // `conflict` proposals — so a PR whose conflict is reported by GitHub rather
  // than by a live proposal has no active proposal at all and would count zero
  // here. That is how a fleet with 17 stranded PRs rendered as "Merging
  // normally": the escalation reached the row badge and the needs-attention
  // chip, but not the headline the operator actually scans.
  //
  // The two sides are disjoint by construction: GITHUB_CONFLICT_KINDS arise
  // only on rows with no active proposal (`statusFromGitHub`, plus the dwell
  // escalation over its `conflict-deferred` — `statusFromProposal` never emits
  // that kind), so nothing is double-counted.
  // Counted as DISTINCT PRs, not rows. A multi-repo group proposal produces
  // its OWN row (keyed `repoA::b1|repoB::b2`) *and* a row per member PR, so a
  // row-wise sum reports one conflict two or three times — and this number is
  // printed to the operator as a literal PR count.
  const conflictedPrs = new Set<string>();
  const noteConflict = (repo: string, prNumber: number | null | undefined) => {
    if (prNumber != null) conflictedPrs.add(`${repo}#${prNumber}`);
  };
  for (const r of rows) {
    const conflicted =
      (r.activeProposal !== null && r.activeProposal.status === "conflict") ||
      // An attempt the train skips for its conflict: status `queued`. Not for a
      // bundle: only the member in conflict counts, and that one has its own row.
      (r.members === null && r.status.kind === "conflict") ||
      GITHUB_CONFLICT_KINDS.has(r.status.kind);
    if (!conflicted) continue;
    if (r.members) {
      for (const m of r.members) noteConflict(m.repo.repo, m.pr?.pr_number);
    } else {
      noteConflict(r.repo, r.prNumber);
    }
  }
  const conflicts = conflictedPrs.size;
  const blocked = active.filter(
    (p) => p.status === "blocked-by-overlap"
  ).length;
  const inFlight = active.filter(
    (p) =>
      p.status === "dry-rebasing" ||
      p.status === "awaiting-ci" ||
      p.status === "landing"
  ).length;
  const needsAttention = rows.filter(
    (r) => rowAttention(r) === "author"
  ).length;
  // Rows the page cannot age. Only PR rows ever carry the stamp
  // (`escalateIfStale`), so — unlike the row-wise sum `conflicted` had to
  // abandon — this IS a distinct-PR count and can be printed as one.
  const unknownDwell = rows.filter(
    (r) => r.pr !== null && r.status.dwellEvidence === "unknown"
  ).length;
  const behind = deriveBehindCounts(rows);

  // Land times come from BOTH sources. `GET /merge/queue` is the in-flight
  // view — it excludes terminal proposals — so reading only `attempts` left
  // this permanently "never" on a healthy fleet; the merged PR rows are the
  // reliable source.
  let lastMergedAt: string | null = null;
  const noteMerge = (t: string | null | undefined) => {
    if (t && (lastMergedAt === null || t > lastMergedAt)) lastMergedAt = t;
  };
  for (const r of rows) {
    noteMerge(r.mergedAt);
    for (const p of r.attempts) noteMerge(p.merged_at);
  }

  // Per-repo CI-wait severity: each awaiting-ci proposal is judged against its
  // OWN repo's threshold (long-CI repos get a longer leash), then reduced to
  // the worst breach for the headline. Falls back to the global constants when
  // economics is absent — identical to the prior global behaviour.
  let redCiWaitMs = 0;
  let amberCiWaitMs = 0;
  for (const p of active) {
    if (p.status !== "awaiting-ci") continue;
    const waited = nowMs - new Date(p.updated_at).getTime();
    const { amberMs, redMs } = ciWaitThresholds(
      p.repos[0]?.repo ?? "",
      economicsByRepo
    );
    if (waited > redMs) redCiWaitMs = Math.max(redCiWaitMs, waited);
    else if (waited > amberMs) amberCiWaitMs = Math.max(amberCiWaitMs, waited);
  }
  const newestActivityAgoMs =
    active.length > 0
      ? Math.min(...active.map((p) => nowMs - new Date(p.updated_at).getTime()))
      : 0;
  const churning = active.some(
    (p) => (p.requeue_count ?? 0) >= REQUEUE_CHURN_THRESHOLD
  );

  // Pipeline reasons drive `level`. Author reasons NEVER do — see below, and
  // coverage reasons (what the page could not measure) never do either.
  const redReasons: string[] = [];
  const amberReasons: string[] = [];
  const authorReasons: string[] = [];
  const coverageReasons: string[] = [];

  // Conflicts are author-side backlog, not pipeline throughput. They stay
  // VISIBLE (that was the point of surfacing them at all) but they no longer
  // set the level: a conflicted PR has no candidate in the train and cannot
  // make the train slow or stuck. Phrase it as the action it needs, so the
  // reader is not left inferring severity from a bare noun.
  if (conflicts > 0)
    authorReasons.push(
      `${conflicts} PR${conflicts === 1 ? " needs" : "s need"} an author rebase`
    );
  // Stale waits are the same class of author-side backlog — a `waiting`
  // promise that outlived its dwell cap. Same headline treatment as
  // conflicts, same non-effect on `level`: visible to the operator's scan,
  // never a pipeline-throughput signal.
  const staleWaits = rows.filter(
    (r) =>
      r.status.kind === "needs-rebase-stale" ||
      r.status.kind === "blocked-stale" ||
      r.status.kind === "behind-held-stale" ||
      r.status.kind === "held-stale"
  ).length;
  if (staleWaits > 0)
    authorReasons.push(
      `${staleWaits} stalled waiting PR${staleWaits === 1 ? "" : "s"} ` +
        `need${staleWaits === 1 ? "s" : ""} an author look`
    );
  // NOT an author reason — nobody is being told to act — and NOT a level
  // input, because an unknown age is evidence of nothing. It is stated plainly
  // so the operator knows how much of the amber below is measured and how much
  // is merely undisputed. Absent this line the scan reads a fully-amber,
  // fully-explained pipeline and moves on, which is exactly what it did for a
  // month.
  if (unknownDwell > 0)
    coverageReasons.push(
      `${unknownDwell} waiting PR${unknownDwell === 1 ? "" : "s"} of ` +
        `unknown age — coord reports no clock, so ` +
        `${unknownDwell === 1 ? "it" : "they"} cannot escalate`
    );
  // Orthogonal means the conflict count is no evidence EITHER WAY — it does not
  // license asserting the positive. With backlog present and nothing at all in
  // the train, green would be reached by absence of evidence and would render
  // "Merging normally" beside a "last merged never" badge. Nothing can be cut
  // into the train, which is a pipeline fact, so it earns amber (never red).
  // NB: a `conflict` proposal is "active" here (this module's TERMINAL set is
  // only {merged, cancelled}), so `active.length` is NOT the test — it stays
  // non-zero on a fleet where every proposal has conflicted. The question is
  // whether anything can still MOVE.
  const movable = active.filter((p) => p.status !== "conflict").length;
  if (conflicts > 0 && movable === 0)
    amberReasons.push("nothing in the train — all open work is conflicted");
  if (blocked > 0)
    amberReasons.push(
      `${blocked} waiting on overlapping PR${blocked === 1 ? "" : "s"}`
    );
  if (redCiWaitMs > 0)
    redReasons.push(`oldest CI wait ${formatDurationShort(redCiWaitMs)}`);
  else if (amberCiWaitMs > 0)
    amberReasons.push(`oldest CI wait ${formatDurationShort(amberCiWaitMs)}`);
  if (active.length > 0 && newestActivityAgoMs > STALL_RED_MS)
    redReasons.push(
      `no movement in ${formatDurationShort(newestActivityAgoMs)}`
    );
  else if (active.length > 0 && newestActivityAgoMs > STALL_AMBER_MS)
    amberReasons.push(
      `merge train quiet for ${formatDurationShort(newestActivityAgoMs)}`
    );
  if (churning) amberReasons.push("repeated requeues (leader churn)");

  const level: HealthLevel =
    redReasons.length > 0 ? "red" : amberReasons.length > 0 ? "amber" : "green";

  // "Stuck" is a claim that nothing is getting through, and a train that landed
  // minutes ago falsifies it. A red signal with a recent land is DEGRADED, not
  // stopped — same severity, honest wording. Without this guard the strongest
  // available evidence (a land) loses to a threshold breach.
  // `nowMs` is the BROWSER clock; `lastMergedAt` is a coord SERVER stamp. Any
  // skew putting the newest land ahead of the client makes the difference
  // negative — trivially < the window — which would suppress "stuck" forever.
  // Same lower bound `relativeTime` (utils.ts) already applies to this value.
  // NaN falls through to "stuck", which is the safe direction.
  const sinceLandMs = lastMergedAt
    ? nowMs - new Date(lastMergedAt).getTime()
    : Number.NaN;
  const landedRecently = sinceLandMs >= 0 && sinceLandMs < LAND_RECENCY_MS;

  return {
    level,
    headline:
      level === "red"
        ? landedRecently
          ? "Pipeline degraded"
          : "Pipeline stuck"
        : level === "amber"
          ? "Pipeline slow"
          : "Merging normally",
    detail: [
      ...redReasons,
      ...amberReasons,
      ...authorReasons,
      ...coverageReasons,
    ].join(" · "),
    queueDepth: active.length,
    inFlight,
    needsAttention,
    conflicted: conflicts,
    unknownDwell,
    behind,
    lastMergedAt,
  };
}

/** "47m", "2h", "3d" — compact, for health-strip details. */
export function formatDurationShort(ms: number): string {
  const minutes = Math.floor(ms / 60_000);
  if (minutes < 60) return `${minutes}m`;
  const hours = Math.floor(minutes / 60);
  if (hours < 24) return `${hours}h`;
  return `${Math.floor(hours / 24)}d`;
}

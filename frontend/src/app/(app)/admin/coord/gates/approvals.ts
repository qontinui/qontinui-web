/**
 * What an approval gate asks the operator, read from the fields coord serves.
 *
 * Measured 2027-01-01: of 429 approvals waiting for the operator, 363 were
 * coord's own "Reap branch <repo>:<branch>?" question about a finished branch.
 * Mixed in by age they buried the other 66, so the page splits them off. More
 * than half of those are jobs only a person can do (`byHand.ts`), which are
 * split from the yes/no decisions the same way.
 */

import type { GateOverviewRow } from "@/services/admin-dev-service";
import { isByHandJob } from "./byHand";

/** The fields that decide what an approval is. */
type ApprovalRow = Pick<
  GateOverviewRow,
  | "predicate"
  | "continuation_spawn"
  | "continuation_will_dispatch"
  | "continuation_action"
>;

/** The populations of the operator's approvals. Each approval is in one. */
export type ApprovalKind = "decision" | "by-hand" | "branch-cleanup";

/** `?kind=` on the Gates page; anything unrecognised opens the decisions. */
export function parseApprovalKind(raw: string | null): ApprovalKind {
  return raw === "by-hand" || raw === "branch-cleanup" ? raw : "decision";
}

/** A parsed branch clean-up question. */
export interface BranchCleanup {
  /** `owner/name`. */
  repo: string;
  branch: string;
  /** The pull request the branch belonged to, when coord recorded it. */
  prNumber: number | null;
  /** Why coord asks a person instead of deciding itself; `null` = not said. */
  why: string | null;
}

const CLEANUP_PREFIX = "Reap branch ";

/**
 * Coord's coverage reasons (`CoverageUnknownReason`, `repo_branches.rs`, and
 * `no_evidence`) that tell the operator something about the branch. The rest
 * say that a read failed, which the generic sentence covers.
 */
const WHY_BY_REASON: Readonly<Record<string, string>> = {
  no_evidence: "No agent session is known for this branch",
  head_moved: "The branch has changed since its pull request closed",
  pr_unmerged: "Its pull request is not recorded as merged",
  pr_merged_after_gate: "A later pull request used the same branch name",
  no_twin: "No pull request is recorded for it",
};
const WHY_UNCHECKED = "Coord could not check this branch";

/** The approval's question exactly as registered, or `null` when none is. */
export function approvalQuestion(
  gate: Pick<GateOverviewRow, "predicate">
): string | null {
  const prompt = gate.predicate?.prompt;
  return typeof prompt === "string" && prompt.trim() ? prompt.trim() : null;
}

export function isOperatorApproval(
  gate: Pick<GateOverviewRow, "predicate">
): boolean {
  return gate.predicate?.kind === "operator_approval";
}

/**
 * The same parse coord uses on its own question (`parse_reap_prompt`,
 * `branch_reap_worker.rs`): up to the first `?`, split at the first `:`.
 * Anything else is a decision, so a reworded question can only move OUT of
 * the clean-up group, never hide a decision in it. So is a question whose
 * approval sets something off: the clean-up group promises that an answer
 * only closes the question.
 */
export function branchCleanupOf(gate: ApprovalRow): BranchCleanup | null {
  const named = parseCleanupQuestion(approvalQuestion(gate));
  if (!named || followUpOnApproval(gate) !== "none") return null;
  const probe = gate.predicate.coverage_probe as
    | { reason?: unknown; pr_number?: unknown }
    | null
    | undefined;
  const reason = typeof probe?.reason === "string" ? probe.reason : null;
  return {
    ...named,
    prNumber: typeof probe?.pr_number === "number" ? probe.pr_number : null,
    why: reason === null ? null : (WHY_BY_REASON[reason] ?? WHY_UNCHECKED),
  };
}

function parseCleanupQuestion(
  question: string | null
): Pick<BranchCleanup, "repo" | "branch"> | null {
  if (!question?.startsWith(CLEANUP_PREFIX)) return null;
  const end = question.indexOf("?");
  const head = question.slice(
    CLEANUP_PREFIX.length,
    end === -1 ? undefined : end
  );
  const colon = head.indexOf(":");
  if (colon === -1) return null;
  const repo = head.slice(0, colon).trim();
  const branch = head.slice(colon + 1).trim();
  return repo && branch ? { repo, branch } : null;
}

const cleanupWords = ({
  repo,
  branch,
}: Pick<BranchCleanup, "repo" | "branch">): string =>
  `Is branch ${branch} in ${repo} finished with?`;

/**
 * A clean-up question in the page's words, for a list that has only its text
 * (Home). Null for any other question, and for one cut before its `?`: the
 * branch name could be cut too.
 */
export function plainCleanupQuestion(question: string): string | null {
  const named = question.includes("?") ? parseCleanupQuestion(question) : null;
  return named && cleanupWords(named);
}

export function approvalKindOf(gate: ApprovalRow): ApprovalKind {
  if (branchCleanupOf(gate)) return "branch-cleanup";
  const question = approvalQuestion(gate);
  return question && isByHandJob(question) ? "by-hand" : "decision";
}

/** The question as the page words it: a clean-up in plain words, every other
 *  one as registered, and the gate's title when none was. */
export function shownQuestion(
  gate: ApprovalRow & Pick<GateOverviewRow, "title">
): string {
  const cleanup = branchCleanupOf(gate);
  return cleanup
    ? cleanupWords(cleanup)
    : (approvalQuestion(gate) ?? gate.title);
}

/** What approving sets off. `unknown`: something is attached, and coord did
 *  not say whether it would run or named an action this page does not know. */
export type FollowUp =
  | "none"
  | "agent"
  | "merge"
  | "deploy"
  | "migrate"
  | "unknown";

/**
 * What approving sets off, from coord's own honesty predicate
 * (`continuation_will_dispatch`) and the action it names. A legacy row has no
 * action and starts an agent, as `run_skill` does.
 */
export function followUpOnApproval(
  gate: Pick<
    GateOverviewRow,
    "continuation_spawn" | "continuation_will_dispatch" | "continuation_action"
  >
): FollowUp {
  if (gate.continuation_spawn == null) return "none";
  if (gate.continuation_will_dispatch === false) return "none";
  if (gate.continuation_will_dispatch !== true) return "unknown";
  switch (gate.continuation_action ?? "run_skill") {
    case "run_skill":
      return "agent";
    case "merge_pr":
      return "merge";
    case "deploy":
      return "deploy";
    case "migrate":
      return "migrate";
    default:
      return "unknown";
  }
}

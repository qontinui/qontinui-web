/**
 * The pull requests of a plan: coord's read for one plan where it is served,
 * else the plan's citations.
 */

import type { CitationRow } from "@/lib/api/operations/coordPlans";
import {
  servedPart,
  valueOf,
  type PlanProgressInput,
  type PullRequestRef,
  type PullRequestState,
  type ServedPullRequest,
} from "./types";
import { repoName } from "./words";

export interface PlanPullRequest {
  repo: string;
  /** Null for a commit that landed without a pull request. */
  number: number | null;
  title: string | null;
  /** Null: coord does not know whether it landed. */
  state: PullRequestState | null;
  landedAt: string | null;
  replacedBy: PullRequestRef | null;
  /** The phases it says it delivers; null when that is not known. */
  phases: string[] | null;
  /** It says that it delivers the whole plan. */
  wholePlan: boolean;
  /** It changed only the plan's text, so it says nothing about the work. */
  planTextOnly: boolean;
}

function stateOfCitation(c: CitationRow): PullRequestState | null {
  if (c.merged === true) return "landed";
  if (c.delivery_state_unknown_reason) return null;
  if (c.closed_unmerged === true) return "closed";
  return c.merged === false && c.observed === true ? "open" : null;
}

function ofCitation(c: CitationRow): PlanPullRequest {
  return {
    repo: c.repo,
    number: c.pr_number ?? null,
    title: null,
    state: stateOfCitation(c),
    landedAt: null,
    replacedBy: null,
    phases: null,
    wholePlan: false,
    planTextOnly: c.document_citation === true,
  };
}

function ofServed(p: ServedPullRequest): PlanPullRequest {
  return {
    repo: p.repo,
    number: p.number,
    title: p.title,
    state: p.state,
    landedAt: p.landed_at,
    replacedBy: p.replaced_by,
    phases: p.whole_plan === true ? null : p.phases,
    wholePlan: p.whole_plan === true,
    planTextOnly: false,
  };
}

/** The plan's pull requests, or null when neither read answered. */
export function readPullRequests(
  input: PlanProgressInput
): PlanPullRequest[] | null {
  const served = servedPart(input.answer, "pull_requests");
  if (served) return served.items.filter((p) => p.cited).map(ofServed);
  return valueOf(input.citations)?.map(ofCitation) ?? null;
}

/** "#4760 in qontinui-coord", or "a commit in qontinui-coord". */
export function pullRequestWords(
  p: Pick<PlanPullRequest, "repo" | "number">
): string {
  const where = repoName(p.repo);
  return p.number === null
    ? `a commit in ${where}`
    : `#${p.number} in ${where}`;
}

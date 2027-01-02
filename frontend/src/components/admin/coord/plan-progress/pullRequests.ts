/**
 * The pull requests of a plan: coord's read for one plan where it is served,
 * else the plan's citations.
 */

import type { CitationRow } from "@/lib/api/operations/coordPlans";
import {
  eitherPart,
  mapPart,
  partOfAnswer,
  valueOf,
  type Part,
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
  /** The name of that commit. */
  commit: string | null;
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
    commit: c.commit_sha ?? null,
    title: null,
    state: stateOfCitation(c),
    landedAt: null,
    replacedBy: null,
    phases: null,
    wholePlan: false,
    planTextOnly: c.document_citation === true,
  };
}

/** Only the citation says that one changed nothing but the plan's text. */
function isTextOnly(
  p: ServedPullRequest,
  citations: readonly CitationRow[] | null
): boolean {
  return !!citations?.some(
    (c) =>
      c.document_citation === true &&
      c.pr_number === p.number &&
      c.repo.toLowerCase() === p.repo.toLowerCase()
  );
}

function ofServed(
  p: ServedPullRequest,
  citations: readonly CitationRow[] | null
): PlanPullRequest {
  return {
    repo: p.repo,
    number: p.number,
    commit: null,
    title: p.title,
    state: p.state,
    landedAt: p.landed_at,
    replacedBy: p.replaced_by,
    phases: p.whole_plan === true ? null : p.phases,
    wholePlan: p.whole_plan === true,
    planTextOnly: isTextOnly(p, citations),
  };
}

/** Open ones first, and among them and the others the newest. */
const openFirst = (a: PlanPullRequest, b: PlanPullRequest) =>
  Number(b.state === "open") - Number(a.state === "open") ||
  (Date.parse(b.landedAt ?? "") || 0) - (Date.parse(a.landedAt ?? "") || 0) ||
  (b.number ?? 0) - (a.number ?? 0);

/** The plan's pull requests, from either of two reads. */
export function readPullRequests(
  input: PlanProgressInput
): Part<PlanPullRequest[]> {
  return eitherPart(
    mapPart(partOfAnswer(input.answer, "pull_requests"), ({ items }) => {
      const citations = valueOf(input.citations);
      return [
        ...items.filter((p) => p.cited).map((p) => ofServed(p, citations)),
        // Work that landed without a pull request is only cited.
        ...(citations ?? [])
          .filter((c) => (c.pr_number ?? null) === null)
          .map(ofCitation),
      ].sort(openFirst);
    }),
    mapPart(input.citations, (rows) => rows.map(ofCitation).sort(openFirst))
  );
}

/** What became of one. */
export const PULL_REQUEST_STATE: Readonly<Record<PullRequestState, string>> = {
  landed: "landed",
  open: "open",
  closed: "closed without landing",
};

/** "#4760 in qontinui-coord", or "a commit in qontinui-coord". */
export function pullRequestWords(
  p: Pick<PlanPullRequest, "repo" | "number">
): string {
  const where = repoName(p.repo);
  return p.number === null
    ? `a commit in ${where}`
    : `#${p.number} in ${where}`;
}

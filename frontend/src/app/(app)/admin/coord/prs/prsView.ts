/**
 * prsView — which pull requests `/admin/coord/prs` shows, in what order, and
 * the sentence above them. Pure, so the page and its tests read one answer.
 *
 * A row's group and the badge of a stuck one come from `landingOf`, the rule
 * `/admin/coord/pipeline` shares: the two pages count the same changes.
 */

import type { HealthStripLevel } from "@/components/console";
import type { Attention } from "@/components/console/attention";
import type { RowStatus } from "@/components/console/statusRow";
import {
  formatContextNames,
  proposalIsActive,
} from "@/components/operations/prPipeline";
import {
  countLandings,
  landingAttention,
  landingOf,
  landingProblemLabel,
  landingReason,
  notStuckWords,
  stepReason,
  type LandingCounts,
  type LandingProblem,
} from "@/components/operations/prLanding";
import { type NextStep } from "@/components/operations/mergeTypes";
import {
  actionLabel,
  nextStepAttention,
  parseNextStep,
} from "@/components/operations/nextStepStatus";
import type { PrRow } from "@/services/admin-dev-service";
import { derivePrStatus, mergeStatusLabel, type PrRowKind } from "./prStatus";

/**
 * Times coord serves on this route and `PrRow` does not declare. Absent means
 * coord has no evidence, never "just now".
 */
export type PrListRow = PrRow & {
  /** When the PR was opened on GitHub. */
  opened_at?: string | null;
  /** Seconds since coord last saw somebody act on the PR on GitHub. */
  last_activity_secs?: number | null;
  /** coord's own next step; absent means not served. */
  next_step?: unknown;
};

// ---- groups ---------------------------------------------------------------

export type PrGroup =
  | "stuck"
  | "held"
  | "unknown"
  | "moving"
  | "draft"
  | "landed";
export type PrGroupFilter = PrGroup | "all";

/**
 * What a row means for somebody asking "will this land by itself?" — the rule
 * `/admin/coord/pipeline` counts by too. `landed` is a change that is in its
 * base branch while GitHub still shows it open; Pipeline calls it merged.
 */
export function prGroupOf(pr: PrListRow): PrGroup {
  return landingOf(pr).standing;
}

/**
 * The badge of a row. What is stuck is named by the problem to solve first, in
 * the words of `/admin/coord/pipeline`; everything else keeps coord's own word.
 */
export function prRowStatus(pr: PrListRow): RowStatus<PrRowKind> {
  const own = derivePrStatus(pr);
  const { problem, standing } = landingOf(pr);
  if (standing === "landed")
    return {
      kind: "landed-open",
      label: "Merged",
      reason: "It is in its base branch; GitHub has not closed it yet",
      attention: "none",
    };
  if (problem === null) {
    // coord blames the author and the shared rule does not.
    if (own.attention !== "author" || prGroupOf(pr) === "draft") return own;
    // A failed attempt is over; coord is deciding again.
    return proposalIsActive(pr.proposal_status) &&
      pr.proposal_status !== "conflict"
      ? {
          kind: "queued",
          label: "in the merge train",
          reason: "The merge train brings its own copy up to date and tests it",
          attention: "none",
        }
      : { ...own, kind: "behind-freshening", attention: "waiting" };
  }
  return {
    kind: KIND_BY_PROBLEM[problem],
    label: landingProblemLabel(problem, pr),
    reason: landingReason(problem, pr) || undefined,
    attention: "author",
  };
}

const KIND_BY_PROBLEM: Record<LandingProblem, PrRowKind> = {
  conflict: "conflicts",
  checks: "ci-failed",
  behind: "behind-freshen-refused",
  requirements: "review-required",
  overlap: "ready-but-unlanded",
  other: "ready-but-unlanded",
};

export type PrGroupCounts = Record<PrGroup, number>;

export function countPrGroups(prs: readonly PrListRow[]): PrGroupCounts {
  const counts: PrGroupCounts = {
    stuck: 0,
    held: 0,
    unknown: 0,
    moving: 0,
    draft: 0,
    landed: 0,
  };
  for (const pr of prs) counts[prGroupOf(pr)] += 1;
  return counts;
}

/** The list opens on what will not land by itself, when there is any. */
export function defaultPrGroup(counts: PrGroupCounts): PrGroupFilter {
  return counts.stuck > 0 ? "stuck" : "all";
}

// ---- the sentence on top --------------------------------------------------

export function prsLevel(counts: PrGroupCounts): HealthStripLevel {
  if (counts.stuck > 0) return "red";
  return counts.held + counts.unknown > 0 ? "amber" : "green";
}

const CAUSE_WORDS: Record<LandingProblem, (n: number) => string> = {
  conflict: (n) => `${n} conflict${n === 1 ? "" : "s"}`,
  checks: (n) => `${n} with failed checks`,
  overlap: (n) => `${n} wait${n === 1 ? "s" : ""} too long`,
  behind: (n) => `${n} behind main`,
  requirements: (n) => `${n} blocked by a review or rule`,
  other: (n) => `${n} other`,
};

/** "176 conflicts (121 also failed checks), 54 with failed checks, 6 other" */
function stuckCauses(counts: LandingCounts): string {
  const both = counts.conflictAndChecks;
  return counts.problems
    .map(
      ({ problem, count }) =>
        CAUSE_WORDS[problem](count) +
        (problem === "conflict" && both > 0
          ? ` (${both} also failed checks)`
          : "")
    )
    .join(", ");
}

function landedWords(n: number): string {
  return `${n} merged, not closed on GitHub yet`;
}

/**
 * Drafts are left out of the total: nobody asked for them to land. While
 * something is stuck the sentence is about that; the tabs under it count what
 * is held and unknown. Otherwise it names them, so it is never calmer than what
 * was read.
 */
export function prsHeadline(prs: readonly PrListRow[]): string {
  const counts = countLandings(prs.map(landingOf));
  const { open, stuck, draft, landed } = counts;
  if (open === 0) {
    if (landed > 0) return `Nothing left to land · ${landedWords(landed)}`;
    return draft > 0 ? "No open PRs except drafts" : "No open PRs";
  }
  const all = (sentence: string) =>
    landed > 0 ? `${sentence} · ${landedWords(landed)}` : sentence;
  if (stuck > 0) {
    return all(
      `${stuck} of ${open} open PR${open === 1 ? "" : "s"} ${stuck === 1 ? "needs" : "need"} someone: ${stuckCauses(counts)}`
    );
  }
  const parts = notStuckWords(counts);
  // Alone on the line, "3 unknown" would not say what is unknown.
  if (counts.unknown > 0) {
    parts[parts.length - 1] = `${counts.unknown} with unknown status`;
  }
  if (parts.length === 0) return all("Every open PR is moving on its own");
  return all(parts.join(" · "));
}

// ---- search, filters, order -----------------------------------------------

/** Every word must match; a number matches the start of a PR number. */
export function matchesPrQuery(pr: PrListRow, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const step = rowStep(pr);
  const text =
    `${step ? actionLabel(step.action) : ""} ${pr.repo}#${pr.pr_number} ${pr.branch} ${prRowStatus(pr).label} ${mergeStatusLabel(pr.merge_status)}`.toLowerCase();
  const number = String(pr.pr_number);
  return words.every((word) =>
    /^#?\d+$/.test(word)
      ? number.startsWith(word.replace("#", ""))
      : text.includes(word)
  );
}

export type PrSort = "oldest" | "newest" | "quiet";

function openedMs(pr: PrListRow): number | null {
  const ms = pr.opened_at ? Date.parse(pr.opened_at) : NaN;
  return Number.isNaN(ms) ? null : ms;
}

/** A row without the time it is sorted by goes last, whatever the order. */
export function sortPrs<T extends PrListRow>(
  prs: readonly T[],
  sort: PrSort
): T[] {
  const key = (pr: PrListRow): number | null => {
    if (sort === "quiet") {
      return pr.last_activity_secs == null ? null : -pr.last_activity_secs;
    }
    const ms = openedMs(pr);
    return ms === null ? null : sort === "oldest" ? ms : -ms;
  };
  return [...prs].sort((a, b) => {
    const ka = key(a);
    const kb = key(b);
    if (ka === null || kb === null) {
      return ka === kb ? 0 : ka === null ? 1 : -1;
    }
    return ka - kb;
  });
}

/** The values of one filter with how many rows each has, most first. */
export function countBy<T>(
  rows: readonly T[],
  key: (row: T) => string
): Array<[string, number]> {
  const counts = new Map<string, number>();
  for (const row of rows) {
    const k = key(row);
    counts.set(k, (counts.get(k) ?? 0) + 1);
  }
  return [...counts].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
}

// ---- GitHub's merge state ---------------------------------------------------

/** Uppercase enum key; UNKNOWN when GitHub's answer is missing. */
export function normalizeMergeState(raw: string | null): string {
  return raw ? raw.toUpperCase() : "UNKNOWN";
}

/**
 * True while GitHub has not finished recomputing mergeability. The page forces
 * a fast re-read until it settles, because coord's cache would keep it.
 */
export function isMergeStateRecalibrating(
  pr: Pick<PrListRow, "merge_state_status">
): boolean {
  return normalizeMergeState(pr.merge_state_status) === "UNKNOWN";
}

// ---- one row --------------------------------------------------------------

/**
 * coord's own next step for an open row. Both pages show it as the row's badge
 * when it is served; a landed row keeps its "Merged".
 */
export function rowStep(pr: PrListRow): NextStep | null {
  return prGroupOf(pr) === "landed" ? null : parseNextStep(pr.next_step);
}

/** Who has to act, for the row's accent: Pipeline's `rowAttention`. */
export function prRowAttention(pr: PrListRow): Attention {
  const step = rowStep(pr);
  return landingAttention(
    landingOf(pr),
    step ? nextStepAttention(step) : prRowStatus(pr).attention
  );
}

/**
 * The short reason beside the badge: the failing checks by name when there are
 * any, because "Failed checks" is already the badge. Otherwise coord's sentence.
 */
export function rowReason(pr: PrListRow): string | null {
  const step = rowStep(pr);
  if (step) return stepReason(step, pr) ?? null;
  const status = prRowStatus(pr);
  const failing = pr.failing_contexts ?? [];
  const red =
    status.kind === "ci-failed" ||
    status.kind === "ci-failed-infra-kill" ||
    landingOf(pr).also.includes("checks");
  if (red && failing.length > 0) return formatContextNames(failing);
  return status.reason ?? null;
}

export function prGithubUrl(pr: Pick<PrRow, "repo" | "pr_number">): string {
  return `https://github.com/${pr.repo}/pull/${pr.pr_number}`;
}

/** Short duration, one unit: `45m`, `7h`, `29d`. `null` when not known. */
export function shortDuration(secs: number | null | undefined): string | null {
  if (secs == null || !Number.isFinite(secs)) return null;
  const s = Math.max(0, secs);
  if (s < 60) return "<1m";
  if (s < 3600) return `${Math.floor(s / 60)}m`;
  if (s < 86_400) return `${Math.floor(s / 3600)}h`;
  return `${Math.floor(s / 86_400)}d`;
}

/**
 * `last_activity_secs` is an age at the moment of the read. `readAt` (the
 * page's last good read) lets it keep ageing while nothing new is read.
 */
export function activitySecs(
  pr: PrListRow,
  readAt: number | null | undefined,
  now = Date.now()
): number | null {
  if (pr.last_activity_secs == null) return null;
  const since = readAt == null ? 0 : Math.max(0, now - readAt) / 1000;
  return pr.last_activity_secs + since;
}

export function openForSecs(pr: PrListRow, now = Date.now()): number | null {
  const ms = openedMs(pr);
  return ms === null ? null : (now - ms) / 1000;
}

// ---- the merged tab -------------------------------------------------------

/** How far back the merged tab looks; the page asks coord for the same. */
export const MERGED_LOOKBACK_HOURS = 24;

/**
 * `?include_merged=` ADDS the landed rows to the open ones, so the response is
 * both lists. A landed row is `merged`, or `landed-open` while GitHub still
 * shows it open; coord serves the second at any age, so its time is checked
 * here. coord can serve one PR as both, and then `merged` is the one to keep.
 * Newest first; one without a time goes last.
 */
export function mergedPrs(
  prs: readonly PrListRow[],
  now = Date.now()
): PrListRow[] {
  const at = (pr: PrListRow) => Date.parse(pr.merged_at ?? "") || 0;
  const since = now - MERGED_LOOKBACK_HOURS * 3_600_000;
  const key = (pr: PrListRow) => `${pr.repo}#${pr.pr_number}`;
  const merged = prs.filter((pr) => (pr.merge_status as string) === "merged");
  const listed = new Set(merged.map(key));
  const landedOpen = prs.filter(
    (pr) =>
      pr.merge_status === "landed-open" &&
      at(pr) >= since &&
      !listed.has(key(pr))
  );
  return [...merged, ...landedOpen].sort((a, b) => at(b) - at(a));
}

/**
 * The repositories whose deployments coord follows. Only for these does a row
 * without `deploy_state` mean that a report is missing: for every other one
 * coord leaves the field out on purpose, and the response does not say which
 * of the two it is. So this repeats coord's `service_repo_mirror_slug`
 * (`deploy_inclusion.rs`), names and normalisation both, and has to follow it.
 */
const DEPLOY_TRACKED: ReadonlySet<string> = new Set(["coord", "web"]);

export function isDeployTracked(repo: string): boolean {
  const service = repo.slice(repo.lastIndexOf("/") + 1).toLowerCase();
  return DEPLOY_TRACKED.has(service.replace(/^qontinui-/, ""));
}

/** The merged tab's sentence and light, from `mergedPrs`. */
export function mergedHeadline(merged: readonly PrListRow[]): {
  level: HealthStripLevel;
  headline: string;
} {
  const n = merged.length;
  if (n === 0) {
    return { level: "green", headline: "No PRs merged in the last 24 hours" };
  }
  const count = (...states: string[]) =>
    merged.filter((pr) => states.includes(pr.deploy_state ?? "")).length;
  const bad = count("stale", "rolled-back");
  const pending = count("in-flight");
  const unknown = count("unknown");
  const silent = merged.filter((pr) => !pr.deploy_state);
  const unreported = silent.filter((pr) => isDeployTracked(pr.repo)).length;
  const untracked = silent.length - unreported;
  const parts = [`${n} PR${n === 1 ? "" : "s"} merged in the last 24 hours`];
  if (bad > 0) parts.push(`${bad} with a deployment problem`);
  if (pending > 0) parts.push(`${pending} not live yet`);
  if (unknown > 0) parts.push(`${unknown} not known to be live`);
  if (unreported > 0) parts.push(`${unreported} without a deployment report`);
  if (untracked > 0)
    parts.push(`${untracked} in repositories without tracking`);
  return {
    level:
      bad > 0 ? "red" : pending + unknown + unreported > 0 ? "amber" : "green",
    headline: parts.join(" · "),
  };
}

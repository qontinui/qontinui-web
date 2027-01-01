// ============================================================================
// repoBacklog — what the pipeline page says about a whole repository: how much
// work is not on its default branch yet, how old the oldest is, when something
// last landed, and why the stuck part is stuck. Pure; fed from the rows the
// page already holds, so it costs no read of its own.
// ============================================================================

import { redactSecrets } from "./mergeTypes";
import { actionLabel, ownerReading } from "./nextStepStatus";
import {
  formatDurationShort,
  matchesFilter,
  rowNextStep,
  rowSubmittedMs,
  type PipelineRow,
  type UnifiedStatusKind,
} from "./prPipeline";

const TESTING: ReadonlySet<string> = new Set([
  "dry-rebasing",
  "awaiting-ci",
  "landing",
]);

export interface RepoBacklog {
  repo: string;
  repoShort: string;
  /** Open pull requests that are no draft and have not landed. */
  open: number;
  /** Rows that need somebody: exactly what that tab lists for this repo. */
  stuck: number;
  /** Merge attempts that are past the line: being tested or landing now. */
  testing: number;
  /** When the oldest open one was opened; null when coord gave no open time. */
  oldestOpenedMs: number | null;
  /** Newest land the page holds; null when it holds none with a time. */
  lastLandedMs: number | null;
  /** A landed row without a land time: something landed, when is unknown. */
  landedUndated: boolean;
}

/** Every repository a row belongs to: several for a multi-repo group. */
export function rowRepos(row: PipelineRow): string[] {
  const members = row.members?.map((m) => m.repo.repo) ?? [];
  return members.length > 0 ? [...new Set(members)] : [row.repo];
}

function emptyBacklog(repo: string): RepoBacklog {
  return {
    repo,
    repoShort: repo.includes("/") ? repo.slice(repo.indexOf("/") + 1) : repo,
    open: 0,
    stuck: 0,
    testing: 0,
    oldestOpenedMs: null,
    lastLandedMs: null,
    landedUndated: false,
  };
}

/** One entry per repository with work outstanding, most stuck first. */
export function deriveRepoBacklog(rows: PipelineRow[]): RepoBacklog[] {
  const byRepo = new Map<string, RepoBacklog>();
  const entryFor = (repo: string): RepoBacklog => {
    const held = byRepo.get(repo);
    if (held) return held;
    const made = emptyBacklog(repo);
    byRepo.set(repo, made);
    return made;
  };
  for (const row of rows) {
    if (row.status.kind === "merged") {
      const landed = row.mergedAt ? new Date(row.mergedAt).getTime() : NaN;
      for (const repo of rowRepos(row)) {
        const entry = entryFor(repo);
        if (Number.isNaN(landed)) entry.landedUndated = true;
        else if (entry.lastLandedMs === null || landed > entry.lastLandedMs)
          entry.lastLandedMs = landed;
      }
      continue;
    }
    const attempt = row.activeProposal?.status;
    for (const repo of rowRepos(row)) {
      const entry = entryFor(repo);
      if (matchesFilter(row, "attention")) entry.stuck += 1;
      if (attempt !== undefined && TESTING.has(attempt)) entry.testing += 1;
    }
    // A multi-repo group's own row has no PR; its members have rows of their own.
    if (row.pr === null || row.status.kind === "draft") continue;
    const entry = entryFor(row.repo);
    entry.open += 1;
    const opened = rowSubmittedMs(row);
    if (
      opened !== null &&
      (entry.oldestOpenedMs === null || opened < entry.oldestOpenedMs)
    )
      entry.oldestOpenedMs = opened;
  }
  return [...byRepo.values()]
    .filter((r) => r.open > 0 || r.stuck > 0)
    .sort(
      (a, b) =>
        b.stuck - a.stuck ||
        b.open - a.open ||
        a.repoShort.localeCompare(b.repoShort)
    );
}

/** What the page knows about recent lands, for the "last landed" figure. */
export interface LandedRead {
  loaded: boolean;
  failed: boolean;
  lookbackHours: number;
}

/** "3m", ">48h", "–" while unread, "not read" after a failure. */
export function lastLandedWords(
  repo: RepoBacklog,
  read: LandedRead,
  nowMs: number
): string {
  if (repo.lastLandedMs !== null)
    return formatDurationShort(Math.max(0, nowMs - repo.lastLandedMs));
  if (!read.loaded) return read.failed ? "not read" : "–";
  if (repo.landedUndated) return "?";
  return `>${read.lookbackHours}h`;
}

// ----------------------------------------------------------------------------
// Why a stuck one is stuck
// ----------------------------------------------------------------------------

export type StuckReason =
  | "conflict"
  | "checks"
  | "behind"
  | "requirements"
  | "overlap"
  | "other";

export const STUCK_REASON_LABEL: Record<StuckReason, string> = {
  conflict: "Merge conflict",
  checks: "Failing checks",
  behind: "Behind main",
  requirements: "Review or missing check",
  overlap: "Waits too long for another change",
  other: "Other",
};

const REASON_BY_KIND: Partial<Record<UnifiedStatusKind, StuckReason>> = {
  conflict: "conflict",
  "conflict-stranded": "conflict",
  "not-mergeable": "conflict",
  "checks-failing": "checks",
  "needs-rebase": "behind",
  "needs-rebase-stale": "behind",
  "behind-freshen-refused": "behind",
  "behind-held-author": "behind",
  "behind-held-stale": "behind",
  requirements: "requirements",
  "blocked-stale": "overlap",
};

/** Coord's own next step, when it serves one, is what put the row here. */
const REASON_BY_ACTION: Readonly<Record<string, StuckReason>> = {
  resolve_conflict: "conflict",
  fix_red: "checks",
  rerun_infra: "checks",
  freshen: "behind",
  rebase_stale_base: "behind",
  escalate_review: "requirements",
  wait_dependency: "overlap",
};

export function stuckReasonOf(row: PipelineRow): StuckReason {
  const step = rowNextStep(row);
  if (step) return REASON_BY_ACTION[step.action] ?? "other";
  return REASON_BY_KIND[row.status.kind] ?? "other";
}

/** Reasons present in these rows, most frequent first. */
export function countStuckReasons(
  rows: PipelineRow[]
): Array<{ reason: StuckReason; count: number }> {
  const counts = new Map<StuckReason, number>();
  for (const row of rows) {
    const reason = stuckReasonOf(row);
    counts.set(reason, (counts.get(reason) ?? 0) + 1);
  }
  return [...counts]
    .map(([reason, count]) => ({ reason, count }))
    .sort((a, b) => b.count - a.count || a.reason.localeCompare(b.reason));
}

/** Oldest first; a row whose open time is unknown sorts last. */
export function compareOldestFirst(a: PipelineRow, b: PipelineRow): number {
  const byAge =
    (rowSubmittedMs(a) ?? Infinity) - (rowSubmittedMs(b) ?? Infinity);
  // Infinity - Infinity is NaN: both unknown, so the key keeps them stable.
  return byAge || (a.key < b.key ? -1 : a.key > b.key ? 1 : 0);
}

// ----------------------------------------------------------------------------
// Names and hand-over
// ----------------------------------------------------------------------------

/**
 * A branch without the `agent/<device>-<allocation>/` prefix every allocated
 * branch carries. Those ids say nothing about the change and push what does
 * out of a truncated row.
 */
export function readableBranch(branch: string): string {
  return branch.replace(/^agent\/[0-9a-f]+-[0-9a-f]+\/(?=.)/, "");
}

/** `main` and `master` go without saying; any other target is worth showing. */
export function isDefaultBranchName(branch: string): boolean {
  return branch === "main" || branch === "master";
}

/** True when coord names the session that holds this row. */
export function hasKnownOwner(row: PipelineRow): boolean {
  const step = rowNextStep(row);
  return step !== null && ownerReading(step).state === "held";
}

function handoverLine(row: PipelineRow): string {
  const name =
    row.prNumber === null
      ? `${rowRepos(row).join(" + ")}, branch ${row.branch}`
      : `https://github.com/${row.repo}/pull/${row.prNumber}`;
  const step = rowNextStep(row);
  const label = step ? actionLabel(step.action) : row.status.label;
  const why = step ? step.summary : row.status.reason;
  const owner = step ? ownerReading(step) : null;
  return [
    `- ${name} (${label}${why ? `: ${redactSecrets(why)}` : ""})`,
    owner?.state === "held"
      ? `, session ${owner.owner.session_id} works on it`
      : "",
  ].join("");
}

/** The listed pull requests as a task an agent can start on. */
export function agentHandoverText(rows: PipelineRow[]): string {
  return [
    `${rows.length === 1 ? "This change does" : `These ${rows.length} changes do`} not land without somebody's work. Before you start on one, check that no other session already works on it, and read its current state: the reasons below were true when this list was copied. Then bring it into its base branch, or close it and say why.`,
    "",
    ...rows.map(handoverLine),
  ].join("\n");
}

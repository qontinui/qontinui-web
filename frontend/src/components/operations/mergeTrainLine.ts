/**
 * mergeTrainLine — the sentence above the tabs of the merge pipeline: how much
 * finished work is not in main, when main last moved, and when that was read.
 *
 * Built from the rows the page already holds; it starts no read of its own.
 */

import {
  isMergedPr,
  proposalIsActive,
  trainAttemptOf,
  type PipelineRow,
} from "./prPipeline";
import type { PrRow } from "./mergeTypes";
import { standsInQueue } from "./prMergeStatus";
import { isSkippedAttempt } from "./trainAttempt";
import { clockTime } from "./utils";
import {
  MERGED_LOOKBACK_HOURS,
  MERGED_POLL_INTERVAL_MS,
} from "./useMergePipelineData";

/** Three missed polls: main may have moved since, so an age would be a guess. */
const LANDED_STALE_MS = 3 * MERGED_POLL_INTERVAL_MS;
/** How many repositories the line names. */
const NAMED_REPOS = 3;
const DEFAULT_BRANCHES: ReadonlySet<string> = new Set(["main", "master"]);

export interface MergeTrainLineInput {
  rows: readonly PipelineRow[];
  /** Epoch ms of the last good PR read, `null` before the first. */
  prsReadAt: number | null;
  /** The landed PRs of the last {@link MERGED_LOOKBACK_HOURS} hours, or `null`
   *  when they have not loaded. */
  landed: readonly PrRow[] | null;
  /** Epoch ms of the last good read of `landed`: only some tabs read it. */
  landedReadAt: number | null;
  now?: number;
}

const shortName = (repo: string): string => repo.split("/").pop() || repo;
const prKey = (repo: string, branch: string): string => `${repo}::${branch}`;

/** `6 days`, `1 h`, `20 min`. */
function age(ms: number): string {
  const minutes = Math.max(0, Math.floor(ms / 60_000));
  if (minutes < 60) return `${minutes} min`;
  const hours = Math.floor(minutes / 60);
  if (hours < 48) return `${hours} h`;
  return `${Math.floor(hours / 24)} days`;
}

/** Branches whose PR the train carries, multi-repo groups included. */
function branchesInTrain(rows: readonly PipelineRow[]): Set<string> {
  const keys = new Set<string>();
  for (const row of rows) {
    const attempt = trainAttemptOf(row);
    if (!attempt || !isWorking(attempt.status)) continue;
    for (const r of attempt.repos) keys.add(prKey(r.repo, r.branch));
  }
  return keys;
}

/** Branches in an attempt the train skips, multi-repo groups included. */
function branchesSkipped(rows: readonly PipelineRow[]): Set<string> {
  const keys = new Set<string>();
  for (const { activeProposal } of rows) {
    if (!activeProposal || !isSkippedAttempt(activeProposal)) continue;
    for (const r of activeProposal.repos) keys.add(prKey(r.repo, r.branch));
  }
  return keys;
}

/** An attempt that ended in a conflict is on record but carries nothing. */
const isWorking = (status: string): boolean =>
  proposalIsActive(status) &&
  status !== "conflict" &&
  status !== "shadow-landed";

function hasGreenChecks(pr: PrRow): boolean {
  return (
    pr.ci_lifecycle === "complete" &&
    pr.ci_conclusion === "success" &&
    !pr.failing_contexts?.length &&
    !pr.pending_contexts?.length
  );
}

function isFinished(
  row: PipelineRow,
  inTrain: ReadonlySet<string>,
  skipped: ReadonlySet<string>
): boolean {
  const { pr } = row;
  if (!pr || isMergedPr(pr) || pr.pr_state !== "open") return false;
  const key = prKey(pr.repo, pr.branch);
  const carried = inTrain.has(key);
  // It can stand in a skipped bundle and have a live attempt of its own.
  if (skipped.has(key) && !carried) return false;
  if (
    pr.merge_status === "conflicts" ||
    pr.mergeable === false ||
    pr.merge_state_status === "DIRTY" ||
    pr.merge_state_status === "DRAFT"
  ) {
    return false;
  }
  return carried || standsInQueue(pr) || hasGreenChecks(pr);
}

/** Epoch ms of the newest landing on each repository's main, `null` = unknown. */
function lastMoves(landed: readonly PrRow[]): Map<string, number | null> {
  const moves = new Map<string, number | null>();
  for (const pr of landed) {
    const at =
      pr.merged_at && DEFAULT_BRANCHES.has(pr.base_branch)
        ? Date.parse(pr.merged_at)
        : NaN;
    const held = moves.get(pr.repo);
    if (Number.isNaN(at)) {
      // It landed, but coord did not say when, or the branch may be a default
      // branch with another name: main's last move is not known from this row.
      if (held === undefined) moves.set(pr.repo, null);
    } else if (held == null || at > held) {
      moves.set(pr.repo, at);
    }
  }
  return moves;
}

export function mergeTrainLine({
  rows,
  prsReadAt,
  landed,
  landedReadAt,
  now = Date.now(),
}: MergeTrainLineInput): string {
  if (prsReadAt === null) return "Merge train: not read yet";
  const read = `read ${clockTime(prsReadAt)}`;

  const inTrain = branchesInTrain(rows);
  const skipped = branchesSkipped(rows);
  const perRepo = new Map<string, number>();
  let finished = 0;
  let oldest = Infinity;
  for (const row of rows) {
    if (!row.pr || !isFinished(row, inTrain, skipped)) continue;
    finished += 1;
    perRepo.set(row.repo, (perRepo.get(row.repo) ?? 0) + 1);
    const opened = row.pr.opened_at ? Date.parse(row.pr.opened_at) : NaN;
    if (opened < oldest) oldest = opened;
  }
  if (finished === 0) {
    return `Merge train: no finished changes waiting for main · ${read}`;
  }

  const changes =
    `Merge train: ${finished} finished change${finished === 1 ? "" : "s"} ` +
    `not in main` +
    (oldest === Infinity ? "" : `, oldest opened ${age(now - oldest)} ago`);

  if (landed === null || landedReadAt === null) {
    return `${changes}. Main last moved: not read · ${read}`;
  }
  if (now - landedReadAt > LANDED_STALE_MS) {
    return `${changes}. Main last moved: not read since ${clockTime(landedReadAt)} · ${read}`;
  }
  const moves = lastMoves(landed);
  const repos = [...perRepo]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([repo]) => repo);
  const named = repos.slice(0, NAMED_REPOS).map((repo) => {
    const at = moves.get(repo);
    if (at === undefined) {
      return `${shortName(repo)} not in ${MERGED_LOOKBACK_HOURS} h`;
    }
    if (at === null) return `${shortName(repo)} not read`;
    return `${shortName(repo)} ${age(now - at)} ago`;
  });
  const more = repos.length - named.length;
  return (
    `${changes}. Main last moved: ${named.join(", ")}` +
    `${more > 0 ? `, and ${more} more repositor${more === 1 ? "y" : "ies"}` : ""} · ${read}`
  );
}

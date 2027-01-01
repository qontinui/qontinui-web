/**
 * prsView — which pull requests `/admin/coord/prs` shows, in what order, and
 * the sentence above them. Pure, so the page and its tests read one answer.
 *
 * A row's group comes from `derivePrStatus`, never from `merge_status` itself:
 * a badge and the tab it is counted under cannot disagree.
 */

import type { HealthStripLevel } from "@/components/console";
import { formatContextNames } from "@/components/operations/prPipeline";
import { holdViewOf } from "@/components/operations/prHold";
import {
  isFreshenPromiseToken,
  readBehindFreshen,
} from "@/components/operations/prMergeStatus";
import type { PrRow } from "@/services/admin-dev-service";
import { derivePrStatus, type PrRowKind } from "./prStatus";

/**
 * Times coord serves on this route and `PrRow` does not declare. Absent means
 * coord has no evidence, never "just now".
 */
export type PrListRow = PrRow & {
  /** When the PR was opened on GitHub. */
  opened_at?: string | null;
  /** Seconds since coord last saw somebody act on the PR on GitHub. */
  last_activity_secs?: number | null;
};

// ---- groups ---------------------------------------------------------------

export type PrGroup = "stuck" | "held" | "unknown" | "moving" | "draft";
export type PrGroupFilter = PrGroup | "all";

/**
 * What a row means for somebody asking "will this land by itself?":
 * - `stuck` — no, somebody has to fix it;
 * - `held` — no, a hold, a merge rule or another change has to let it go. A
 *   coord hold counts whatever the checks say: coord names running checks
 *   before it names the hold;
 * - `unknown` — nothing observed answers the question;
 * - `moving` — yes, or it is landed already;
 * - `draft` — it is not offered for landing.
 */
export function prGroupOf(pr: PrListRow): PrGroup {
  if (pr.pr_state === "draft" || pr.merge_status === "draft") return "draft";
  const status = derivePrStatus(pr);
  if (status.attention === "author") return "stuck";
  if (holdViewOf(pr).state === "held") return "held";
  if (isFreshenPromiseToken(pr.merge_status)) {
    return readBehindFreshen(pr).kind === null ? "unknown" : "moving";
  }
  if (status.kind === "unknown") return "unknown";
  return status.attention === "waiting" ? "held" : "moving";
}

export type PrGroupCounts = Record<PrGroup, number>;

export function countPrGroups(prs: readonly PrListRow[]): PrGroupCounts {
  const counts: PrGroupCounts = {
    stuck: 0,
    held: 0,
    unknown: 0,
    moving: 0,
    draft: 0,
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

/** "195 with failed checks, 50 with conflicts, 26 other" — adds up to the stuck rows. */
function stuckCauses(prs: readonly PrListRow[]): string {
  const stuck = prs.filter((pr) => prGroupOf(pr) === "stuck");
  const of = (kind: PrRowKind) =>
    stuck.filter((pr) => derivePrStatus(pr).kind === kind).length;
  const checks = of("ci-failed");
  const conflicts = of("conflicts");
  const other = stuck.length - checks - conflicts;
  return [
    checks > 0 ? `${checks} with failed checks` : null,
    conflicts > 0 ? `${conflicts} with conflicts` : null,
    other > 0 ? `${other} other` : null,
  ]
    .filter(Boolean)
    .join(", ");
}

/**
 * Drafts are left out of the total: nobody asked for them to land. A status
 * that is not known is always named, so the sentence is never calmer than what
 * was read.
 */
export function prsHeadline(prs: readonly PrListRow[]): string {
  const { stuck, held, unknown, moving, draft } = countPrGroups(prs);
  const total = stuck + held + unknown + moving;
  if (total === 0) {
    return draft > 0 ? "No open PRs except drafts" : "No open PRs";
  }
  const parts: string[] = [];
  if (stuck > 0) {
    parts.push(
      `${stuck} of ${total} open PR${total === 1 ? "" : "s"} will not land until fixed: ${stuckCauses(prs)}`
    );
  }
  if (held > 0) parts.push(`${held} held back`);
  if (unknown > 0) parts.push(`${unknown} with unknown status`);
  if (parts.length === 0) return "Every open PR is moving on its own";
  return parts.join(" · ");
}

// ---- search, filters, order -----------------------------------------------

/** `qontinui/qontinui-coord` → `coord`; the full name stays in the title. */
export function repoShortName(repo: string): string {
  return repo.slice(repo.lastIndexOf("/") + 1).replace(/^qontinui-(?=.)/, "");
}

/**
 * The readable part of a branch. Agent branches are
 * `agent/<device>-<session>/<what it does>`; the two ids in front hide the only
 * words that say what the change is. Any other branch is shown whole.
 */
export function branchTitle(branch: string): string {
  return /^agent\/[^/]+\/(.+)$/.exec(branch)?.[1] ?? branch;
}

/** Every word must match; a number matches the start of a PR number. */
export function matchesPrQuery(pr: PrListRow, query: string): boolean {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (words.length === 0) return true;
  const text =
    `${pr.repo}#${pr.pr_number} ${pr.branch} ${derivePrStatus(pr).label}`.toLowerCase();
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
 * The short reason beside the badge: the failing checks by name when there are
 * any, because "ci failed" is already the badge. Otherwise coord's sentence.
 */
export function rowReason(pr: PrListRow): string | null {
  const status = derivePrStatus(pr);
  const failing = pr.failing_contexts ?? [];
  const red =
    status.kind === "ci-failed" || status.kind === "ci-failed-infra-kill";
  if (red && failing.length > 0) return formatContextNames(failing);
  return status.reason ?? null;
}

export function prGithubUrl(pr: Pick<PrRow, "repo" | "pr_number">): string {
  return `https://github.com/${pr.repo}/pull/${pr.pr_number}`;
}

/** What "Copy for agent" puts on the clipboard: enough to start from. */
export function agentBrief(pr: PrListRow): string {
  const status = derivePrStatus(pr);
  const failing = pr.failing_contexts ?? [];
  return [
    `Get ${pr.repo}#${pr.pr_number} ready to land. Status: ${status.label}.`,
    status.reason ? `Reason: ${status.reason}` : null,
    failing.length > 0 ? `Failing checks: ${failing.join(", ")}` : null,
    prGithubUrl(pr),
  ]
    .filter(Boolean)
    .join("\n");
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
  const unreported = merged.filter((pr) => !pr.deploy_state).length;
  const parts = [`${n} PR${n === 1 ? "" : "s"} merged in the last 24 hours`];
  if (bad > 0) parts.push(`${bad} with a deployment problem`);
  if (pending > 0) parts.push(`${pending} not live yet`);
  if (unknown > 0) parts.push(`${unknown} not known to be live`);
  if (unreported > 0) parts.push(`${unreported} without a deployment report`);
  return {
    level: bad > 0 ? "red" : pending + unknown > 0 ? "amber" : "green",
    headline: parts.join(" · "),
  };
}

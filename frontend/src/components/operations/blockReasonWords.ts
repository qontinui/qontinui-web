/**
 * blockReasonWords — coord's `block_reason_code` in plain words.
 *
 * The codes are the wire values of coord's `BlockReason::code()`
 * (qontinui-coord `pr_merge/predicate.rs`). A code this table does not know is
 * shown as coord sent it: a guess would read as a diagnosis.
 */

/** Coord evaluated the PR and nothing blocks it. */
const PASS_CODE = "none";

const BLOCK_REASON_WORDS: Readonly<Record<string, string>> = {
  "not-open": "not open",
  held: "on hold",
  "ci-pending": "checks still running",
  "no-ci-on-head": "no checks ran on the newest commit",
  "external-ci-pending": "checks outside GitHub Actions still running",
  "ci-presence-unestablished": "not known yet whether checks will run",
  "ci-abandoned": "checks stopped without a result",
  "ci-unstarted": "checks have not started",
  "graph-pending": "code graph not ready yet",
  "ci-not-green": "checks failing",
  "ci-not-green-stale-base": "checks failing on an outdated base",
  "behind-main-or-unstable": "behind main, or checks unstable",
  conflicted: "conflicts with main",
  "merge-state-unsettled": "GitHub is still working out whether it merges",
  "changed-files-unestablished": "changed files not read yet",
  "required-checks-missing": "a required check is missing",
  "checks-incomplete": "not every required check has reported",
  "has-blocking-label": "a label blocks it",
  "main-red": "main is red",
  "main-status-unknown": "not known whether main is green",
  "not-reviewed": "not reviewed yet",
  "below-green-dwell": "green too recently",
  "escalate-path-matched": "touches files that need a review",
  "self-triggering-ci-gate": "changes the checks that judge it",
  "uncoordinated-version-bump": "raises a version other changes depend on",
  "cargo-fmt-drift": "Rust formatting is off",
  "has-cross-repo-dependency": "waits for another change",
  "derived-stack-on-main-unknown":
    "not known yet whether the change it is stacked on is on main",
  "dependency-upstream-closed": "depends on a closed change",
  "auto-merge-disabled": "automatic merging is off",
  "dry-run-mode": "merging is in dry-run mode",
  "below-credibility-weighted-pass": "too few trusted checks passed",
  "removes-referenced-export": "removes code that is still used",
  "layer-breach": "breaks a layer rule",
  "empty-diff-already-landed": "nothing left to land",
  "already-landed-at-head": "already on main",
  "already-landed-by-content": "its content is already on main",
  "base-not-default": "aimed at another branch",
};

/**
 * The words for one code, the code itself when it is unknown here, and `null`
 * when coord named no block.
 */
export function blockReasonWords(
  code: string | null | undefined
): string | null {
  const trimmed = code?.trim();
  if (!trimmed || trimmed === PASS_CODE) return null;
  return Object.prototype.hasOwnProperty.call(BLOCK_REASON_WORDS, trimmed)
    ? BLOCK_REASON_WORDS[trimmed]!
    : trimmed;
}

/**
 * `main is red 3, on hold 1` over a group of PRs, most frequent first. PRs
 * without a code are counted as "reason not read", so the parts add up to the
 * group.
 */
export function blockReasonCounts(
  prs: ReadonlyArray<{ block_reason_code?: string | null }>
): string {
  const counts = new Map<string, number>();
  for (const pr of prs) {
    const words = blockReasonWords(pr.block_reason_code) ?? "reason not read";
    counts.set(words, (counts.get(words) ?? 0) + 1);
  }
  return [...counts]
    .sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]))
    .map(([words, n]) => `${words} ${n}`)
    .join(", ");
}

"use client";

/**
 * MergeByRepo — the pipeline page's first answer: which repository holds work
 * that is not on its default branch yet, how much of it needs somebody, and
 * whether anything still lands there. Pressing a repository narrows the list
 * below to it; pressing it again shows all.
 */

import { ChevronDown } from "lucide-react";
import { useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { NAVIGATION_ONLY_PROPS } from "@/components/console";
import { notStuckWords, type LandingCounts } from "./prLanding";
import { formatDurationShort } from "./prPipeline";
import {
  lastLandedWords,
  type LandedRead,
  type RepoBacklog,
} from "./repoBacklog";

/** Enough for the repositories that matter without pushing the list away. */
const TOP_REPOS = 5;

const HEAD =
  "h-auto px-1.5 max-[360px]:px-1 py-1.5 text-right text-xs font-medium align-bottom";
const CELL = "px-1.5 max-[360px]:px-1 py-1 text-right text-xs tabular-nums";
/** Six columns do not fit a 320 px screen. What is being tested is also the "In flight" list. */
const TESTING_COLUMN = "max-[360px]:hidden";

/**
 * "394 open PRs: 253 need someone, 70 held back, 17 unknown, 54 moving, plus 456 drafts" — the figures of `/admin/coord/prs`, and what this page counts more.
 */
export function openPrsWords(
  counts: LandingCounts,
  stuckWithoutPr: number
): string {
  const parts = [
    counts.stuck > 0
      ? `${counts.stuck} need${counts.stuck === 1 ? "s" : ""} someone`
      : null,
    ...notStuckWords(counts),
    counts.moving > 0 ? `${counts.moving} moving` : null,
    counts.draft > 0 && counts.open > 0
      ? `plus ${counts.draft} draft${counts.draft === 1 ? "" : "s"}`
      : null,
  ].filter(Boolean);
  return [
    `${counts.open} open PR${counts.open === 1 ? "" : "s"}${parts.length > 0 ? `: ${parts.join(", ")}` : ""}`,
    stuckWithoutPr > 0
      ? `also ${stuckWithoutPr} merge attempt${stuckWithoutPr === 1 ? " needs" : "s need"} someone`
      : null,
  ]
    .filter(Boolean)
    .join("; ");
}

export function MergeByRepo({
  repos,
  counts,
  stuckWithoutPr,
  landed,
  selected,
  onSelect,
}: {
  repos: RepoBacklog[];
  /** Every open pull request of every repository, drafts apart. */
  counts: LandingCounts;
  /** Merge attempts of their own (several repositories, or no PR) that need somebody. */
  stuckWithoutPr: number;
  landed: LandedRead;
  selected: string | null;
  onSelect: (repo: string | null) => void;
}) {
  const [showAll, setShowAll] = useState(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const now = Date.now();
  const top = showAll
    ? repos
    : repos.filter((r, i) => i < TOP_REPOS || r.repo === selected);
  const hidden = repos.filter((r) => !top.includes(r));
  const hiddenStuck = hidden.reduce((sum, r) => sum + r.stuck, 0);
  const oldest = repos.reduce<RepoBacklog | null>(
    (best, r) =>
      r.oldestOpenedMs !== null &&
      (best === null || r.oldestOpenedMs < (best.oldestOpenedMs ?? Infinity))
        ? r
        : best,
    null
  );

  return (
    <section data-testid="merge-by-repo" aria-labelledby="merge-by-repo-title">
      <div className="mb-1 flex flex-wrap items-center gap-x-3">
        <h2
          id="merge-by-repo-title"
          ref={heading}
          tabIndex={-1}
          className="m-0 text-sm font-semibold focus:outline-none"
        >
          Not in main yet
        </h2>
        <span
          className="text-xs text-muted-foreground"
          title="Drafts are not part of the open total. Held back: a hold, a merge rule or another change has to let it go first"
          data-testid="merge-by-repo-counts"
        >
          {openPrsWords(counts, stuckWithoutPr)}
        </span>
        {oldest !== null && oldest.oldestOpenedMs !== null && (
          <span
            className="text-xs text-muted-foreground"
            title="Time since the oldest open pull request was opened"
            data-testid="merge-by-repo-oldest"
          >
            oldest {formatDurationShort(now - oldest.oldestOpenedMs)}, in{" "}
            {oldest.repoShort}
          </span>
        )}
        {(hidden.length > 0 || showAll || selected !== null) && (
          <div className="ml-auto flex max-w-full flex-wrap gap-1.5">
            {(hidden.length > 0 || showAll) && (
              <Button
                {...NAVIGATION_ONLY_PROPS}
                type="button"
                size="sm"
                variant="ghost"
                className="h-auto min-h-8 max-w-full shrink whitespace-normal text-left"
                aria-expanded={showAll}
                onClick={() => setShowAll((v) => !v)}
                data-testid="merge-by-repo-more"
              >
                {showAll
                  ? "Show fewer repositories"
                  : `${hidden.length} more repositor${hidden.length === 1 ? "y" : "ies"} (${hiddenStuck} change${hiddenStuck === 1 ? " needs" : "s need"} someone)`}
                <ChevronDown
                  aria-hidden
                  className={showAll ? "size-4 rotate-180" : "size-4"}
                />
              </Button>
            )}
            {selected !== null && (
              <Button
                {...NAVIGATION_ONLY_PROPS}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  // This button goes away with the choice; keep the keyboard here.
                  heading.current?.focus();
                  onSelect(null);
                }}
                data-testid="merge-by-repo-clear"
              >
                Show every repository
              </Button>
            )}
          </div>
        )}
      </div>
      <Table className="table-fixed">
        <TableHeader>
          <TableRow>
            <TableHead className={`${HEAD} w-[34%] text-left`}>
              Repository
            </TableHead>
            <TableHead
              className={HEAD}
              title="Open pull requests that are not drafts"
            >
              Open
            </TableHead>
            <TableHead
              className={`${HEAD} max-[360px]:w-[20%]`}
              title="Changes that do not land without somebody's work, as listed below. One that spans repositories counts in each"
            >
              Need someone
            </TableHead>
            <TableHead
              className={`${HEAD} ${TESTING_COLUMN}`}
              title="Merge attempts being tested or landing now"
            >
              In test
            </TableHead>
            <TableHead
              className={HEAD}
              title="Time since the oldest open pull request was opened"
            >
              Oldest
            </TableHead>
            <TableHead
              className={HEAD}
              title={`Time since the last land; the page reads the last ${landed.lookbackHours} hours`}
            >
              Last landed
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          {top.map((r) => {
            const active = r.repo === selected;
            return (
              <TableRow
                key={r.repo}
                data-testid="merge-by-repo-row"
                data-repo={r.repo}
                data-state={active ? "selected" : undefined}
              >
                <TableCell className={`${CELL} text-left`}>
                  <button
                    {...NAVIGATION_ONLY_PROPS}
                    type="button"
                    aria-pressed={active}
                    title={r.repo}
                    onClick={() => onSelect(active ? null : r.repo)}
                    className="block min-h-6 w-full break-words text-left text-sm text-foreground hover:underline focus-visible:outline-none focus-visible:ring-1 focus-visible:ring-ring"
                  >
                    {r.repoShort}
                  </button>
                </TableCell>
                <TableCell className={CELL}>{r.open}</TableCell>
                <TableCell
                  className={`${CELL} ${r.stuck > 0 ? "text-red-300" : "text-muted-foreground"}`}
                >
                  {r.stuck}
                </TableCell>
                <TableCell className={`${CELL} ${TESTING_COLUMN}`}>
                  {r.testing}
                </TableCell>
                <TableCell className={CELL}>
                  {r.oldestOpenedMs === null
                    ? r.open === 0
                      ? "–"
                      : "?"
                    : formatDurationShort(now - r.oldestOpenedMs)}
                </TableCell>
                <TableCell className={CELL}>
                  {lastLandedWords(r, landed, now)}
                </TableCell>
              </TableRow>
            );
          })}
        </TableBody>
      </Table>
    </section>
  );
}

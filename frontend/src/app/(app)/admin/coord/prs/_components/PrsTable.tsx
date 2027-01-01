"use client";

/**
 * PrsTable — the pull requests of one tab, with the group tabs, search and
 * filters that decide which ones are listed. One row is `PrRowItem`.
 */

import { useMemo, useRef, useState } from "react";
import { Button } from "@/components/ui/button";
import {
  FilterChips,
  FilterTabs,
  NAVIGATION_ONLY_PROPS,
} from "@/components/console";
import {
  countBy,
  countPrGroups,
  defaultPrGroup,
  matchesPrQuery,
  prGroupOf,
  prRowStatus,
  sortPrs,
  type PrGroup,
  type PrGroupFilter,
  type PrListRow,
  type PrSort,
} from "../prsView";
import { repoShortName } from "@/components/operations/prNames";
import { PrRowItem, rowGridClass } from "./PrRowItem";

const ALL = "__all__";
const PAGE_SIZE = 50;

const GROUP_LABEL: Record<PrGroup, { label: string; title: string }> = {
  stuck: { label: "Needs someone", title: "Will not land until somebody acts" },
  held: {
    label: "Held back",
    title: "A hold, a merge rule or another change has to let it go first",
  },
  unknown: {
    label: "Unknown",
    title: "coord did not say whether these will land",
  },
  moving: { label: "Moving", title: "On its way to main, nothing to do" },
  draft: { label: "Drafts", title: "Not offered for landing" },
  landed: {
    label: "Merged, not closed",
    title: "In its base branch already; GitHub still shows it open",
  },
};
const GROUPS = Object.keys(GROUP_LABEL) as PrGroup[];

const SORTS: ReadonlyArray<{ value: PrSort; label: string }> = [
  { value: "oldest", label: "Open longest" },
  { value: "newest", label: "Opened last" },
  { value: "quiet", label: "No activity longest" },
];

const SELECT_CLASS =
  "h-8 min-w-0 max-w-full flex-1 rounded-md border border-input bg-background px-2 text-xs text-foreground sm:flex-none";

/** A chosen value keeps its option when its last row leaves the list. */
function withChosen(
  options: Array<[string, number]>,
  chosen: string
): Array<[string, number]> {
  return chosen === ALL || options.some(([value]) => value === chosen)
    ? options
    : [...options, [chosen, 0]];
}

export function PrsTable({
  prs,
  merged = false,
  readAt,
  onActed,
}: {
  prs: PrListRow[];
  /** When true (the "Recently merged" tab) show Live and Merged instead. */
  merged?: boolean;
  /** When `prs` was last read (ms), so served ages keep ageing. */
  readAt?: number | null;
  /**
   * FORCED refetch after a hold or release succeeds. Must be a forced
   * (`?refresh=1`) reload: a cached listing can keep serving the old `hold`.
   */
  onActed?: () => void;
}) {
  // `null` = nobody chose a tab, so the list follows its default.
  const [chosen, setChosen] = useState<PrGroupFilter | null>(null);
  const beforeSearch = useRef<PrGroupFilter | null>(null);
  const [query, setQuery] = useState("");
  const [repo, setRepo] = useState<string>(ALL);
  const [reason, setReason] = useState<string>(ALL);
  const [sort, setSort] = useState<PrSort>("oldest");
  const [limit, setLimit] = useState(PAGE_SIZE);
  // R5 — one row open at a time.
  const [openKey, setOpenKey] = useState<string | null>(null);

  const group: PrGroupFilter = merged
    ? "all"
    : (chosen ?? defaultPrGroup(countPrGroups(prs)));

  const view = useMemo(() => {
    const ofGroup = (p: PrListRow) => group === "all" || prGroupOf(p) === group;
    const searched = prs.filter((p) => matchesPrQuery(p, query));
    const inRepo = searched.filter((p) => repo === ALL || p.repo === repo);
    const inGroup = inRepo.filter(ofGroup);
    const rows = inGroup.filter(
      (p) => reason === ALL || prRowStatus(p).label === reason
    );
    return {
      // A tab's count is what it would list: search and repository apply.
      groups: countPrGroups(inRepo),
      total: inRepo.length,
      repos: withChosen(
        countBy(searched.filter(ofGroup), (p) => p.repo),
        repo
      ),
      reasons: withChosen(
        countBy(inGroup, (p) => prRowStatus(p).label),
        reason
      ),
      rows: merged ? rows : sortPrs(rows, sort),
    };
  }, [prs, query, repo, reason, group, sort, merged]);

  const chooseGroup = (next: PrGroupFilter | null) => {
    setChosen(next);
    setReason(ALL);
    setLimit(PAGE_SIZE);
  };
  const chooseRepo = (next: string) => {
    setRepo(next);
    setReason(ALL);
    setLimit(PAGE_SIZE);
  };
  // A search looks in every open PR, whichever tab was chosen; clearing it
  // brings that tab back.
  const search = (next: string) => {
    if (query === "" && next !== "") {
      beforeSearch.current = chosen;
      chooseGroup("all");
    } else if (query !== "" && next === "") {
      chooseGroup(beforeSearch.current);
    }
    setQuery(next);
    setLimit(PAGE_SIZE);
  };

  const visible = view.rows.slice(0, limit);
  const rest = view.rows.length - visible.length;

  return (
    <div className="space-y-2" data-testid="prs-table-wrap">
      <div className="flex flex-wrap items-center gap-2">
        {!merged && (
          <FilterTabs<PrGroupFilter>
            className="flex flex-wrap items-center gap-1"
            testIdPrefix="prs-group"
            active={group}
            onChange={(next) => {
              // A tab chosen during a search is the one to come back to.
              beforeSearch.current = next;
              chooseGroup(next);
            }}
            tabs={[
              // These two appear only when there is one, or while open.
              ...GROUPS.filter(
                (g) =>
                  (g !== "unknown" && g !== "landed") ||
                  view.groups[g] > 0 ||
                  group === g
              ).map((g) => ({
                id: g,
                ...GROUP_LABEL[g],
                count: view.groups[g],
                attention: g === "stuck" && view.groups.stuck > 0,
              })),
              { id: "all" as const, label: "All", count: view.total },
            ]}
          />
        )}
        <input
          {...NAVIGATION_ONLY_PROPS}
          type="search"
          value={query}
          onChange={(e) => search(e.target.value)}
          placeholder="Number, repository or words"
          aria-label="Search pull requests"
          className="h-8 w-full rounded-md border border-input bg-background px-2 text-xs text-foreground placeholder:text-muted-foreground sm:ml-auto sm:w-64"
          data-testid="prs-search"
        />
      </div>

      <div className="flex flex-wrap items-center gap-2">
        <FilterChips
          className="flex min-w-0 max-w-full items-center gap-1 overflow-x-auto"
          label="Repository"
          testIdPrefix="prs-repo"
          maxVisible={4}
          options={view.repos.map(([value, count]) => ({
            value,
            label: repoShortName(value),
            title: value,
            count,
          }))}
          selected={repo === ALL ? [] : [repo]}
          onToggle={(value) => chooseRepo(value === repo ? ALL : value)}
          onClear={() => chooseRepo(ALL)}
        />
        {!merged && (
          <div className="flex w-full min-w-0 items-center gap-2 sm:ml-auto sm:w-auto">
            <select
              {...NAVIGATION_ONLY_PROPS}
              aria-label="Reason"
              className={SELECT_CLASS}
              value={reason}
              onChange={(e) => {
                setReason(e.target.value);
                setLimit(PAGE_SIZE);
              }}
              data-testid="prs-filter-status"
            >
              <option value={ALL}>Any reason</option>
              {view.reasons.map(([label, n]) => (
                <option key={label} value={label}>
                  {label} ({n})
                </option>
              ))}
            </select>
            <select
              {...NAVIGATION_ONLY_PROPS}
              aria-label="Order"
              className={SELECT_CLASS}
              value={sort}
              onChange={(e) => {
                setSort(e.target.value as PrSort);
                setLimit(PAGE_SIZE);
              }}
              data-testid="prs-sort"
            >
              {SORTS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
          </div>
        )}
      </div>

      <div className="rounded-md border border-border" data-testid="prs-table">
        <div
          className={`border-b border-border py-1.5 text-xs text-muted-foreground max-xl:hidden ${rowGridClass(merged)}`}
        >
          <span>Pull request</span>
          {merged ? (
            <>
              <span>Live</span>
              <span>Merged</span>
            </>
          ) : (
            <>
              <span>Why it is not in main</span>
              <span>Open for</span>
              <span title="Last time coord saw somebody act on it on GitHub">
                Activity
              </span>
              <span />
            </>
          )}
        </div>
        {visible.length === 0 ? (
          <p className="px-3 py-6 text-center text-sm text-muted-foreground">
            No PRs match.
          </p>
        ) : (
          <ul className="divide-y divide-border">
            {visible.map((p) => {
              const key = `${p.repo}#${p.pr_number}`;
              return (
                <PrRowItem
                  key={key}
                  pr={p}
                  merged={merged}
                  expanded={openKey === key}
                  readAt={readAt}
                  onToggle={() => setOpenKey(openKey === key ? null : key)}
                  onActed={onActed}
                />
              );
            })}
          </ul>
        )}
      </div>

      {rest > 0 && (
        <div className="flex items-center justify-center gap-3 text-xs text-muted-foreground">
          <span>
            {visible.length} of {view.rows.length}
          </span>
          <Button
            {...NAVIGATION_ONLY_PROPS}
            size="sm"
            variant="outline"
            onClick={() => setLimit((n) => n + PAGE_SIZE)}
            data-testid="prs-show-more"
          >
            Show {Math.min(PAGE_SIZE, rest)} more
          </Button>
        </div>
      )}
    </div>
  );
}

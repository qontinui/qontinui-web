"use client";

/**
 * The work-unit list: what coord holds as blocked and why, the pull requests
 * it handed to an agent, what is under way without a plan — and every unit,
 * behind "All".
 *
 * Opening on "All" meant reading all of coord's record first (two minutes on
 * 2027-01-02). Each group below is a small question of its own.
 */

import { useCallback, useMemo, useState, type ReactNode } from "react";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  BackendErrorMessage,
  FilterTabs,
  HealthStrip,
  RecordList,
  RefreshButton,
  SearchBox,
  relativeTime,
} from "@/components/console";
import {
  difficultyCell,
  type DifficultyIndex,
} from "@/components/admin/coord/planDifficulty";
import type { CoordPlanRow } from "@/components/admin/coord/planStatus";
import { SpawnModal } from "@/components/admin/coord/SpawnModal";
import { planInstructions } from "@/components/admin/coord/spawnModel";
import type { SpawnTarget } from "../plans/PlanListDetail";
import {
  ALL_DEFAULTS,
  ALL_INTERVAL_MS,
  AllUnits,
  allQuery,
  nameQuery,
  type AllFilters,
} from "./AllUnits";
import { serverOrderFor } from "./planWalk";
import { UnitRow } from "./UnitRow";
import { usePlanDifficulty } from "./usePlanDifficulty";
import {
  isWhole,
  useBlockReasons,
  useNamedQuestions,
  useTally,
  useUnits,
  type BlockState,
  type QuestionState,
  type UnitsRead,
} from "./useWorkUnits";
import {
  GROUP_QUERY,
  HANDED_OVER,
  UNIT_TABS,
  describeUnitsHeadline,
  groupRows,
  handedOverPr,
  parseUnitTab,
  planUnknownCount,
  shortRepo,
  tallyOf,
  type UnitCount,
  type UnitGroup,
  type UnitTab,
  notedForYou,
} from "./workUnits";

const GROUP_SHOWN = 3;
const TAB_SHOWN = 25;

const GROUP_TEXT: Record<
  UnitGroup,
  { title: string; about: string; empty: string }
> = {
  blocked: {
    title: "Blocked",
    about:
      "Blocked in coord's record, last changed first, with the reason it holds. The Plans page goes by what the plan's text says.",
    empty: "Coord records no work as blocked.",
  },
  prs: {
    title: "Pull requests handed over",
    about:
      "These could not merge, so coord asked an agent to split or close each one. Latest first.",
    empty: "No pull request is handed over.",
  },
  noplan: {
    title: "In progress, no plan",
    about: "Under way with no plan document, so not on the Plans page.",
    empty: "All work in progress has a plan.",
  },
};

function writeUrl(tab: UnitTab, q: string) {
  const url = new URL(window.location.href);
  if (tab === "overview") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  if (q === "") url.searchParams.delete("q");
  else url.searchParams.set("q", q);
  // `null`: Next then reads the new address, and `useSearchParams` follows it.
  window.history.replaceState(null, "", url);
}

function Group({
  group,
  rows,
  read,
  count,
  whole,
  reasons,
  questionOf,
  difficulty,
  onSeeAll,
  onStart,
}: {
  group: UnitGroup;
  rows: CoordPlanRow[];
  read: UnitsRead;
  count: UnitCount;
  /** The whole group (its own tab), or its first rows with "See all". */
  whole: boolean;
  reasons: ReadonlyMap<string, BlockState>;
  questionOf: (id: string) => QuestionState;
  difficulty: DifficultyIndex;
  onSeeAll: () => void;
  onStart: (target: SpawnTarget) => void;
}) {
  const text = GROUP_TEXT[group];
  const reading = read.outcome === null && read.failure === null;
  const seeAll =
    count.n !== null ? `See all ${count.n}${count.floor ? "+" : ""}` : null;
  const planUnknown = group === "noplan" ? planUnknownCount(read.rows) : 0;
  return (
    <section
      className="space-y-2"
      data-testid={`coord-work-units-group-${group}`}
    >
      {!whole && (
        <div className="flex items-baseline justify-between gap-3">
          <h2 className="text-sm font-semibold">{text.title}</h2>
          {seeAll !== null && (count.n ?? 0) > GROUP_SHOWN && (
            <Button
              type="button"
              variant="link"
              size="sm"
              className="h-auto p-0"
              onClick={onSeeAll}
              aria-label={`${seeAll}: ${text.title}`}
            >
              {seeAll}
            </Button>
          )}
        </div>
      )}
      {whole && <p className="text-sm text-muted-foreground">{text.about}</p>}
      {read.refreshFailed && (
        <p
          className="text-sm text-destructive"
          data-testid={
            group === "blocked" ? "coord-work-units-error" : undefined
          }
        >
          {read.outcome !== null
            ? "The last refresh failed. This may be out of date."
            : "This could not be read."}{" "}
          {read.failure && <BackendErrorMessage error={read.failure} />}
        </p>
      )}
      <RecordList
        items={rows}
        itemKey={(r) => r.slug}
        // Rows are shown as they come; "none" waits for the end of the read.
        loaded={!reading || rows.length > 0}
        skeletonRows={whole ? 6 : GROUP_SHOWN}
        empty={
          read.failure !== null && read.outcome === null ? (
            <span />
          ) : (
            <p className="text-sm text-muted-foreground">
              {!isWhole(read.outcome)
                ? "None in the part of the list that was read."
                : read.refreshFailed
                  ? "None at the last good read."
                  : planUnknown > 0
                    ? "None found."
                    : text.empty}
            </p>
          )
        }
        renderRow={(row, ctx) => (
          <UnitRow
            row={row}
            group={group}
            block={reasons.get(row.slug)}
            questionOf={questionOf}
            difficulty={difficultyCell(difficulty, row.slug)}
            expanded={ctx.expanded}
            onToggle={ctx.onToggle}
            onStart={onStart}
          />
        )}
      />
      {reading && read.rows.length > 0 && (
        <p className="text-xs text-muted-foreground" role="status">
          {read.rows.length} read so far, more to come.
        </p>
      )}
      {read.outcome?.kind === "partial" && (
        <p className="text-xs text-amber-200">
          Coord&apos;s list could not be read to its end. Some may be missing.
        </p>
      )}
      {!reading && planUnknown > 0 && (
        <p className="text-xs text-muted-foreground">
          For {planUnknown} more in progress it is not known whether a plan
          exists.
        </p>
      )}
    </section>
  );
}

export function WorkUnitsView({
  tab,
  q,
  about,
}: {
  tab: UnitTab;
  q: string;
  /** What this page is for, under the groups. */
  about: ReactNode;
}) {
  const [filters, setFilters] = useState<AllFilters>(ALL_DEFAULTS);
  const [repo, setRepo] = useState("any");
  const [shown, setShown] = useState({ tab, n: TAB_SHOWN });
  const [spawning, setSpawning] = useState<SpawnTarget | null>(null);
  const tabShown = shown.tab === tab ? shown.n : TAB_SHOWN;
  // Choosing a tab drops a search that was typed but not yet applied.
  const [chosen, setChosen] = useState(0);

  const overview = tab === "overview";
  const { tally, refresh: refreshTally } = useTally();
  const blocked = useUnits({
    query: GROUP_QUERY.blocked,
    intervalMs: 60_000,
  });
  const prs = useUnits({
    query: GROUP_QUERY.prs,
    intervalMs: 120_000,
  });
  const noplan = useUnits({
    query: GROUP_QUERY.noplan,
    intervalMs: 120_000,
  });
  const order = serverOrderFor(filters.sort);
  const all = useUnits({
    query: allQuery(filters),
    order,
    intervalMs: ALL_INTERVAL_MS[order],
    enabled: tab === "all",
  });
  const asked = nameQuery(q);
  const named = useUnits({
    query: asked,
    intervalMs: ALL_INTERVAL_MS.authored_desc,
    enabled: asked !== "",
    // The whole list is being read beside it: a broad name ("2026-1") must not
    // walk thousands of units a second time.
    maxPages: 1,
  });
  const { index: difficulty, refresh: refreshDifficulty } = usePlanDifficulty();

  // Read on every tab: their counts are on all of them.
  const reads = { blocked, prs, noplan };
  const groups: Record<UnitGroup, CoordPlanRow[]> = {
    blocked: useMemo(() => groupRows("blocked", blocked.rows), [blocked.rows]),
    prs: useMemo(() => groupRows("prs", prs.rows), [prs.rows]),
    noplan: useMemo(() => groupRows("noplan", noplan.rows), [noplan.rows]),
  };

  /** A finished read counts its rows; before that, coord's own count. */
  const countOf = (group: UnitGroup): UnitCount => {
    const { outcome, refreshFailed } = reads[group];
    const told =
      group === "noplan"
        ? null
        : tallyOf(tally, group === "blocked" ? "blocked" : HANDED_OVER);
    // An old read must not outrank a count that is newer than it.
    if (isWhole(outcome) && (!refreshFailed || told === null)) {
      return {
        n: groups[group].length,
        floor: group === "noplan" && planUnknownCount(noplan.rows) > 0,
      };
    }
    if (told !== null) return { n: told, floor: false };
    return outcome !== null
      ? { n: groups[group].length, floor: true }
      : { n: null, floor: false };
  };
  const counts = {
    blocked: countOf("blocked"),
    prs: countOf("prs"),
    noplan: countOf("noplan"),
  };

  const repos = useMemo(() => {
    const found = new Map<string, number>();
    for (const row of groups.prs) {
      const name = handedOverPr(row)?.repo;
      if (name) found.set(name, (found.get(name) ?? 0) + 1);
    }
    return [...found].sort((a, b) => b[1] - a[1]);
  }, [groups.prs]);
  // The last pull request of the chosen repository can be gone by now.
  const repoShown = repos.some(([name]) => name === repo) ? repo : "any";
  const rowsOf = (group: UnitGroup) =>
    group === "prs" && tab === "prs" && repoShown !== "any"
      ? groups.prs.filter((r) => handedOverPr(r)?.repo === repoShown)
      : groups[group];

  // All of them, the ones on screen first: the line on top says how many wait
  // for the operator.
  const reasons = useBlockReasons(groups.blocked, blocked.readAt);
  const asking = [...reasons.values()].flatMap((r) =>
    typeof r === "object" && r.question !== null ? [r.question] : []
  );
  // Counted apart: nothing here can tell whether an approval is still owed.
  const noted = notedForYou(
    [...reasons.values()].flatMap((r) => (typeof r === "object" ? [r] : []))
  );
  const reasonsRead = reasons.size === groups.blocked.length;
  const questionOf = useNamedQuestions(
    reasonsRead ? asking : [],
    blocked.readAt
  );
  const questionStates = asking.map((id) => questionOf(id).state);
  const yours = questionStates.filter((state) => state === "open").length;
  const yoursUnread =
    [...reasons.values()].includes("failed") ||
    questionStates.includes("unknown");
  const yoursFloor =
    !reasonsRead || yoursUnread || questionStates.includes("reading");

  const onTab = (next: UnitTab) => {
    setChosen((was) => was + 1);
    writeUrl(next, next === "all" ? q : "");
  };
  // Only "All" can be searched: a search goes there.
  const onSearch = useCallback(
    (next: string) => writeUrl(next === "" ? tab : "all", next),
    [tab]
  );

  const refresh = () =>
    Promise.all([
      refreshTally(),
      refreshDifficulty(),
      blocked.refresh(),
      prs.refresh(),
      noplan.refresh(),
      ...(tab === "all" ? [all.refresh()] : []),
      ...(asked !== "" ? [named.refresh()] : []),
    ]);

  const headline = describeUnitsHeadline({
    ...counts,
    yours: {
      n: yours,
      floor: yoursFloor,
    },
    pending:
      tally.state === "pending" ||
      (tally.state === "failed" &&
        blocked.outcome === null &&
        blocked.failure === null),
    stale: [blocked, prs, noplan].some(
      (r) => r.refreshFailed && r.outcome !== null
    ),
  });
  const { readAt } = blocked;
  const detail = [
    yours === 0 && yoursUnread
      ? "whether any waits for your answer could not be read"
      : null,
    ...noted,
    headline.detail,
    readAt !== null
      ? `read ${relativeTime(new Date(readAt).toISOString())}`
      : null,
  ]
    .filter(Boolean)
    .join(" · ");

  const tabs = UNIT_TABS.map((t) => {
    if (t.id === "overview") return t;
    const c =
      t.id === "all"
        ? { n: tallyOf(tally, "any"), floor: false }
        : counts[t.id];
    return { ...t, count: c.n, countIsFloor: c.floor };
  });

  const group = (id: UnitGroup, whole: boolean) => (
    <Group
      key={id}
      group={id}
      rows={rowsOf(id).slice(0, whole ? tabShown : GROUP_SHOWN)}
      read={reads[id]}
      count={counts[id]}
      whole={whole}
      reasons={reasons}
      questionOf={questionOf}
      difficulty={difficulty}
      onSeeAll={() => onTab(id)}
      onStart={setSpawning}
    />
  );
  const more =
    tab === "overview" || tab === "all" ? 0 : rowsOf(tab).length - tabShown;

  return (
    <div className="space-y-4 p-3 sm:p-6" data-testid="coord-work-units-page">
      <HealthStrip
        level={headline.level}
        headline={headline.headline}
        detail={detail || undefined}
        data-testid="coord-work-units-health"
      />

      <div className="flex items-center gap-2">
        <SearchBox
          key={chosen}
          applied={q}
          onSearch={onSearch}
          placeholder="Search all by title or name"
          label="Search work units"
          data-testid="coord-work-units-search"
        />
        <RefreshButton
          onRefresh={refresh}
          label="Refresh work units"
          title={
            tab === "all"
              ? `Reads the list again. It also does so by itself every ${ALL_INTERVAL_MS[order] / 60_000} min.`
              : "Reads what is shown again. It also does so by itself every 1 to 2 min."
          }
          // A press answered for another question must not keep this one busy.
          key={`${tab}:${allQuery(filters)}:${order}`}
          data-testid="coord-work-units-refresh"
        />
      </div>
      <div className="sm:hidden">
        <TabSelect tabs={tabs} tab={tab} onTab={onTab} />
      </div>
      <FilterTabs
        tabs={tabs}
        active={tab}
        onChange={onTab}
        testIdPrefix="coord-work-units-tab"
        className="hidden flex-wrap items-center gap-1.5 sm:flex [&_[data-testid=coord-work-units-tab-overview]>span]:hidden"
      />

      {overview && (
        <div className="space-y-5">
          {(["blocked", "prs", "noplan"] as const).map((id) =>
            group(id, false)
          )}
          {about}
        </div>
      )}

      {tab === "prs" && repos.length > 1 && (
        <Select value={repoShown} onValueChange={setRepo}>
          <SelectTrigger
            className="w-full sm:w-[280px]"
            aria-label="Repository"
            data-testid="coord-work-units-repo-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            <SelectItem value="any">
              All repositories ({groups.prs.length})
            </SelectItem>
            {repos.map(([name, count]) => (
              <SelectItem key={name} value={name}>
                {shortRepo(name)} ({count})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      )}
      {tab !== "overview" && tab !== "all" && group(tab, true)}
      {more > 0 && (
        <Button
          type="button"
          variant="outline"
          size="sm"
          onClick={() => setShown({ tab, n: tabShown + TAB_SHOWN })}
          data-testid="coord-work-units-more"
        >
          Show {Math.min(TAB_SHOWN, more)} more
        </Button>
      )}

      {tab === "all" && (
        <AllUnits
          read={all}
          named={named}
          tally={tally}
          q={q}
          filters={filters}
          onFilters={setFilters}
          difficulty={difficulty}
          onStart={setSpawning}
        />
      )}

      {spawning !== null && (
        <SpawnModal
          open
          onClose={() => setSpawning(null)}
          planSlug={spawning.planSlug}
          workUnit={spawning.workUnit}
          instructions={planInstructions({
            slug: spawning.planSlug,
            title: spawning.workUnit.title,
            status: spawning.workUnit.status,
          })}
        />
      )}
    </div>
  );
}

function TabSelect({
  tabs,
  tab,
  onTab,
}: {
  tabs: readonly {
    id: UnitTab;
    label: string;
    count?: number | null;
    countIsFloor?: boolean;
  }[];
  tab: UnitTab;
  onTab: (tab: UnitTab) => void;
}) {
  return (
    <Select value={tab} onValueChange={(v) => onTab(parseUnitTab(v))}>
      <SelectTrigger
        className="w-full"
        aria-label="Which work units"
        data-testid="coord-work-units-tab-select"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent>
        {tabs.map((t) => (
          <SelectItem key={t.id} value={t.id}>
            {t.label}
            {t.id !== "overview" &&
              ` (${t.count ?? "–"}${t.countIsFloor ? "+" : ""})`}
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

"use client";

/**
 * The plan list: what is being worked on, what is blocked,
 * what is new — and any plan, found, read and started from here.
 *
 * `planList.ts` says which store answers which tab. The three-way record
 * comparison this page used to open on is `RecordCheckView.tsx`.
 */

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { ChevronLeft, ChevronRight } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  FilterTabs,
  HealthStrip,
  RecordList,
  RecordRow,
  RefreshButton,
  StatusBadge,
  relativeTime,
  type RecordListProps,
} from "@/components/console";
import {
  describeBoundedWindow,
  useCursorPager,
} from "@/components/admin/coord/cursorPager";
import {
  difficultyCell,
  type DifficultyIndex,
} from "@/components/admin/coord/planDifficulty";
import {
  PLAN_STATUS_PALETTE,
  derivePlanStatus,
  describePlanStatus,
  PLAN_IDENTITY_ABSENT,
  planIdentity,
} from "@/components/admin/coord/planStatus";
import { SpawnModal } from "@/components/admin/coord/SpawnModal";
import { planInstructions } from "@/components/admin/coord/spawnModel";
import { usePlanDifficulty } from "../work-units/usePlanDifficulty";
import { PlanListDetail, type SpawnTarget } from "./PlanListDetail";
import type { ArtifactDocumentActions } from "./PlanRowDetail";
import { PlanSearchBox } from "./PlanSearchBox";
import { ThroughputPanel } from "./ThroughputPanel";
import {
  PLAN_TABS,
  countWork,
  describeWorkHeadline,
  isSessionTab,
  itemOfArtifact,
  libraryIsStale,
  parsePageTab,
  sessionLabel,
  sessionTabItems,
  type PlanListItem,
  type PlanPageTab,
  type PlanTab,
} from "./planList";
import { DEFAULT_THROUGHPUT_DAYS } from "./throughput";
import { useArtifactDocument } from "./useArtifactDocument";
import { useLibraryPage, useLiveWork, useTabTotals } from "./usePlanList";
import { useThroughput } from "./useThroughput";

const PAGE_SIZE = 50;

/** Starting instructions: the plan, and what its status says to look at first. */
function startInstructions({ planSlug, workUnit }: SpawnTarget): string {
  const { title, status } = workUnit;
  const first =
    status === "in_progress"
      ? "This plan is marked in progress. Find out first what is already built, and whether another session works on it."
      : status === "blocked"
        ? "This plan is marked blocked. Read why first, and check whether that still holds."
        : status === "draft"
          ? "This plan is a draft that nobody is recorded to have checked. Check it against the current code before you build."
          : null;
  return [
    planInstructions({ slug: planSlug, title, status }),
    ...(first === null ? [] : ["", first]),
  ].join("\n");
}

/** How many plans each group on the first screen names before "See all". */
const GROUP_SHOWN = 3;

function PlanListRow({
  item,
  expanded,
  onToggle,
  difficulty,
  actions,
  onStart,
}: {
  item: PlanListItem;
  expanded: boolean;
  onToggle: () => void;
  difficulty: DifficultyIndex;
  actions: ArtifactDocumentActions;
  onStart: (target: SpawnTarget) => void;
}) {
  const session = sessionLabel(item.work);
  const note =
    session ??
    (item.work.kind === "no_session"
      ? "No session reported"
      : item.work.kind === "unknown" && item.status === "in_progress"
        ? "Sessions not read"
        : null);
  const day = planIdentity(item.slug, item.authoredAt);
  const written =
    day === PLAN_IDENTITY_ABSENT ? "date unknown" : `written ${day}`;
  return (
    <RecordRow
      data-testid="coord-plan-row"
      label={
        <>
          <span
            className="@max-[45rem]/record-row:line-clamp-2 @max-[45rem]/record-row:whitespace-normal"
            title={item.title}
          >
            {item.title}
          </span>
          <span className="block truncate text-xs text-muted-foreground @min-[45rem]/record-row:hidden">
            {note ? `${written} · ${note}` : written}
          </span>
        </>
      }
      status={
        <>
          {note && (
            <Badge
              variant="outline"
              className={`hidden max-w-[16rem] text-[11px] @min-[45rem]/record-row:inline-flex ${session ? "text-foreground" : "text-muted-foreground"}`}
              title={session ? `Session: ${session}` : note}
              data-testid="coord-plan-row-session"
            >
              <span className="truncate">{note}</span>
            </Badge>
          )}
          {item.documentStatus !== null && (
            <span className="hidden shrink-0 text-xs text-muted-foreground @min-[53rem]/record-row:inline">
              document says {describePlanStatus(item.documentStatus).label}
            </span>
          )}
          <StatusBadge
            status={derivePlanStatus({ status: item.status ?? undefined })}
            palette={PLAN_STATUS_PALETTE}
          />
        </>
      }
      time={
        <span className="hidden shrink-0 text-xs tabular-nums text-muted-foreground @min-[45rem]/record-row:inline">
          {written}
        </span>
      }
      expanded={expanded}
      onToggle={onToggle}
    >
      <PlanListDetail
        item={item}
        difficulty={difficultyCell(difficulty, item.slug)}
        actions={actions}
        onStart={onStart}
      />
    </RecordRow>
  );
}

function PlanGroup({
  title,
  items,
  total,
  totalIsFloor = false,
  loaded,
  stale,
  empty,
  onSeeAll,
  renderRow,
  testId,
}: {
  title: string;
  items: PlanListItem[];
  total: number | null;
  totalIsFloor?: boolean;
  loaded: boolean;
  /** The last refresh failed; what is shown is the good read before it. */
  stale: boolean;
  empty: string;
  onSeeAll: () => void;
  renderRow: RecordListProps<PlanListItem>["renderRow"];
  testId: string;
}) {
  const seeAll = `See all ${total}${totalIsFloor ? "+" : ""}`;
  return (
    <section className="space-y-2" data-testid={testId}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="text-sm font-semibold">{title}</h2>
        {total !== null && total > GROUP_SHOWN && (
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={onSeeAll}
            aria-label={`${seeAll}: ${title}`}
          >
            {seeAll}
          </Button>
        )}
      </div>
      {stale && (
        <p className="text-sm text-destructive">
          The last refresh failed. This may be out of date.
        </p>
      )}
      <RecordList
        items={items.slice(0, GROUP_SHOWN)}
        itemKey={(item) => item.key}
        loaded={loaded}
        skeletonRows={GROUP_SHOWN}
        empty={
          <p className="text-sm text-muted-foreground">
            {stale && !totalIsFloor ? "None at the last good read." : empty}
          </p>
        }
        renderRow={renderRow}
      />
    </section>
  );
}

/**
 * The address holds the tab and the search, so a reload, a link and the menu's
 * own "Plans" link all mean what they say.
 */
function writeUrl(tab: PlanPageTab, q: string) {
  const url = new URL(window.location.href);
  if (tab === "overview") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  if (q === "") url.searchParams.delete("q");
  else url.searchParams.set("q", q);
  // `null`, not the current state: Next then reads the new address itself, and
  // `useSearchParams` follows it.
  window.history.replaceState(null, "", url);
}

export function PlanListView({
  tab: pageTab,
  q,
}: {
  tab: PlanPageTab;
  q: string;
}) {
  /** The first screen answers "what is moving, what is stuck" before "new". */
  const overview = pageTab === "overview";
  const tab: PlanTab = pageTab === "overview" ? "all" : pageTab;
  // Choosing a tab drops a search that was typed but not yet applied.
  const [chosen, setChosen] = useState(0);
  /** The plan the "start a session" form is open for. Held here, not in the
   *  row: a refresh may move or drop the row while the form is being filled. */
  const [spawning, setSpawning] = useState<SpawnTarget | null>(null);
  const [days, setDays] = useState(DEFAULT_THROUGHPUT_DAYS);
  const pager = useCursorPager();
  const { reset } = pager;

  // A new tab or search starts at its first page.
  const question = `${pageTab}:${q}`;
  const [asked, setAsked] = useState(question);
  if (asked !== question) {
    setAsked(question);
    reset();
  }

  const { live, refresh: refreshLive } = useLiveWork();
  const { totals, refresh: refreshTotals } = useTabTotals();
  const sessionTab = isSessionTab(tab);
  const page = useLibraryPage({
    tab: sessionTab ? null : tab,
    q,
    cursor: pager.cursor,
    limit: overview ? GROUP_SHOWN : PAGE_SIZE,
  });
  const blockedPage = useLibraryPage({
    tab: overview ? "blocked" : null,
    q: "",
    cursor: null,
    limit: GROUP_SHOWN,
  });
  const { index: difficulty, refresh: refreshDifficulty } = usePlanDifficulty();
  const throughput = useThroughput(days);
  const refreshPage = page.refresh;
  const refreshBlocked = blockedPage.refresh;
  const actions = useArtifactDocument(
    useCallback(
      () => Promise.all([refreshPage(), refreshBlocked()]),
      [refreshPage, refreshBlocked]
    )
  );

  const refresh = () =>
    Promise.all([
      page.refresh(),
      blockedPage.refresh(),
      refreshLive(),
      refreshTotals(),
      refreshDifficulty(),
      throughput.refresh(),
    ]);

  const onTab = (next: PlanPageTab) => {
    setChosen((was) => was + 1);
    writeUrl(next, next === "overview" ? "" : q);
  };
  // The groups show a few plans each: a search needs a whole list.
  const onSearch = useCallback(
    (next: string) =>
      writeUrl(pageTab === "overview" && next !== "" ? "all" : pageTab, next),
    [pageTab]
  );

  const items = useMemo(
    () =>
      isSessionTab(tab)
        ? sessionTabItems(live, tab, q)
        : (page.data?.items ?? []).map((a) => itemOfArtifact(a, live)),
    [tab, live, q, page.data]
  );
  const working = useMemo(() => sessionTabItems(live, "working"), [live]);
  const blocked = useMemo(
    () => (blockedPage.data?.items ?? []).map((a) => itemOfArtifact(a, live)),
    [blockedPage.data, live]
  );
  const counts = live.state === "loaded" ? countWork(live.work) : null;
  const liveStale = live.state === "loaded" && live.refreshFailed;
  const tabCount = (id: PlanTab): number | null => {
    if (!isSessionTab(id)) return totals[id] ?? null;
    if (counts === null || counts.unread) return null;
    return id === "working" ? counts.working : counts.noSession;
  };
  const listTabs = PLAN_TABS.map((t) => ({
    ...t,
    count: tabCount(t.id),
    countIsFloor: isSessionTab(t.id) && (counts?.floor ?? false),
    countNote:
      isSessionTab(t.id) && liveStale
        ? "from the last good read; the refresh since then failed"
        : q !== ""
          ? "counts every plan, not only what the search matches"
          : null,
  }));

  const tabs = [
    {
      id: "overview" as const,
      label: "Overview",
      title: "A few plans of each group.",
    },
    ...listTabs,
  ];

  const tabNote = listTabs.find((t) => t.id === pageTab)?.countNote ?? null;

  const headline = describeWorkHeadline(live, {
    // The group on the overview polls; the totals do not.
    blocked: !overview
      ? totals.blocked
      : blockedPage.failed
        ? null
        : blockedPage.data?.total,
    failed: !sessionTab && page.failed,
  });
  const failed = sessionTab
    ? live.state === "failed" || liveStale
    : page.failed;
  /** Is there an earlier good read on screen behind a failed refresh? */
  const held = sessionTab ? liveStale : page.data !== null;
  const unreadSessions = sessionTab ? (counts?.unknown ?? 0) : 0;
  const emptyText =
    unreadSessions > 0
      ? `None found. Plans whose sessions were not read: ${unreadSessions}.`
      : sessionTab && counts?.floor
        ? "None found in the part of the list that was read."
        : failed
          ? "None at the last good read."
          : q === ""
            ? "No plans here."
            : `No plan here matches “${q}”.`;
  const loaded = sessionTab
    ? live.state !== "pending"
    : page.data !== null || page.failed;
  const window =
    !sessionTab && page.data
      ? describeBoundedWindow(page.data, pager.start)
      : null;
  const stale = libraryIsStale(
    page.data?.corpus_health?.newest_updated_at,
    Date.now()
  );
  const renderRow = (
    item: PlanListItem,
    ctx: { expanded: boolean; onToggle: () => void }
  ) => (
    <PlanListRow
      item={item}
      expanded={ctx.expanded}
      onToggle={ctx.onToggle}
      difficulty={difficulty}
      actions={actions}
      onStart={setSpawning}
    />
  );

  return (
    <div className="space-y-4 p-3 sm:p-6" data-testid="coord-plans-page">
      <HealthStrip
        level={headline.level}
        headline={headline.headline}
        detail={
          live.state === "loaded"
            ? `${headline.detail} · read ${relativeTime(new Date(live.readAt).toISOString())}`
            : headline.detail
        }
        data-testid="coord-plans-work"
      />

      <div className="flex items-center gap-2">
        <PlanSearchBox key={chosen} applied={q} onSearch={onSearch} />
        <RefreshButton
          onRefresh={refresh}
          label="Refresh plans"
          title="Reads the plans, the sessions and the counts again. The list also refreshes every 30 seconds, the sessions every minute."
          data-testid="coord-plans-refresh"
        />
      </div>

      <FilterTabs
        tabs={tabs}
        active={pageTab}
        onChange={onTab}
        testIdPrefix="coord-plans-tab"
        className="hidden flex-wrap items-center gap-1.5 sm:flex [&_[data-testid=coord-plans-tab-overview]>span]:hidden"
      />
      <div className="sm:hidden">
        <Select
          value={pageTab}
          onValueChange={(v) => onTab(parsePageTab(v, ""))}
        >
          <SelectTrigger
            className="w-full"
            aria-label="Which plans"
            data-testid="coord-plans-tab-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {tabs.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.label}
                {"count" in t &&
                  ` (${t.count ?? "–"}${t.countIsFloor && t.count !== null ? "+" : ""}${t.countNote && t.count !== null ? "*" : ""})`}
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
        {tabNote && (
          <p className="mt-1 text-xs text-muted-foreground">* {tabNote}</p>
        )}
      </div>

      {overview && live.state !== "failed" && (
        <PlanGroup
          title="Session working"
          items={working}
          total={counts?.working ?? null}
          totalIsFloor={counts?.floor ?? false}
          loaded={live.state !== "pending"}
          stale={liveStale}
          empty={
            counts?.floor
              ? "None found in the part of the list that was read."
              : "No session has reported working on a plan."
          }
          onSeeAll={() => onTab("working")}
          renderRow={renderRow}
          testId="coord-plans-working"
        />
      )}
      {overview && (
        <PlanGroup
          title="Blocked"
          items={blocked}
          total={blockedPage.data?.total ?? null}
          loaded={blockedPage.data !== null || blockedPage.failed}
          stale={blockedPage.failed && blockedPage.data !== null}
          empty={
            blockedPage.failed
              ? "The blocked plans could not be read. Press refresh."
              : "No plan's document says blocked."
          }
          onSeeAll={() => onTab("blocked")}
          renderRow={renderRow}
          testId="coord-plans-blocked"
        />
      )}

      <section className="space-y-2" data-testid="coord-plans-list">
        {overview && (
          <div className="flex items-baseline justify-between gap-3">
            <h2 className="text-sm font-semibold">Most recently added</h2>
            {(totals.all ?? 0) > GROUP_SHOWN && (
              <Button
                type="button"
                variant="link"
                size="sm"
                className="h-auto p-0"
                onClick={() => onTab("all")}
                aria-label={`See all ${totals.all}: every plan`}
              >
                See all {totals.all}
              </Button>
            )}
          </div>
        )}
        {stale && (
          <p
            className="text-sm text-amber-200"
            data-testid="coord-plans-library-stale"
          >
            Nothing in the library has changed since{" "}
            {relativeTime(page.data?.corpus_health.newest_updated_at)}. Newer
            plans may be missing here.
          </p>
        )}
        {failed && loaded && (
          <p
            className="text-sm text-destructive"
            data-testid="coord-plans-failed"
          >
            {held
              ? "The last refresh failed. This list may be out of date."
              : "The plans could not be read. Press refresh."}
          </p>
        )}
        <RecordList
          // A new tab, search or page is a new list: nothing stays open.
          key={`${pageTab}:${q}:${pager.pageIndex}`}
          items={items}
          itemKey={(item) => item.key}
          loaded={loaded}
          skeletonRows={overview ? GROUP_SHOWN : 8}
          empty={
            failed && !held ? (
              <span />
            ) : (
              <p
                className="text-sm text-muted-foreground"
                data-testid="coord-plans-empty"
              >
                {emptyText}
              </p>
            )
          }
          renderRow={renderRow}
        />
        {!overview && window && (window.hasMore || pager.canPrev) && (
          <div className="flex items-center justify-between gap-2">
            <p
              className="text-xs text-muted-foreground"
              data-testid="coord-plans-window"
            >
              {window.start + 1}–{window.start + window.shown}
              {window.populationTotal !== null &&
                ` of ${window.populationTotal}`}
            </p>
            <div className="flex gap-2">
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!pager.canPrev}
                onClick={pager.prev}
                data-testid="coord-plans-prev"
              >
                <ChevronLeft className="size-3.5" aria-hidden />
                Newer
              </Button>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={!window.hasMore}
                onClick={() =>
                  window.nextCursor !== null &&
                  pager.next(window.nextCursor, window.shown)
                }
                data-testid="coord-plans-next"
              >
                Older
                <ChevronRight className="size-3.5" aria-hidden />
              </Button>
            </div>
          </div>
        )}
      </section>

      <ThroughputPanel
        reading={throughput.reading}
        days={days}
        onDaysChange={setDays}
        refreshFailure={throughput.refreshFailure}
        defaultOpen={false}
      />

      <p className="text-xs text-muted-foreground">
        Plans that have no document are not in this list: see{" "}
        <Link className="underline" href="/admin/coord/work-units">
          Work Units
        </Link>
        . Rarely needed:{" "}
        <Link className="underline" href="/admin/coord/plans?view=records">
          check plan status against coord
        </Link>
        ,{" "}
        <Link className="underline" href="/admin/coord/plan-library/artifacts">
          other kinds of documents
        </Link>
        .
      </p>

      {spawning !== null && (
        <SpawnModal
          open
          onClose={() => setSpawning(null)}
          planSlug={spawning.planSlug}
          workUnit={spawning.workUnit}
          instructions={startInstructions(spawning)}
        />
      )}
    </div>
  );
}

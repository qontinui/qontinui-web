"use client";

/**
 * /admin/coord/topics — the themes the fleet works on, which of them are held
 * up, and by what.
 *
 * A topic groups the subprojects that serve one goal; coord rolls its state up
 * from theirs (plan
 * `2026-11-16-subproject-topics-agents-and-coord-group-subprojects-into-topics-without-the-operator`
 * D7, D9). The first screen shows a few topics of each state, most pressing
 * first, and one topic for each subproject that holds topics up, because one
 * subproject is often behind twenty of them. A tab or a search lists them all.
 *
 * A read that never answered is unknown with its reason, never an empty list;
 * a list coord cut short gives counts that are floors (`500+`).
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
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
  NAVIGATION_ONLY_PROPS,
  RecordList,
  RecordRow,
  RefreshButton,
  SearchBox,
  RowTime,
  StatusBadge,
  relativeTime,
  type HealthStripLevel,
  type RecordListProps,
} from "@/components/console";
import {
  TOPIC_HEADLINE_PALETTE,
  TOPIC_TABS,
  TOPIC_TAB_LABEL,
  countText,
  deriveTopicStatus,
  describeEmptyTopics,
  inTopicTab,
  topicReadFailureWords,
  topicTabCounts,
  topicTabOf,
  workingTitle,
  type TopicTab,
} from "@/components/admin/coord/topics/topicStatus";
import type { TopicSummary } from "@/lib/api/operations/coordTopics";
import { TopicRowDetail } from "./TopicRowDetail";
import {
  blockerKey,
  blockerReach,
  isUnconfirmed,
  matchesTopic,
  needsYouBlockers,
  oldestCheck,
  onePerBlocker,
  readableTitle,
  sortTopics,
  topicReason,
} from "./topicList";
import { useTopicsList } from "./_hooks/useTopicsList";

/** Topics of one state on the first screen, before "See all". */
const GROUP_SHOWN = 3;
/** Rows a tab or a search shows at once. */
const PAGE_SIZE = 25;

const GROUPS = TOPIC_TABS.filter((t) => t !== "all");

/** The address holds the tab and the search, so a reload and a link keep them. */
function writeUrl(tab: TopicTab, q: string) {
  const url = new URL(window.location.href);
  if (tab === "all") url.searchParams.delete("tab");
  else url.searchParams.set("tab", tab);
  if (q === "") url.searchParams.delete("q");
  else url.searchParams.set("q", q);
  // `null`, not the current state: Next then reads the new address itself, and
  // `useSearchParams` follows it.
  window.history.replaceState(null, "", url);
}

export default function CoordTopicsPage() {
  const searchParams = useSearchParams();
  const tab = topicTabOf(searchParams?.get("tab"));
  const q = searchParams?.get("q") ?? "";
  const state = useTopicsList();
  /** coord answered, but says its topic tables are not ready: every count
   *  and "none" it implies is unknown, not zero. */
  const notReady = state.list?.tables_ready === false;
  const served = state.list?.topics ?? null;
  const floor = state.list?.truncated === true;

  const [openKey, setOpenKey] = useState<string | null>(null);
  const [limit, setLimit] = useState(PAGE_SIZE);
  const question = `${tab}:${q}`;
  const [asked, setAsked] = useState(question);
  if (asked !== question) {
    setAsked(question);
    setLimit(PAGE_SIZE);
    setOpenKey(null);
  }

  const reach = useMemo(() => blockerReach(served ?? []), [served]);
  const topics = useMemo(
    () => sortTopics(served ?? [], reach),
    [served, reach]
  );
  const counts = useMemo(
    () => topicTabCounts(notReady ? null : served),
    [notReady, served]
  );
  const inView = useMemo(
    () => topics.filter((t) => inTopicTab(t, tab)),
    [topics, tab]
  );
  const found = useMemo(() => {
    const needle = q.toLowerCase();
    return needle === ""
      ? inView
      : inView.filter((t) => matchesTopic(t, needle));
  }, [inView, q]);

  const onTab = (next: TopicTab) => writeUrl(next, q);
  const onSearch = useCallback((next: string) => writeUrl(tab, next), [tab]);

  /** The row to put the focus on once it is there: the button that was pressed
   *  is gone by then, and the focus with it. */
  const listRef = useRef<HTMLElement>(null);
  const focusRow = useRef<number | null>(null);
  useEffect(() => {
    if (focusRow.current === null) return;
    const rows =
      listRef.current?.querySelectorAll<HTMLElement>("[data-console-row]");
    const row = rows?.[focusRow.current];
    if (!row) return;
    focusRow.current = null;
    row.focus();
  });

  const countNote = state.stale
    ? "from the last good read; the refresh since then failed"
    : q !== ""
      ? "counts every topic, not only what the search matches"
      : null;
  const tabs = TOPIC_TABS.map((t) => ({
    id: t,
    label: TOPIC_TAB_LABEL[t],
    count: counts[t],
    countIsFloor: floor,
    countNote,
    attention: (t === "needs_you" || t === "stalled") && (counts[t] ?? 0) > 0,
    testId: `coord-topics-tab-${t}`,
  }));

  const loaded = state.loaded || state.failure !== null;
  const overview = tab === "all" && q === "" && topics.length > 0;
  const health = deriveHealth({
    counts,
    floor,
    failed: state.failure !== null,
    loaded: state.loaded,
    notReady,
  });

  const list: RecordListProps<TopicSummary>["renderRow"] = (t, ctx) => (
    <TopicRow t={t} held={heldWith(t, reach)} {...ctx} />
  );
  const expansion = {
    expandedKey: openKey,
    onExpandedKeyChange: setOpenKey,
  };

  return (
    <div
      className="space-y-4 p-3 sm:p-6"
      data-testid="coord-topics-page"
      data-ui-bridge-id="coord-topics"
    >
      <HealthStrip
        level={health.level}
        headline={health.headline}
        detail={
          health.detail ??
          (served !== null && (
            <StripDetail topics={topics} needsYou={counts.needs_you ?? 0} />
          ))
        }
        data-testid="coord-topics-strip"
      />

      <div className="flex items-center gap-2">
        <SearchBox
          applied={q}
          onSearch={onSearch}
          placeholder="Find a topic"
          label="Find a topic"
          data-testid="coord-topics-search"
        />
        <RefreshButton
          onRefresh={state.refresh}
          label="Refresh topics"
          title="Reads the topics again. The page also does so every minute."
          data-testid="coord-topics-refresh"
        />
      </div>

      <FilterTabs
        tabs={tabs}
        active={tab}
        onChange={onTab}
        testIdPrefix="coord-topics-filter"
        className="hidden flex-wrap items-center gap-1.5 sm:flex"
      />
      <div className="sm:hidden">
        <Select value={tab} onValueChange={(v) => onTab(topicTabOf(v))}>
          <SelectTrigger
            {...NAVIGATION_ONLY_PROPS}
            className="w-full"
            aria-label="Which topics"
            data-testid="coord-topics-tab-select"
          >
            <SelectValue />
          </SelectTrigger>
          <SelectContent>
            {tabs.map((t) => (
              <SelectItem key={t.id} value={t.id}>
                {t.label} ({countText(t.count)}
                {floor && t.count !== null ? "+" : ""})
              </SelectItem>
            ))}
          </SelectContent>
        </Select>
      </div>

      {notReady && (
        <p
          className="m-0 text-sm text-amber-200"
          role="status"
          data-testid="coord-topics-tables-not-ready"
        >
          coord says its topics are not ready yet. What is missing here is
          unknown, not none.
        </p>
      )}
      {state.stale && state.failure && (
        <p
          className="m-0 text-sm text-amber-200"
          role="status"
          data-testid="coord-topics-stale"
        >
          The last refresh failed: {topicReadFailureWords(state.failure)}. This
          list may be out of date.
        </p>
      )}

      {overview ? (
        GROUPS.map((g) => (
          <TopicGroup
            key={g}
            group={g}
            topics={topics.filter((t) => inTopicTab(t, g))}
            floor={floor}
            onSeeAll={() => {
              focusRow.current = 0;
              onTab(g);
            }}
            renderRow={(t, ctx) => (
              <TopicRow t={t} held={heldWith(t, reach)} sayHeld {...ctx} />
            )}
            {...expansion}
          />
        ))
      ) : (
        <section
          ref={listRef}
          className="space-y-2"
          data-testid="coord-topics-list"
        >
          <RecordList
            items={found.slice(0, limit)}
            itemKey={(t) => t.id}
            loaded={loaded}
            skeletonRows={8}
            empty={
              <p
                className="m-0 text-sm text-muted-foreground"
                data-testid="coord-topics-empty"
              >
                {describeEmptyTopics({
                  tab,
                  loaded: state.loaded,
                  failure: state.failure,
                  query: q,
                  loadedRows: inView.length,
                  tablesReady: !notReady,
                  cut: floor,
                })}
              </p>
            }
            renderRow={list}
            {...expansion}
          />
          {found.length > limit && (
            <div className="flex items-center justify-center gap-3 text-xs text-muted-foreground">
              <span>
                {limit} of {found.length}
              </span>
              <Button
                {...NAVIGATION_ONLY_PROPS}
                type="button"
                size="sm"
                variant="outline"
                onClick={() => {
                  focusRow.current = limit;
                  setLimit(limit + PAGE_SIZE);
                }}
                data-testid="coord-topics-more"
              >
                Show {Math.min(PAGE_SIZE, found.length - limit)} more
              </Button>
            </div>
          )}
        </section>
      )}

      {state.list && (
        <p
          className="m-0 text-xs text-muted-foreground"
          data-testid="coord-topics-unassigned"
        >
          {floor && "There may be more topics than this page can read. "}
          {notReady || typeof state.list.unassigned_subprojects !== "number"
            ? "How many open subprojects are in no topic is unknown."
            : `Not covered here: ${state.list.unassigned_subprojects.toLocaleString("en-US")} open ${state.list.unassigned_subprojects === 1 ? "subproject is" : "subprojects are"} in no topic.`}{" "}
          <Link className="underline" href="/admin/coord/subprojects">
            See all subprojects
          </Link>
        </p>
      )}
    </div>
  );
}

/** How many topics the hold-up of `t` holds, `t` included; 0 for none. */
function heldWith(t: TopicSummary, reach: ReadonlyMap<string, number>): number {
  const key = blockerKey(t);
  return key === null ? 0 : (reach.get(key) ?? 0);
}

/** What the headline number comes down to, and how old it is. */
function StripDetail({
  topics,
  needsYou,
}: {
  topics: readonly TopicSummary[];
  needsYou: number;
}) {
  const blockers = needsYouBlockers(topics);
  const oldest = oldestCheck(topics);
  return (
    <>
      {needsYou > blockers && (
        <>
          Those that need you name about{" "}
          <Link className="underline" href="/admin/coord/subprojects">
            {blockers} subproject{blockers === 1 ? "" : "s"}
          </Link>
          .{" "}
        </>
      )}
      {oldest && `Oldest check ${relativeTime(oldest)}.`}
    </>
  );
}

function deriveHealth(i: {
  counts: Record<TopicTab, number | null>;
  floor: boolean;
  failed: boolean;
  loaded: boolean;
  notReady: boolean;
}): { level: HealthStripLevel; headline: string; detail?: string } {
  if (!i.loaded) {
    return i.failed
      ? {
          level: "amber",
          headline: "Topics could not be read",
          detail: "Whether any topic needs you is unknown.",
        }
      : { level: "amber", headline: "Reading topics…" };
  }
  if (i.notReady) {
    return {
      level: "amber",
      headline: "Topics are not ready",
      detail: "Whether any topic needs you is unknown.",
    };
  }
  const needsYou = i.counts.needs_you ?? 0;
  const stalled = i.counts.stalled ?? 0;
  const unknown = i.counts.unknown ?? 0;
  const plus = i.floor ? "+" : "";
  const parts = [
    needsYou > 0
      ? `${needsYou}${plus} topic${needsYou === 1 && !i.floor ? " needs" : "s need"} you`
      : "",
    stalled > 0 ? `${stalled}${plus} stalled` : "",
    unknown > 0 ? `${unknown}${plus} unknown` : "",
  ].filter(Boolean);
  if (needsYou + stalled > 0)
    return { level: "red", headline: parts.join(", ") };
  if (i.failed) return { level: "amber", headline: "The last refresh failed" };
  if (unknown > 0) return { level: "amber", headline: parts.join(", ") };
  if (i.floor)
    return {
      level: "amber",
      headline: "None of the topics that were read needs you or is stalled",
      detail: "There may be more topics than this page can read.",
    };
  return { level: "green", headline: "No topic needs you or is stalled" };
}

/** A few topics of one state: one for each hold-up, and a way to all. */
function TopicGroup({
  group,
  topics,
  floor,
  onSeeAll,
  renderRow,
  expandedKey,
  onExpandedKeyChange,
}: {
  group: TopicTab;
  topics: readonly TopicSummary[];
  floor: boolean;
  onSeeAll: () => void;
  renderRow: RecordListProps<TopicSummary>["renderRow"];
  expandedKey: string | null;
  onExpandedKeyChange: (key: string | null) => void;
}) {
  if (topics.length === 0) return null;
  const shown = onePerBlocker(topics).slice(0, GROUP_SHOWN);
  const label = TOPIC_TAB_LABEL[group];
  const seeAll = `See all ${topics.length}${floor ? "+" : ""}`;
  return (
    <section className="space-y-2" data-testid={`coord-topics-group-${group}`}>
      <div className="flex items-baseline justify-between gap-3">
        <h2 className="m-0 text-sm font-semibold">{label}</h2>
        {topics.length > shown.length && (
          <Button
            {...NAVIGATION_ONLY_PROPS}
            type="button"
            variant="link"
            size="sm"
            className="h-auto p-0"
            onClick={onSeeAll}
            aria-label={`${seeAll}: ${label}`}
          >
            {seeAll}
          </Button>
        )}
      </div>
      <RecordList
        items={shown}
        itemKey={(t) => t.id}
        renderRow={renderRow}
        expandedKey={expandedKey}
        onExpandedKeyChange={onExpandedKeyChange}
      />
    </section>
  );
}

function TopicRow({
  t,
  held,
  sayHeld = false,
  expanded,
  onToggle,
}: {
  t: TopicSummary;
  /** How many topics the same hold-up holds, this one included. */
  held: number;
  /** Say so on the closed row: the others are not in this list. */
  sayHeld?: boolean;
  expanded: boolean;
  onToggle: () => void;
}) {
  const reason = topicReason(t)?.text;
  const status = { ...deriveTopicStatus(t), reason };
  const title = readableTitle(t);
  const others = Math.max(held - 1, 0);
  const total = t.subprojects_total;
  return (
    <RecordRow
      data-testid="coord-topic-row"
      identity={
        <span
          className="inline-block text-right @min-[36rem]/record-row:min-w-[15ch]"
          title={workingTitle(t)}
          data-testid="coord-topic-row-size"
        >
          {countText(total)} subproject{total === 1 ? "" : "s"}
        </span>
      }
      label={
        <>
          <span title={t.slug === title ? title : `${title} (${t.slug})`}>
            {title}
          </span>
          {t.summary && !expanded && (
            <span
              className="hidden truncate text-xs text-muted-foreground @min-[36rem]/record-row:block"
              title={t.summary}
            >
              {t.summary}
            </span>
          )}
        </>
      }
      status={
        <>
          {isUnconfirmed(t) && (
            <span
              className="shrink-0 text-xs text-muted-foreground"
              title="Nobody has confirmed this topic yet."
            >
              unconfirmed
            </span>
          )}
          {sayHeld && others > 0 && (
            <span
              className="shrink-0 text-xs text-muted-foreground"
              title={`The same subproject also holds up ${others} other topic${others === 1 ? "" : "s"}.`}
              data-testid="coord-topic-row-held"
            >
              and {others} more topic{others === 1 ? "" : "s"}
            </span>
          )}
          <StatusBadge status={status} palette={TOPIC_HEADLINE_PALETTE} />
        </>
      }
      reason={reason}
      attention={status.attention}
      time={
        <RowTime
          at={t.last_activity_at}
          verb="Last activity"
          absent={{
            label: t.last_rollup_as_of ? "no activity" : "activity unknown",
            title: t.last_rollup_as_of
              ? "coord reported no activity in this topic."
              : "coord has not checked this topic yet.",
          }}
        />
      }
      expanded={expanded}
      onToggle={onToggle}
    >
      <TopicRowDetail t={t} others={others} />
    </RecordRow>
  );
}

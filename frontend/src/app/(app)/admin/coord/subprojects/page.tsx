"use client";

/**
 * /admin/coord/subprojects: the plans that wait for the operator, the plans
 * that have stopped with what each of them is missing, and the groups of
 * sessions. One plan or one group has a page of its own under `[id]`.
 *
 * The address holds the view: nothing for the overview, `?show=` for one list
 * of plans, `?tab=` for the groups, `?q=` for a search.
 */

import { useCallback, useMemo, useState } from "react";
import Link from "next/link";
import { useSearchParams } from "next/navigation";
import {
  useClock,
  ROWS_TICK_MS,
} from "@/app/(app)/admin/coord/_shared/agoClock";
import { useBlockReasons } from "@/app/(app)/admin/coord/work-units/useWorkUnits";
import {
  PageTabs,
  RefreshButton,
  SearchBox,
  type FilterTab,
} from "@/components/console";
import { planListContents } from "@/components/admin/coord/plan-progress/planListContents";
import {
  PLAN_LIST_WORDS,
  planListOf,
  type PlanListId,
} from "@/components/admin/coord/plan-progress/planLists";
import {
  LISTS_EVERY_MS,
  usePlanLists,
} from "@/components/admin/coord/plan-progress/usePlanLists";
import { useSlot } from "@/components/admin/coord/plan-progress/useSlot";
import { viewQuery } from "@/components/admin/coord/subprojects/subprojectStatus";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import { fetchSubprojects } from "@/lib/api/operations/coordSubprojects";
import {
  FoundPlans,
  OnePlanList,
  PlansOverview,
  shownFirst,
} from "./_components/PlanLists";
import { PlansStrip } from "./_components/PlansStrip";
import { SessionGroups } from "./_components/SessionGroups";

/** A list of plans, the overview of them, or the groups of sessions. */
type View = PlanListId | "overview" | "groups";

/** How many groups of sessions are stalled; null when coord did not count. */
async function readStalledGroups(): Promise<number | null> {
  const page = await fetchSubprojects(
    viewQuery("stalled", 1),
    COORD_DASHBOARD_POLL_OPTIONS
  );
  return page.total ?? null;
}

/** The view and the search stand in the address, so that a link, a reload and
 *  the Back button mean what they say. Next follows `replaceState`. */
function writeAddress(change: (params: URLSearchParams) => void) {
  const url = new URL(window.location.href);
  change(url.searchParams);
  window.history.replaceState(null, "", url);
}

export default function CoordSubprojectsPage() {
  const params = useSearchParams();
  const view: View = params.has("tab")
    ? "groups"
    : (planListOf(params.get("show")) ?? "overview");
  const words = view === "groups" ? "" : (params.get("q") ?? "").trim();
  // Choosing a tab drops a search that was typed but not yet applied.
  const [chosen, setChosen] = useState(0);
  const now = useClock(ROWS_TICK_MS);

  const wants = useCallback(
    (list: PlanListId) => view === "overview" || view === list,
    [view]
  );
  const lists = usePlanLists(wants);
  const groups = useSlot(readStalledGroups, LISTS_EVERY_MS);
  const { blocked } = lists;
  // Each reason is a read of its own: only those that can be on the screen.
  const shownBlocked = useMemo(() => {
    const { plans = [], startsKnown = false } = blocked.value ?? {};
    const units = plans.map((plan) => plan.unit);
    return view === "overview" && (words === "" || startsKnown)
      ? units.slice(0, shownFirst("blocked") + 1)
      : units;
  }, [blocked.value, view, words]);
  const reasons = useBlockReasons(shownBlocked, blocked.at);
  const contents = useMemo(
    () => planListContents(lists, reasons, now),
    [lists, reasons, now]
  );

  const show = useCallback((next: string) => {
    setChosen((n) => n + 1);
    writeAddress((address) => {
      for (const key of ["tab", "show", "q"]) address.delete(key);
      if (next === "groups") address.set("tab", "stalled");
      else if (next !== "overview") address.set("show", next);
    });
  }, []);
  const search = useCallback((next: string) => {
    writeAddress((address) => {
      if (next === "") address.delete("q");
      else address.set("q", next);
    });
  }, []);

  const tabOf = (list: PlanListId): FilterTab<string> => {
    const { total, atLeast } = contents.of(list);
    return {
      id: list,
      label: PLAN_LIST_WORDS[list].title,
      count: total,
      countIsFloor: atLeast,
    };
  };
  const counted =
    lists.stopped.value?.kind === "read"
      ? lists.stopped.value.answer.counts.needs_operator
      : null;
  // While the list is read, the number is that of its rows. Elsewhere it is
  // coord's count, because the list that was read before grows old.
  const needs = wants("needs_you")
    ? (contents.of("needs_you").total ?? counted)
    : counted;
  const tabs: FilterTab<string>[] = [
    { id: "overview", label: "Overview", uncounted: true },
    { ...tabOf("needs_you"), count: needs },
    tabOf("stopped"),
    // A list that was opened from its section has a tab while it is open.
    ...(view === "overview" ||
    view === "groups" ||
    view === "needs_you" ||
    view === "stopped"
      ? []
      : [tabOf(view)]),
    {
      id: "groups",
      label: "Session groups",
      count: groups.value === null ? null : `${groups.value} stalled`,
    },
  ];
  const pageTabs = (
    <PageTabs
      tabs={tabs}
      active={view}
      onChange={show}
      label="What to show"
      testIdPrefix="coord-subprojects-view"
    />
  );

  if (view === "groups") return <SessionGroups pageTabs={pageTabs} />;

  const searched =
    view === "overview"
      ? [lists.stopped, lists.needsYou, lists.endsAfterWait, blocked]
      : [];
  return (
    <div
      className="space-y-4 p-3 sm:p-6"
      data-testid="coord-subprojects-plans"
      data-ui-bridge-id="coord-subprojects"
    >
      <PlansStrip slot={lists.stopped} needs={needs} now={now} />
      <div className="flex items-center gap-2">
        <SearchBox
          key={chosen}
          applied={words}
          onSearch={search}
          placeholder="Search plans"
          label="Search the plans on this page"
          data-testid="coord-subprojects-plans-search"
        />
        <Link
          href="/admin/coord/plans"
          className="shrink-0 text-xs text-muted-foreground underline underline-offset-2 hover:text-foreground"
        >
          All plans
        </Link>
        <RefreshButton
          onRefresh={lists.refresh}
          label="Read the plans again"
          title="Reads these plans again. The page also does so by itself every two minutes."
          data-testid="coord-subprojects-plans-refresh"
        />
      </div>
      {pageTabs}
      {words !== "" ? (
        <FoundPlans
          key={`${view}:${words}`}
          words={words}
          lines={view === "overview" ? contents.all() : contents.of(view).lines}
          complete={
            view === "overview"
              ? searched.every((slot) => slot.value !== null)
              : contents.of(view).state === "read"
          }
        />
      ) : view === "overview" ? (
        <PlansOverview contents={contents} now={now} />
      ) : (
        <OnePlanList key={view} list={view} contents={contents} now={now} />
      )}
    </div>
  );
}

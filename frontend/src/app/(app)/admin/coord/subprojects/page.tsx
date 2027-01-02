"use client";

/**
 * /admin/coord/subprojects: the plans that wait for the operator, the plans
 * that have stopped with what each of them is missing, and the groups of
 * sessions. One plan or one group has a page of its own under `[id]`.
 *
 * The address holds the view: nothing for the overview, `?show=` for one list
 * of plans, `?tab=` for the groups, `?q=` for a search.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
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
import {
  SLOT_TICK_MS,
  useSlot,
} from "@/components/admin/coord/plan-progress/useSlot";
import { viewQuery } from "@/components/admin/coord/subprojects/subprojectStatus";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import { fetchSubprojects } from "@/lib/api/operations/coordSubprojects";
import {
  FoundPlans,
  OF_THE_STOPPED,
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
 *  the Back button mean what they say: Back leads to the view before, and not
 *  to every word that was typed. Next follows both calls. */
function writeAddress(
  how: "pushState" | "replaceState",
  change: (params: URLSearchParams) => void
) {
  const url = new URL(window.location.href);
  change(url.searchParams);
  window.history[how](null, "", url);
}

const TABS = "coord-subprojects-view";

/** The plans and the session groups have their tabs in different places, so a
 *  press that leads from one to the other takes the pressed tab away. Then the
 *  same tab in the new place has the keyboard. */
function useFocusOnTab(view: View): () => void {
  const pressed = useRef(false);
  useEffect(() => {
    if (!pressed.current) return;
    pressed.current = false;
    for (const name of [view, "select"]) {
      if (document.activeElement !== document.body) return;
      // On a phone the tabs are one select; what is hidden takes no focus.
      document
        .querySelector<HTMLElement>(`[data-testid="${TABS}-${name}"]`)
        ?.focus();
    }
  }, [view]);
  return useCallback(() => {
    pressed.current = true;
  }, []);
}

/** So old the rows of a list can be while the list is read: then they, and not
 *  coord's count, say how many there are. */
const ROWS_HOLD = LISTS_EVERY_MS + SLOT_TICK_MS;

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
    (list: PlanListId) =>
      view === "overview" ||
      view === list ||
      // The coloured line names them on every list.
      (list === "blocked" && view !== "groups"),
    [view]
  );
  const lists = usePlanLists(wants);
  const groups = useSlot(readStalledGroups, LISTS_EVERY_MS);
  const { blocked } = lists;
  // Each reason is a read of its own: only those that can be on the screen, or
  // that a search looks through.
  const shownBlocked = useMemo(() => {
    const units = (blocked.value?.plans ?? []).map((plan) => plan.unit);
    if (view === "blocked") return units;
    if (view !== "overview") return [];
    return words === "" ? units.slice(0, shownFirst("blocked") + 1) : units;
  }, [blocked.value, view, words]);
  const reasons = useBlockReasons(shownBlocked, blocked.at);
  const contents = useMemo(
    () => planListContents(lists, reasons, now),
    [lists, reasons, now]
  );

  const keepFocus = useFocusOnTab(view);
  const show = useCallback(
    (next: string) => {
      setChosen((n) => n + 1);
      // A press on the tab that is open is no step of its own.
      if (next === view && words === "") return;
      keepFocus();
      writeAddress("pushState", (address) => {
        for (const key of ["tab", "show", "q"]) address.delete(key);
        if (next === "groups") address.set("tab", "stalled");
        else if (next !== "overview") address.set("show", next);
      });
    },
    [view, words, keepFocus]
  );
  const search = useCallback((next: string) => {
    writeAddress("replaceState", (address) => {
      if (next === "") address.delete("q");
      else address.set("q", next);
    });
  }, []);

  const openedByLink = useRef(false);
  const onSeeAll = useCallback(() => {
    openedByLink.current = true;
  }, []);

  const EARLIER = "From an earlier read: the last refresh failed.";
  /** What the number of a tab does not say by itself. */
  const noteOn = (late: boolean): string | null =>
    late
      ? EARLIER
      : words !== ""
        ? "All plans of the list, not only those that were found."
        : null;
  const tabOf = (list: PlanListId): FilterTab<string> => {
    const { total, atLeast, late } = contents.of(list);
    return {
      id: list,
      label: PLAN_LIST_WORDS[list].title,
      count: total,
      countIsFloor: atLeast,
      countNote: noteOn(late),
    };
  };
  const counted =
    lists.stopped.value?.kind === "read"
      ? lists.stopped.value.answer.counts.needs_operator
      : null;
  // While the list is read, the number is that of its rows. Elsewhere it is
  // coord's count, because the list that was read before grows old. That count
  // also stands in for a list that could not be read again.
  const ofRows = contents.of("needs_you");
  const rowsHold =
    wants("needs_you") &&
    ofRows.total !== null &&
    (counted === null ||
      lists.stopped.failed ||
      (!ofRows.late &&
        (lists.stopped.at ?? 0) - (lists.needsYou.at ?? 0) <= ROWS_HOLD));
  const needs = rowsHold ? ofRows.total : counted;
  const tabsWith = (
    stalled: number | null,
    late: boolean
  ): FilterTab<string>[] => [
    { id: "overview", label: "Overview", uncounted: true },
    {
      ...tabOf("needs_you"),
      count: needs,
      countNote:
        needs === null
          ? null
          : noteOn(rowsHold ? ofRows.late : lists.stopped.failed),
      attention: (needs ?? 0) > 0,
    },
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
      count: stalled === null ? null : `${stalled} stalled`,
      countNote: late && stalled !== null ? EARLIER : null,
    },
  ];
  const pageTabs = (stalled: number | null, late: boolean) => (
    <PageTabs
      tabs={tabsWith(stalled, late)}
      active={view}
      onChange={show}
      label="What to show"
      testIdPrefix={TABS}
    />
  );

  if (view === "groups")
    return (
      <SessionGroups
        pageTabs={(stalled) =>
          stalled === null
            ? pageTabs(groups.value, groups.failed)
            : pageTabs(stalled, false)
        }
      />
    );

  // A search looks through the reasons of the blocked plans too.
  const everyReasonRead = (blocked.value?.plans ?? []).every(
    ({ unit }) => typeof reasons.get(unit.slug) === "object"
  );
  /** Every plan of the list is there to be found. */
  const holdsAll = (list: PlanListId): boolean => {
    const { state, lines, total, atLeast } = contents.of(list);
    return (
      (state === "read" && !atLeast && lines.length >= (total ?? 0)) ||
      state === "not_served"
    );
  };
  const searched: PlanListId[] =
    view === "overview"
      ? ["stopped", "needs_you", "ends_after_wait", "blocked"]
      : [view];
  const onThisView: PlanListId[] =
    view === "overview" ? ["needs_you", "blocked", "ends_after_wait"] : [view];
  const unread =
    lists.stopped.value !== null &&
    onThisView.some((list) => contents.of(list).state === "not_read");
  return (
    <div
      className="space-y-4 p-3 sm:p-6"
      data-testid="coord-subprojects-plans"
      data-ui-bridge-id="coord-subprojects"
    >
      <PlansStrip
        slot={lists.stopped}
        needs={needs}
        unread={unread}
        blockedUnread={
          !onThisView.includes("blocked") &&
          lists.stopped.value !== null &&
          contents.of("blocked").state === "not_read"
        }
        blocked={blocked.value?.startsKnown ? blocked.value.plans.length : 0}
        now={now}
      />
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
          onRefresh={() => Promise.all([lists.refresh(), groups.refresh()])}
          label="Read the plans again"
          title="Reads these plans again. The page also does so by itself every two minutes."
          data-testid="coord-subprojects-plans-refresh"
        />
      </div>
      {pageTabs(groups.value, groups.failed)}
      {words !== "" ? (
        <FoundPlans
          key={`${view}:${words}`}
          words={words}
          lines={view === "overview" ? contents.all() : contents.of(view).lines}
          asking={view === "needs_you" ? contents.needsYou : null}
          complete={
            searched.every(holdsAll) &&
            (!searched.includes("blocked") || everyReasonRead)
          }
          // Of the stopped plans the coloured line says it.
          late={onThisView.some(
            (list) => !OF_THE_STOPPED.has(list) && contents.of(list).late
          )}
          now={now}
        />
      ) : view === "overview" ? (
        <PlansOverview contents={contents} now={now} onSeeAll={onSeeAll} />
      ) : (
        <OnePlanList
          key={view}
          list={view}
          contents={contents}
          now={now}
          takesFocus={openedByLink}
        />
      )}
    </div>
  );
}

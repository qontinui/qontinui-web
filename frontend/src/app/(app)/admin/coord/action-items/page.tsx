"use client";

/**
 * /admin/coord/action-items — the to-dos the operator owes.
 *
 * Plan `2026-10-12-operator-action-items-pushed-to-the-phone` Phase 3. An
 * action item is created by coord when a gate with a `notify_operator`
 * continuation clears, by a work unit's dispatch, or by an agent, and coord
 * pushes it to the operator's phone. This page is the console half: every
 * item with its push delivery made visible, and Done / Dismiss.
 *
 * Composed from `components/console` (`frontend/docs/console-ui-style-guide.md`):
 *
 * - **R1** — a `<HealthStrip>`: red when anything is owed (an open item is the
 *   operator's own move — R3), with push delivery as its own "not on phone"
 *   signal when there is one; amber when the read failed or has not answered,
 *   or when the list is empty but approvals or questions wait; green only when
 *   nothing waits on any of the three.
 * - **R6** — Open / Done / Dismissed tabs whose counts are coord's
 *   server-computed `counts` (never `items.length`, which is the page size),
 *   and `–` until the first read answers.
 * - **R2/R5** — one item per `<ActionItemRow>`, detail in place.
 *
 * "Also waiting for you" names the approvals and questions that wait on the
 * neighbouring pages (`_components/WaitingElsewhere.tsx`), always: this list
 * says nothing about them. It comes first while there are no items to show.
 *
 * Until coord's half ships, the list route answers 404 `no_such_route` (or 503
 * `schema_migration_pending`). That renders as "not available" with where such
 * jobs are filed today — never as an error, as loading, or as "nothing owed" —
 * and, after one immediate re-read, is asked for again only every
 * {@link UNAVAILABLE_POLL_MS}.
 *
 * Paging: one page of up to {@link PAGE_LIMIT} (coord's clamp). When coord
 * says there is more, the page says so rather than implying the list is whole.
 */

import { useCallback, useMemo, useState } from "react";
import {
  BackendErrorMessage,
  FilterTabs,
  HealthStrip,
  RecordList,
  RefreshButton,
  type HealthBadge,
} from "@/components/console";
import { ActionItemRow } from "@/components/admin/coord/ActionItemRow";
import {
  ACTION_ITEM_RESOLVE_OPTIONS,
  ALREADY_RESOLVED_SENTENCE,
  deriveActionItemsHealth,
  isAlreadyResolved,
  isListUnavailable,
  type ActionItemCounts,
  type ActionItemResolution,
  type ActionItemsResponse,
  type ActionItemsTab,
  type CoordActionItem,
} from "@/components/admin/coord/actionItemStatus";
import {
  fetchActionItems,
  resolveActionItem,
} from "@/lib/api/operations/actionItems";
import { operationsErrorReading } from "@/lib/api/operations/base";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import { useSingleFlightPoll } from "@/components/operations/useSingleFlightPoll";
import {
  WaitingElsewhere,
  useWaitingElsewhere,
} from "./_components/WaitingElsewhere";
import { nothingElsewhere } from "./_lib/waitingElsewhere";

const POLL_INTERVAL_MS = 15_000;
/** While the list is unavailable: a route that is not deployed stays so. */
const UNAVAILABLE_POLL_MS = 5 * 60_000;
const PAGE_LIMIT = 200;

const TAB_LABEL: Record<ActionItemsTab, string> = {
  open: "Open",
  done: "Done",
  dismissed: "Dismissed",
};

export default function CoordActionItemsPage() {
  const [tab, setTab] = useState<ActionItemsTab>("open");
  const [response, setResponse] = useState<ActionItemsResponse | null>(null);
  // Kept across tab switches: the counts are tenant-wide, so a tab change
  // does not make them unknown.
  const [counts, setCounts] = useState<ActionItemCounts | null>(null);
  const [readError, setReadError] = useState<unknown>(null);
  // A set, not one id: two rows may be resolving at once, and clearing a
  // single slot when the first finishes would re-enable the second's buttons
  // while its request is still out.
  const [resolvingIds, setResolvingIds] = useState<ReadonlySet<string>>(
    () => new Set()
  );
  const [resolveErrors, setResolveErrors] = useState<Record<string, unknown>>(
    {}
  );

  const poll = useCallback(
    async (isCurrent: () => boolean) => {
      try {
        const body = await fetchActionItems(
          { status: tab, limit: PAGE_LIMIT },
          COORD_DASHBOARD_POLL_OPTIONS
        );
        if (!isCurrent()) return;
        setResponse(body);
        setCounts(body.counts ?? null);
        setReadError(null);
      } catch (e) {
        if (!isCurrent()) return;
        setReadError(e);
      }
    },
    [tab]
  );

  const unavailable = readError != null && isListUnavailable(readError);
  const { refresh } = useSingleFlightPoll(
    poll,
    unavailable ? UNAVAILABLE_POLL_MS : POLL_INTERVAL_MS,
    { supersedeOnChange: true }
  );
  const elsewhere = useWaitingElsewhere();
  const refreshElsewhere = elsewhere.refresh;
  const refreshAll = useCallback(
    () => Promise.all([refresh(), refreshElsewhere()]).then(() => undefined),
    [refresh, refreshElsewhere]
  );

  const changeTab = useCallback((next: ActionItemsTab) => {
    setTab(next);
    // The rows belong to the previous tab's question; never show them under
    // the new tab's label while its read is in flight.
    setResponse(null);
  }, []);

  const onResolve = useCallback(
    async (item: CoordActionItem, status: ActionItemResolution) => {
      const id = item.item_id;
      setResolvingIds((prev) => new Set(prev).add(id));
      setResolveErrors((prev) => {
        const next = { ...prev };
        delete next[item.item_id];
        return next;
      });
      try {
        await resolveActionItem(
          item.item_id,
          status,
          undefined,
          ACTION_ITEM_RESOLVE_OPTIONS
        );
        await refresh();
      } catch (e) {
        // 409 `already_resolved`: someone (the phone, an agent) resolved it
        // first. Say that in words rather than the bare code, and re-read so
        // the row shows the item's real state.
        const already = isAlreadyResolved(e);
        setResolveErrors((prev) => ({
          ...prev,
          [id]: already
            ? new Error(ALREADY_RESOLVED_SENTENCE)
            : operationsErrorReading(e),
        }));
        if (already) await refresh();
      } finally {
        setResolvingIds((prev) => {
          const next = new Set(prev);
          next.delete(id);
          return next;
        });
      }
    },
    [refresh]
  );

  const readFailed = readError != null && !unavailable;
  const allClearElsewhere = nothingElsewhere(
    elsewhere.approvals,
    elsewhere.questions
  );
  const loaded = response !== null;
  const items = useMemo(() => response?.items ?? [], [response]);

  const health = useMemo(
    () =>
      deriveActionItemsHealth({
        loaded,
        unavailable,
        readFailed,
        nothingElsewhere: allClearElsewhere,
        tab,
        response,
        counts,
      }),
    [loaded, unavailable, readFailed, allClearElsewhere, tab, response, counts]
  );

  // Only when something did not arrive: a zero answers a question nobody asked.
  const badges: HealthBadge[] =
    health.undelivered !== null && health.undelivered > 0
      ? [
          {
            key: "undelivered",
            label: `not on phone ${health.undelivered}${health.undeliveredIsFloor ? "+" : ""}`,
            tone: "attention",
            title: "To-dos that did not reach your phone; open one to see why",
            "data-testid": "action-items-undelivered-count",
          },
        ]
      : [];

  const tabs = (Object.keys(TAB_LABEL) as ActionItemsTab[]).map((id) => ({
    id,
    label: TAB_LABEL[id],
    count: counts ? counts[id] : null,
    // Every open item is the operator's own move (R3), so a non-zero Open
    // count is the one count here that needs a human.
    attention: id === "open" && !!counts && counts.open > 0,
  }));

  const tabTotal = counts ? counts[tab] : null;

  const refreshButton = (
    <RefreshButton
      onRefresh={refreshAll}
      label="Refresh action items, approvals and questions"
      title="Read everything on this page again now"
      data-testid="action-items-refresh"
    />
  );
  const strip = (
    <HealthStrip
      level={health.level}
      headline={health.headline}
      detail={health.detail}
      badges={badges}
      data-testid="coord-action-items-health"
    />
  );

  if (unavailable) {
    return (
      <div
        className="p-3 sm:p-6 space-y-3"
        data-testid="coord-action-items-page"
        data-list="unavailable"
      >
        {strip}
        <WaitingElsewhere
          approvals={elsewhere.approvals}
          questions={elsewhere.questions}
          listUnavailable
          action={refreshButton}
        />
      </div>
    );
  }

  // With rows on screen they come first; otherwise what waits elsewhere does.
  const waiting = (
    <WaitingElsewhere
      approvals={elsewhere.approvals}
      questions={elsewhere.questions}
    />
  );
  const rowsFirst = items.length > 0;

  return (
    <div className="p-3 sm:p-6 space-y-4" data-testid="coord-action-items-page">
      {strip}
      {!rowsFirst && waiting}

      <div className="flex flex-wrap items-center gap-2">
        <FilterTabs
          tabs={tabs}
          active={tab}
          onChange={changeTab}
          testIdPrefix="action-items-tab"
        />
        {refreshButton}
      </div>

      {readFailed && (
        <p
          className="text-sm text-destructive"
          data-testid="action-items-read-error"
        >
          Could not read action items:{" "}
          <BackendErrorMessage error={operationsErrorReading(readError)} />
        </p>
      )}

      {/* A failed first read has no rows coming: no loading bars after it. */}
      {(loaded || !readFailed) && (
        <div data-testid="coord-actions-list">
          <RecordList
            items={items}
            itemKey={(i, index) => i.item_id || `item-${index}`}
            loaded={loaded}
            skeletonRows={4}
            renderRow={(item, ctx) => (
              <ActionItemRow
                item={item}
                expanded={ctx.expanded}
                onToggle={ctx.onToggle}
                onResolve={onResolve}
                resolving={resolvingIds.has(item.item_id)}
                resolveError={resolveErrors[item.item_id] ?? null}
              />
            )}
            empty={
              readFailed ? null : (
                <p
                  className="text-sm text-muted-foreground italic"
                  data-testid="action-items-empty"
                >
                  {tab === "open"
                    ? "No jobs for you to do yourself right now."
                    : `No ${TAB_LABEL[tab].toLowerCase()} action items.`}
                </p>
              )
            }
          />
          {response?.next_cursor && (
            <p
              className="mt-2 text-xs text-muted-foreground"
              data-testid="action-items-truncated"
            >
              Showing the newest {items.length}
              {tabTotal !== null ? ` of ${tabTotal}` : ""}; older items are not
              listed here.
            </p>
          )}
        </div>
      )}
      {rowsFirst && waiting}
    </div>
  );
}

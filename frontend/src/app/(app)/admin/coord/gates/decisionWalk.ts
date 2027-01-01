/**
 * Loads a decision view's whole set: Needs operator, or the muted approvals.
 *
 * The set is bounded by its predicate, and its oldest-first order means "the
 * oldest waiting" only when every page is loaded. So the list read of these
 * views follows coord's cursor to the end, and says why when it cannot. A
 * plain function: it asks for a page through `readPage` and reports what it
 * got, and `useGatesList` puts that on the screen.
 */

import type {
  DevOverview,
  GateOverviewRow,
} from "@/services/admin-dev-service";
import type { OverlayRows } from "./_hooks/useConfirmedRows";
import {
  WALK_CAP,
  appendRows,
  continuedFromCursor,
  isCoordDown,
  isCursorMalformed,
  unappliedFilters,
  walkStaleness,
  type ListFilters,
} from "./gatesList";

export interface DecisionSet {
  /** The last page's answer, as stale as the stalest page of the walk. */
  data: DevOverview;
  rows: GateOverviewRow[];
  pages: number;
  /** The walk hit {@link WALK_CAP} before the set ended. */
  capped: boolean;
  /** The server did not continue the read: the set is incomplete. */
  stopped: boolean;
  /** Coord was away for a later page (its `coord_error`). */
  interrupted: string | null;
}

/** `null`: the read was aborted (the page was left, or a newer read replaced
 *  this one), so there is no answer to show. */
export async function walkDecisionSet({
  first,
  filters,
  readPage,
  overlay,
  signal,
}: {
  /** Page 1, already read. */
  first: DevOverview;
  filters: ListFilters;
  readPage: (cursor: string) => Promise<DevOverview>;
  overlay: OverlayRows;
  signal: AbortSignal;
}): Promise<DecisionSet | null> {
  let data = first;
  let rows = overlay(first.gates, first);
  // Every page the walk read, raw: see the overlay after the loop.
  const pagesRead: DevOverview[] = [first];
  let capped = false;
  let stopped = false;
  let interrupted: string | null = null;
  // It follows the cursor only while coord honours the filters.
  while (data.next_cursor && unappliedFilters(filters, data).length === 0) {
    // Aborted: read no further page, whatever the transport did with the
    // signal.
    if (signal.aborted) return null;
    if (rows.length >= WALK_CAP) {
      capped = true;
      break;
    }
    let next: DevOverview;
    try {
      next = await readPage(data.next_cursor);
    } catch (e) {
      // Coord refusing the cursor it just issued (a sort-key change during a
      // deploy) leaves the set incomplete, not unreadable: keep the pages
      // loaded and say so, as for a dropped cursor.
      if (!isCursorMalformed(e)) throw e;
      if (signal.aborted) return null;
      stopped = true;
      break;
    }
    if (signal.aborted) return null;
    // The coord-down envelope (no paging keys, `coord_error`) is an outage,
    // not a dropped cursor: say which.
    if (isCoordDown(next)) {
      interrupted = next.coord_error ?? "coord unavailable";
      break;
    }
    if (!continuedFromCursor(rows, next)) {
      // The set is incomplete: say so (the notice), never present the partial
      // set's oldest row as the oldest waiting.
      stopped = true;
      break;
    }
    rows = appendRows(rows, overlay(next.gates, next));
    pagesRead.push(next);
    data = {
      ...next,
      matching_total: next.matching_total ?? data.matching_total,
      // The walk is as stale as its stalest page: a kept last-good page
      // anywhere in it keeps the reconnecting notice up, dated by the oldest
      // kept read.
      ...walkStaleness(data, next),
    };
  }
  // A last page coord marks truncated, with no cursor to continue, left
  // matching rows unread: the set is incomplete (the notice and the empty row
  // say so), as for a read the server did not continue.
  if (
    !capped &&
    !stopped &&
    interrupted === null &&
    data.truncated === true &&
    !data.next_cursor
  )
    stopped = true;
  // An action's re-read can confirm a row of an early page while a later page
  // is still loading: lay the confirmed rows over every page again, each by
  // its own read time, so the walk's answer never puts that row's pre-action
  // state back.
  if (pagesRead.length > 1)
    rows = pagesRead.reduce<GateOverviewRow[]>(
      (acc, p) => appendRows(acc, overlay(p.gates, p)),
      []
    );
  return { data, rows, pages: pagesRead.length, capped, stopped, interrupted };
}

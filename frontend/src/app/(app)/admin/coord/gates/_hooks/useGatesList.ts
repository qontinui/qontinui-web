/**
 * useGatesList — the list read: page 1, "Load more", and the walk that loads a
 * decision view whole.
 *
 * Every list request takes a new sequence number and aborts the previous one; a
 * response renders only when it answers the NEWEST request. So a filter change
 * pre-empts a poll, "Load more" pre-empts a poll, and a slow unfiltered answer
 * can never replace a filtered one. "Load more" never pre-empts a read for
 * OTHER filters: it continues only the rows on screen, and only while those
 * rows were read under the current filters. Nor does it pre-empt a manual
 * Refresh.
 *
 * A poll reads through the backend's ~30 s cache; a manual Refresh passes
 * `refresh: true` to bypass it and restarts from the newest page. Every answer
 * is shown with the confirmed rows over it (`useConfirmedRows`).
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  adminDevService,
  type DevOverview,
  type GateOverviewRow,
} from "@/services/admin-dev-service";
import { operationsErrorReading } from "@/lib/api/operations/base";
import type { BackendErrorReading } from "@/lib/errors/backend-error-message";
import { walkDecisionSet } from "../decisionWalk";
import {
  PAGE_SIZE,
  WALK_PAGE_SIZE,
  appendRows,
  continuedFromCursor,
  filtersKey,
  isCoordDown,
  isCursorMalformed,
  isUnprocessable,
  patchRow,
  queryFor,
  walkStaleness,
  type ListFilters,
} from "../gatesList";
import type { OverlayRows } from "./useConfirmedRows";

function isAbort(e: unknown): boolean {
  return e instanceof DOMException
    ? e.name === "AbortError"
    : e instanceof Error && e.name === "AbortError";
}

/** The page's list state for one filter set. */
export interface ListState {
  overview: DevOverview | null;
  rows: GateOverviewRow[];
  pagesLoaded: number;
  nextCursor: string | null;
  /** The filters these rows were read under. */
  filters: ListFilters;
  /** A "Load more" answer did not continue from the last row. */
  pagingStopped: boolean;
  /** The Needs-operator walk hit its cap before the set ended. */
  walkCapped: boolean;
  /** Coord was unavailable for a later page of the Needs-operator walk (its
   *  `coord_error`): the set is incomplete for that reason, not for paging. */
  walkInterrupted: string | null;
  /** The first-page read for `filters` failed, so nothing is loaded for them
   *  (the previous filters' rows are NOT kept under the new controls). */
  readFailed: boolean;
}

export const EMPTY_LIST: ListState = {
  overview: null,
  rows: [],
  pagesLoaded: 0,
  nextCursor: null,
  filters: {},
  pagingStopped: false,
  walkCapped: false,
  walkInterrupted: null,
  readFailed: false,
};

export interface GatesListInput {
  filters: ListFilters;
  /** `filtersKey(filters)`. */
  fKey: string;
  /** Load the whole set rather than its newest page. */
  decisionView: boolean;
  overlay: OverlayRows;
}

export interface GatesList {
  list: ListState;
  /** No answer yet. */
  loading: boolean;
  /** A manual Refresh is under way. */
  refreshing: boolean;
  loadingMore: boolean;
  error: BackendErrorReading | null;
  /** The verdict this server cannot filter by. */
  verdictUnsupported: string | null;
  /** The server refused the old position, so the list began again. */
  restarted: boolean;
  /** A "Load more" answered by the coord-down envelope: the next page was not
   *  read, and the cursor is kept so the button retries it. */
  moreUnavailable: string | null;
  /** Wall-clock of the last successful load. */
  updatedAt: number | null;
  loadMore: () => Promise<void>;
  /** Re-read from the newest page, bypassing the backend cache. */
  refresh: () => void;
  /** Re-read page 1 (or the decision set), unless a list read is under way. */
  poll: () => void;
  /** Put a row, and the counts read with it, in the list as it is now. */
  patch: (row: GateOverviewRow, counts: DevOverview["counts"] | null) => void;
  /** The number of the newest list request. */
  newestSeq: () => number;
  /** The number of the newest manual Refresh that answered fresh. It bypassed
   *  the backend cache, so it holds the new state of every gate acted on before
   *  it started. */
  freshRefreshSeq: number | null;
}

export function useGatesList({
  filters,
  fKey,
  decisionView,
  overlay,
}: GatesListInput): GatesList {
  const [list, setList] = useState<ListState>(EMPTY_LIST);
  const [loading, setLoading] = useState(true);
  const [refreshing, setRefreshing] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  const [error, setError] = useState<BackendErrorReading | null>(null);
  const [verdictUnsupported, setVerdictUnsupported] = useState<string | null>(
    null
  );
  const [restarted, setRestarted] = useState(false);
  const [moreUnavailable, setMoreUnavailable] = useState<string | null>(null);
  const [updatedAt, setUpdatedAt] = useState<number | null>(null);
  const [freshRefreshSeq, setFreshRefreshSeq] = useState<number | null>(null);

  // The CURRENT filters' key, for callbacks that must not act on a list read
  // under other filters (a "Load more" of the previous search's rows).
  const fKeyRef = useRef(fKey);
  fKeyRef.current = fKey;
  const listRef = useRef(list);
  listRef.current = list;

  const reqSeq = useRef(0);
  const inFlight = useRef<number | null>(null);
  const abortRef = useRef<AbortController | null>(null);
  const startRequest = () => {
    abortRef.current?.abort();
    const controller = new AbortController();
    abortRef.current = controller;
    const seq = ++reqSeq.current;
    inFlight.current = seq;
    return { seq, signal: controller.signal };
  };
  const finishRequest = (seq: number) => {
    if (inFlight.current === seq) inFlight.current = null;
  };
  // Leaving the page aborts the list read in flight, so a Needs-operator walk
  // does not go on reading pages for a page nobody is viewing.
  useEffect(() => () => abortRef.current?.abort(), []);
  // The seq of the newest manual Refresh. "Load more" must not abort it: the
  // operator asked for that read, and an aborted refresh would also leave the
  // Refresh button disabled with nothing left to clear it.
  const refreshSeq = useRef<number | null>(null);
  const refreshInFlight = () =>
    refreshSeq.current !== null && inFlight.current === refreshSeq.current;

  const loadFirst = useCallback(
    async (opts: { refresh: boolean; f: ListFilters; decision: boolean }) => {
      const { seq, signal } = startRequest();
      // This read aborts any "Load more" in flight, whose own `finally` then
      // no longer speaks for the page: release its button here.
      setLoadingMore(false);
      refreshSeq.current = opts.refresh ? seq : null;
      setRefreshing(opts.refresh);
      // A manual Refresh bypasses the backend cache for every page of the
      // walk, not page 1 only: a later page's cursor is unchanged while page 1
      // is, so its cached envelope would otherwise stand.
      const readPage = (cursor?: string) =>
        adminDevService.getOverview(
          queryFor(opts.f, {
            refresh: opts.refresh || undefined,
            limit: opts.decision ? WALK_PAGE_SIZE : PAGE_SIZE,
            cursor,
            signal,
          })
        );
      try {
        const first = await readPage();
        if (seq !== reqSeq.current) return;
        const read = opts.decision
          ? await walkDecisionSet({
              first,
              filters: opts.f,
              readPage,
              overlay,
              signal,
            })
          : {
              data: first,
              rows: overlay(first.gates, first),
              pages: 1,
              capped: false,
              stopped: false,
              interrupted: null,
            };
        if (!read || signal.aborted) return;
        const { data } = read;
        if (
          opts.refresh &&
          data.coord_error == null &&
          !data.coord_reconnecting
        )
          setFreshRefreshSeq(seq);
        setList({
          overview: data,
          rows: read.rows,
          pagesLoaded: read.pages,
          nextCursor: opts.decision ? null : (data.next_cursor ?? null),
          filters: opts.f,
          pagingStopped: read.stopped,
          walkCapped: read.capped,
          walkInterrupted: read.interrupted,
          readFailed: false,
        });
        setError(null);
        setMoreUnavailable(null);
        setVerdictUnsupported(null);
        setUpdatedAt(Date.now());
      } catch (e) {
        if (seq !== reqSeq.current || isAbort(e)) return;
        if (
          isUnprocessable(e) &&
          (opts.f.verdict === "misconfigured" || opts.f.verdict === "withdrawn")
        ) {
          setVerdictUnsupported(opts.f.verdict);
          setList({ ...EMPTY_LIST, filters: opts.f });
        } else {
          setError(operationsErrorReading(e));
          // A failed read for NEW filters must not leave the previous
          // filters' rows (and their "shown of matching") under the new
          // controls. A failed poll of the same filters keeps its rows.
          if (filtersKey(opts.f) !== filtersKey(listRef.current.filters))
            setList({ ...EMPTY_LIST, filters: opts.f, readFailed: true });
        }
      } finally {
        finishRequest(seq);
        if (seq === reqSeq.current) {
          setLoading(false);
          setRefreshing(false);
        }
      }
    },
    // startRequest / finishRequest only touch refs.
    [overlay]
  );

  const loadMore = useCallback(async () => {
    const current = listRef.current;
    if (!current.nextCursor) return;
    // The rows on screen belong to other filters (a filter read is in flight,
    // or failed): their page 2 is not this page's answer.
    if (filtersKey(current.filters) !== fKeyRef.current) return;
    // A manual Refresh is reading page 1 again: let it finish (it replaces
    // the cursor this page would follow) rather than abort it.
    if (refreshInFlight()) return;
    const { seq, signal } = startRequest();
    setLoadingMore(true);
    try {
      const data = await adminDevService.getOverview(
        queryFor(current.filters, {
          limit: PAGE_SIZE,
          cursor: current.nextCursor,
          signal,
        })
      );
      if (seq !== reqSeq.current) return;
      if (filtersKey(current.filters) !== fKeyRef.current) return;
      // Coord down (a cold blip, the proxy's timeout): the page was not read.
      // Keep the rows AND the cursor, so "Load more" retries it; this is not
      // the server dropping the cursor.
      if (isCoordDown(data)) {
        setMoreUnavailable(data.coord_error ?? "coord unavailable");
        return;
      }
      // Both updates apply to the list as it is NOW, not to the snapshot taken
      // before the await: a row an action's re-read patched meanwhile (`patch`)
      // keeps its new verdict, and its decisions stay withdrawn.
      if (!continuedFromCursor(current.rows, data)) {
        // An older backend dropped the cursor and answered page 1 again: keep
        // what is loaded, stop paging, and say so.
        setList((cur) => ({ ...cur, nextCursor: null, pagingStopped: true }));
        return;
      }
      const page = overlay(data.gates, data);
      setList((cur) => ({
        ...cur,
        // A page whose count failed keeps the count page 1 made, as the
        // walk does.
        overview: {
          ...data,
          matching_total: data.matching_total ?? cur.overview?.matching_total,
          // The loaded set is as stale as its stalest page: a kept page 1
          // keeps the reconnecting notice up after a fresh page 2, as in the
          // walk.
          ...walkStaleness(cur.overview ?? data, data),
        },
        rows: appendRows(cur.rows, page),
        pagesLoaded: cur.pagesLoaded + 1,
        nextCursor: data.next_cursor ?? null,
      }));
      setError(null);
      setMoreUnavailable(null);
      setRestarted(false);
    } catch (e) {
      if (seq !== reqSeq.current || isAbort(e)) return;
      if (isCursorMalformed(e)) {
        // A cursor from before a tenant switch or a coord sort-key change:
        // restart from the newest page rather than showing an error.
        setRestarted(true);
        finishRequest(seq);
        void loadFirst({
          refresh: false,
          f: current.filters,
          decision: false,
        });
        return;
      }
      setError(operationsErrorReading(e));
    } finally {
      finishRequest(seq);
      if (seq === reqSeq.current) setLoadingMore(false);
    }
  }, [loadFirst, overlay]);

  // A filter change (and the first render) starts over from page 1.
  useEffect(() => {
    // The restart notice explains the list it reset; other filters are
    // another list.
    setRestarted(false);
    void loadFirst({ refresh: false, f: filters, decision: decisionView });
    // `fKey` captures `filters`.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [fKey, decisionView, loadFirst]);

  const refresh = useCallback(() => {
    setRestarted(false);
    void loadFirst({ refresh: true, f: filters, decision: decisionView });
  }, [loadFirst, filters, decisionView]);
  const poll = useCallback(() => {
    if (inFlight.current !== null) return;
    void loadFirst({ refresh: false, f: filters, decision: decisionView });
  }, [loadFirst, filters, decisionView]);
  const patch = useCallback(
    (row: GateOverviewRow, counts: DevOverview["counts"] | null) =>
      setList((cur) => ({
        ...cur,
        rows: patchRow(cur.rows, row),
        overview:
          cur.overview && counts ? { ...cur.overview, counts } : cur.overview,
      })),
    []
  );
  const newestSeq = useCallback(() => reqSeq.current, []);

  return {
    list,
    loading,
    refreshing,
    loadingMore,
    error,
    verdictUnsupported,
    restarted,
    moreUnavailable,
    updatedAt,
    loadMore,
    refresh,
    poll,
    patch,
    newestSeq,
    freshRefreshSeq,
  };
}

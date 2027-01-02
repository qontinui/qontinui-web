"use client";

/**
 * One read of coord's findings store: a head page under one query, and the
 * walk to older pages. The page mounts it three times (the list, the search by
 * exact name, the findings written for the operator), so the rules below hold
 * for each.
 *
 * Plan `2026-09-26-findings-console-reads-one-page-as-the-corpus`: coord's list
 * is a keyset page and its envelope says when more exists. `loadOlder` follows
 * `next_cursor`, never by itself; the walk is generation-guarded, deduped by
 * id, ended by a page that adds nothing, reset by a new query or a refresh, and
 * a failed page is not a failed list.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import { operationsErrorReading } from "@/lib/api/operations/base";
import {
  fetchCoordFindings,
  type FindingsQuery,
} from "@/lib/api/operations/coordFindings";
import type { BackendErrorReading } from "@/lib/errors/backend-error-message";
import {
  type CoordFindingRow,
  type FindingsBound,
  type FindingsResponse,
  type FindingsUnavailableKind,
  deriveFindingsBound,
} from "./findingStatus";

/** What is asked; the cursor belongs to the walk. */
export type FindingsAsk = Omit<FindingsQuery, "cursor">;

/** The envelope, defensively: coord's shape, and nothing assumed present. */
export function readBody(body: unknown): FindingsResponse {
  return body && typeof body === "object" ? (body as FindingsResponse) : {};
}

export function rowsOf(body: FindingsResponse): CoordFindingRow[] {
  const raw = body.findings;
  return Array.isArray(raw)
    ? raw.filter((r): r is CoordFindingRow => Boolean(r && r.finding_id))
    : [];
}

/**
 * The cursor to go on with, or `null`. BOTH keys are required: a cursor with no
 * `truncated: true` is not coord saying more exist, and `truncated` with no
 * cursor gives nothing to follow.
 */
function cursorOf(body: FindingsResponse): string | null {
  return body.truncated === true &&
    typeof body.next_cursor === "string" &&
    body.next_cursor !== ""
    ? body.next_cursor
    : null;
}

/**
 * A cursor, bound to the head read that started its walk: a page that lands
 * after a refresh or a new query belongs to another list and is dropped.
 */
interface WalkCursor {
  cursor: string;
  gen: number;
  req: number;
}

/** The last page's envelope, kept verbatim for `deriveFindingsBound`. */
interface LastPage {
  boundKind: string | null | undefined;
  truncated: boolean | null | undefined;
  limit: number | null | undefined;
  lastPageRows: number;
  total: number | null | undefined;
}

function lastPageOf(body: FindingsResponse, pageRows: number): LastPage {
  return {
    boundKind: body.bound_kind,
    truncated: body.truncated,
    limit: body.limit,
    lastPageRows: pageRows,
    total: body.total,
  };
}

export interface FindingsRead {
  rows: CoordFindingRow[];
  /** What the loaded rows cover; `null` = nothing read for this query. */
  bound: FindingsBound | null;
  /** Rows on screen came from a SUCCESSFUL read of this query. */
  loaded: boolean;
  loading: boolean;
  /** The newest read of this query threw. */
  failed: boolean;
  error: BackendErrorReading | null;
  unavailable: string | null;
  unavailableKind: FindingsUnavailableKind | null;
  hasOlder: boolean;
  loadingMore: boolean;
  /** A page added nothing although coord said more exist. */
  stalled: boolean;
  pagingError: BackendErrorReading | null;
  refresh: () => Promise<void>;
  /** Read up to `pages` older pages, stopping at the first that fails. */
  loadOlder: (pages?: number) => Promise<void>;
}

/** `ask: null` reads nothing. */
export function useFindingsRead(ask: FindingsAsk | null): FindingsRead {
  // The query by value, so a caller may build it inline.
  const key = ask === null ? null : JSON.stringify(ask);
  const query = useMemo(
    () => (key === null ? null : (JSON.parse(key) as FindingsAsk)),
    [key]
  );

  const [rows, setRows] = useState<CoordFindingRow[]>([]);
  const [lastPage, setLastPage] = useState<LastPage | null>(null);
  const [nextCursor, setNextCursor] = useState<WalkCursor | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);
  const [stalled, setStalled] = useState(false);
  const [pagingError, setPagingError] = useState<BackendErrorReading | null>(
    null
  );
  const [loading, setLoading] = useState(ask !== null);
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [error, setError] = useState<BackendErrorReading | null>(null);
  const [unavailable, setUnavailable] = useState<string | null>(null);
  const [unavailableKind, setUnavailableKind] =
    useState<FindingsUnavailableKind | null>(null);

  /** The query on screen; a reply for an older one never lands. */
  const genRef = useRef(0);
  /** The newest head read of that query; only it may land. */
  const reqRef = useRef(0);

  const refresh = useCallback(async () => {
    const gen = genRef.current;
    const req = ++reqRef.current;
    if (query === null) return;
    const current = () => genRef.current === gen && reqRef.current === req;
    setLoading(true);
    // A head read restarts the walk. The cursor goes NOW: if this read fails,
    // the rows on screen are the last good read, and nothing may append to it.
    setLoadingMore(false);
    setNextCursor(null);
    setStalled(false);
    try {
      const body = readBody(await fetchCoordFindings(query));
      if (!current()) return;
      setFailed(false);
      setError(null);
      setPagingError(null);
      // The proxy degrades a coord that did not answer instead of failing:
      // that is "could not be read", never an empty store.
      if (body.unavailable) {
        setUnavailable(body.unavailable);
        setUnavailableKind(body.unavailable_kind ?? null);
        setRows([]);
        setLastPage(null);
        setLoaded(false);
        return;
      }
      setUnavailable(null);
      setUnavailableKind(null);
      const head = rowsOf(body);
      setRows(head);
      setLastPage(lastPageOf(body, head.length));
      const minted = cursorOf(body);
      setNextCursor(minted === null ? null : { cursor: minted, gen, req });
      setLoaded(true);
    } catch (e) {
      if (!current()) return;
      // A throw is a different cause from an earlier degrade of this query.
      setUnavailable(null);
      setUnavailableKind(null);
      setError(operationsErrorReading(e));
      setFailed(true);
    } finally {
      if (current()) setLoading(false);
    }
  }, [query]);

  useEffect(() => {
    genRef.current += 1;
    // Everything shown belongs to the query that produced it: a new one whose
    // read fails is "could not be read", never the old rows or "none".
    setRows([]);
    setLastPage(null);
    setNextCursor(null);
    setLoadingMore(false);
    setStalled(false);
    setPagingError(null);
    setLoaded(false);
    setFailed(false);
    setError(null);
    setUnavailable(null);
    setUnavailableKind(null);
    setLoading(query !== null);
    void refresh();
  }, [query, refresh]);

  const loadOlder = useCallback(
    async (pages = 1) => {
      if (query === null || nextCursor === null) return;
      const { gen, req } = nextCursor;
      const current = () => genRef.current === gen && reqRef.current === req;
      if (!current()) return;
      setLoadingMore(true);
      setPagingError(null);
      const seen = new Set(rows.map((r) => r.finding_id));
      let cursor: string | null = nextCursor.cursor;
      try {
        for (let i = 0; i < pages && cursor !== null; i += 1) {
          const body = readBody(await fetchCoordFindings({ ...query, cursor }));
          if (!current()) return;
          if (body.unavailable) {
            setPagingError({
              kind: "unstructured",
              sentence: body.unavailable,
            });
            return;
          }
          const page = rowsOf(body);
          // Keyset pages cannot overlap; this guards against a proxy that
          // drops the cursor and serves page 1 again.
          const fresh = page.filter((r) => !seen.has(r.finding_id));
          for (const r of fresh) seen.add(r.finding_id);
          setRows((prev) => [...prev, ...fresh]);
          setLastPage(lastPageOf(body, page.length));
          // A page that adds nothing ends the walk, or the button would loop.
          cursor = fresh.length === 0 ? null : cursorOf(body);
          setNextCursor(cursor === null ? null : { cursor, gen, req });
          setStalled(fresh.length === 0);
        }
      } catch (e) {
        if (current()) setPagingError(operationsErrorReading(e));
      } finally {
        if (current()) setLoadingMore(false);
      }
    },
    [query, nextCursor, rows]
  );

  const bound =
    loaded && lastPage !== null
      ? deriveFindingsBound({ ...lastPage, rowsLoaded: rows.length })
      : null;

  return {
    rows,
    bound,
    loaded,
    loading,
    failed,
    error,
    unavailable,
    unavailableKind,
    hasOlder: nextCursor !== null,
    loadingMore,
    stalled,
    pagingError,
    refresh,
    loadOlder,
  };
}

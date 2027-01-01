"use client";

/**
 * The reads behind the plan list: coord's in-progress units with their live
 * sessions, one page of the library, and the library's per-status totals.
 *
 * Each is its own question with its own failure. The library page and the
 * sessions poll; the totals are five counting reads, so they are taken at load
 * and on a refresh the operator asks for, never on the poll.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import {
  useGuardedPoll,
  type ReadGuard,
} from "@/components/admin/coord/useGuardedPoll";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import {
  fetchPlans,
  planRowsOf,
  type WalkCursor,
} from "@/lib/api/operations/coordPlans";
import { httpClient } from "@/services/service-factory";
import type { WorkArtifactListResponse } from "../plan-library/types";
import {
  DOCUMENT_TABS,
  deriveLiveWork,
  libraryQuery,
  type DocumentTab,
  type LivePlanRow,
  type LiveRead,
  type LiveState,
} from "./planList";

export const LIBRARY_API = "/api/v1/plan-library";
export const POLL_INTERVAL_MS = 30_000;
/** Sessions come and go in minutes, and this read is the heavy one. */
const LIVE_POLL_INTERVAL_MS = 60_000;
/** The route's own cap. */
export const LIVE_LIMIT = 500;
/** 2,000 units in progress. Past that the counts say "at least". */
const LIVE_MAX_PAGES = 4;

const LIVE_QUERY = {
  status: "in_progress",
  // Merge escalations are units too, and they are not plans.
  exclude_slug_prefix: "shepherd-",
  order: "authored_desc",
  limit: String(LIVE_LIMIT),
  include_live_sessions: "true",
  resolve_session_names: "true",
};

/** Every unit in progress, page after page. A failed page fails the read. */
async function readLive(isNewest: () => boolean): Promise<LiveRead> {
  // By name: a unit whose date changes between two pages is served twice.
  const bySlug = new Map<string, LivePlanRow>();
  const seen = new Set<string>();
  const result = (complete: boolean): LiveRead => ({
    rows: [...bySlug.values()],
    complete,
  });
  let cursor: WalkCursor | null = null;
  for (let page = 0; page < LIVE_MAX_PAGES; page += 1) {
    const qs = new URLSearchParams(LIVE_QUERY);
    if (cursor !== null) {
      qs.set("after_slug", cursor.after_slug);
      if (cursor.after_authored_at !== null) {
        qs.set("after_authored_at", cursor.after_authored_at);
      }
    }
    const body = await fetchPlans(qs, COORD_DASHBOARD_POLL_OPTIONS);
    const got = planRowsOf(body);
    for (const row of got) bySlug.set(row.slug, row);
    cursor = body.next_cursor ?? null;
    if (cursor === null) return result(got.length < LIVE_LIMIT);
    const key = `${cursor.after_authored_at}|${cursor.after_slug}`;
    if (seen.has(key) || !isNewest()) break;
    seen.add(key);
  }
  return result(false);
}

export function useLiveWork(): {
  live: LiveState;
  refresh: () => Promise<unknown>;
} {
  const [live, setLive] = useState<LiveState>({ state: "pending" });
  const read = useCallback(
    async ({ isNewest, isCurrentQuestion }: ReadGuard) => {
      try {
        const body = await readLive(isNewest);
        if (!isNewest()) return;
        setLive({
          state: "loaded",
          work: deriveLiveWork(body),
          readAt: Date.now(),
          refreshFailed: false,
        });
      } catch {
        if (!isCurrentQuestion()) return;
        // The last reading stays, marked; with none, the answer is unknown.
        setLive((was) =>
          was.state === "loaded"
            ? { ...was, refreshFailed: true }
            : { state: "failed" }
        );
      }
    },
    []
  );
  const { refresh } = useGuardedPoll({
    read,
    intervalMs: LIVE_POLL_INTERVAL_MS,
  });
  return { live, refresh };
}

export interface LibraryPage {
  data: WorkArtifactListResponse | null;
  failed: boolean;
  refresh: () => Promise<unknown>;
}

/** One page of the library. `tab: null` asks nothing (a session tab). */
export function useLibraryPage({
  tab,
  q,
  cursor,
  limit,
}: {
  tab: DocumentTab | null;
  q: string;
  cursor: string | null;
  limit: number;
}): LibraryPage {
  const [data, setData] = useState<WorkArtifactListResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const read = useCallback(
    async ({ isNewest, isCurrentQuestion }: ReadGuard) => {
      if (tab === null) return;
      try {
        const body = await httpClient.get<WorkArtifactListResponse>(
          `${LIBRARY_API}?${libraryQuery({ tab, q, cursor, limit })}`
        );
        if (!isNewest()) return;
        setData(body);
        setFailed(false);
      } catch {
        if (isCurrentQuestion()) setFailed(true);
      }
    },
    [tab, q, cursor, limit]
  );
  // A new question: the old rows are not an answer to it.
  const onQuestionChange = useCallback(() => {
    setData(null);
    setFailed(false);
  }, []);
  const { refresh } = useGuardedPoll({
    read,
    intervalMs: POLL_INTERVAL_MS,
    onQuestionChange,
  });
  return { data, failed, refresh };
}

export type TabTotals = Partial<Record<DocumentTab, number | null>>;

/** How many plans each status holds, over the whole library. */
export function useTabTotals(): {
  totals: TabTotals;
  refresh: () => Promise<unknown>;
} {
  const [totals, setTotals] = useState<TabTotals>({});
  /** The newest round of counting. An older round's answers are dropped. */
  const round = useRef(0);
  const refresh = useCallback(() => {
    const mine = ++round.current;
    return Promise.all(
      DOCUMENT_TABS.map(async (tab) => {
        let total: number | null = null;
        try {
          const body = await httpClient.get<WorkArtifactListResponse>(
            `${LIBRARY_API}?${libraryQuery({ tab, limit: 1 })}`
          );
          total = typeof body.total === "number" ? body.total : null;
        } catch {
          // Unread: the tab shows a dash, never the last number or a zero.
        }
        if (mine === round.current) {
          setTotals((was) => ({ ...was, [tab]: total }));
        }
      })
    );
  }, []);
  useEffect(() => {
    void refresh();
    return () => {
      round.current += 1;
    };
  }, [refresh]);
  return { totals, refresh };
}

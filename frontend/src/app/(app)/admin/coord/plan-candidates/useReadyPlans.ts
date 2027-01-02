"use client";

/**
 * The reads behind the page: coord's checked, unstarted plans, and, only for
 * plans the operator asks about, the status of what must come first.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  useGuardedPoll,
  type ReadGuard,
} from "@/components/admin/coord/useGuardedPoll";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import {
  fetchPlan,
  fetchPlans,
  planRowsOf,
  type WalkCursor,
} from "@/lib/api/operations/coordPlans";
import {
  READY_STATUSES,
  deriveReadyPlans,
  type PrerequisiteIndex,
  type PrerequisiteStatus,
  type ReadyPlanRow,
  type ReadyPlans,
} from "./readyPlans";

/** Plans become ready over hours; the list is some hundreds of rows. */
export const POLL_INTERVAL_MS = 2 * 60_000;
/** The route's own cap. */
const PAGE_LIMIT = 500;
/** 2,000 plans of one status. Past that the page says "at least". */
const MAX_PAGES = 4;

async function readStatus(
  status: string,
  /** False once the page was left: no further page is asked for. */
  wanted: () => boolean
): Promise<{ rows: ReadyPlanRow[]; complete: boolean }> {
  const rows: ReadyPlanRow[] = [];
  let cursor: WalkCursor | null = null;
  for (let page = 0; page < MAX_PAGES; page += 1) {
    const qs = new URLSearchParams({
      status,
      exclude_slug_prefix: "shepherd-",
      order: "authored_desc",
      limit: String(PAGE_LIMIT),
      include_live_sessions: "true",
      resolve_session_names: "true",
    });
    if (cursor !== null) {
      qs.set("after_slug", cursor.after_slug);
      if (cursor.after_authored_at !== null) {
        qs.set("after_authored_at", cursor.after_authored_at);
      }
    }
    const body = await fetchPlans(qs, COORD_DASHBOARD_POLL_OPTIONS);
    const got = planRowsOf(body);
    rows.push(...got);
    cursor = body.next_cursor ?? null;
    if (cursor === null) return { rows, complete: got.length < PAGE_LIMIT };
    if (!wanted()) break;
  }
  return { rows, complete: false };
}

export type ReadyState =
  | { state: "pending" }
  | { state: "failed" }
  | {
      state: "loaded";
      plans: ReadyPlans;
      /** Did both lists end? If not, every count is a floor. */
      complete: boolean;
      readAt: number;
      /** When the last try ended, read or not. */
      triedAt: number;
      refreshFailed: boolean;
    };

export function useReadyPlans(): {
  ready: ReadyState;
  refresh: () => Promise<unknown>;
} {
  const [ready, setReady] = useState<ReadyState>({ state: "pending" });
  const read = useCallback(
    async ({ isNewest, isCurrentQuestion }: ReadGuard) => {
      try {
        const lists = await Promise.all(
          READY_STATUSES.map((status) => readStatus(status, isNewest))
        );
        if (!isNewest()) return;
        setReady({
          state: "loaded",
          plans: deriveReadyPlans(lists.flatMap((l) => l.rows)),
          complete: lists.every((l) => l.complete),
          readAt: Date.now(),
          triedAt: Date.now(),
          refreshFailed: false,
        });
      } catch {
        if (!isCurrentQuestion()) return;
        setReady((was) =>
          was.state === "loaded"
            ? { ...was, triedAt: Date.now(), refreshFailed: true }
            : { state: "failed" }
        );
      }
    },
    []
  );
  const { refresh } = useGuardedPoll({ read, intervalMs: POLL_INTERVAL_MS });
  return { ready, refresh };
}

/** How many prerequisites are asked about at once. */
const LOOKUPS_AT_ONCE = 4;

/**
 * The status of each named plan, asked once per `round`. A new round asks all of
 * them again, and the last answer stays until the new one arrives. Nothing more
 * is asked once the page is left or the names are no longer wanted. The ones asked
 * longest ago go first, so a round cut short by the next one leaves none out.
 */
export function usePrerequisites(
  slugs: readonly string[],
  round: number
): { index: PrerequisiteIndex } {
  const [index, setIndex] = useState<PrerequisiteIndex>(new Map());
  /** The round each name was last answered in. */
  const answered = useRef(new Map<string, number>());
  const key = useMemo(() => [...new Set(slugs)].sort().join("\n"), [slugs]);

  useEffect(() => {
    let wanted = true;
    const queue = key
      .split("\n")
      .filter((s) => s && answered.current.get(s) !== round)
      .sort(
        (a, b) =>
          (answered.current.get(a) ?? 0) - (answered.current.get(b) ?? 0)
      );
    const worker = async () => {
      while (wanted) {
        const slug = queue.shift();
        if (slug === undefined) return;
        let found: PrerequisiteStatus = null;
        try {
          const body = await fetchPlan(slug, COORD_DASHBOARD_POLL_OPTIONS);
          const status = body.work_unit?.status;
          if (status) found = { status };
        } catch {
          // Unread: the row says so, never "free".
        }
        if (!wanted) return;
        answered.current.set(slug, round);
        setIndex((was) => new Map(was).set(slug, found));
      }
    };
    for (let i = 0; i < LOOKUPS_AT_ONCE; i += 1) void worker();
    return () => {
      wanted = false;
    };
  }, [key, round]);

  return { index };
}

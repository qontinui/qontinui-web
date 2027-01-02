"use client";

/**
 * The reads behind the follow-ups page. Each is its own question with its own
 * failure. The overview and the list poll; the counts beside the size choices
 * are taken on a new question or a refresh the operator asks for.
 */

import { useCallback, useEffect, useState } from "react";
import {
  useGuardedPoll,
  type ReadGuard,
} from "@/components/admin/coord/useGuardedPoll";
import { fetchRepos } from "@/lib/api/operations/repos";
import { httpClient } from "@/services/service-factory";
import {
  FIXING_LIMIT,
  FOLLOWUP_SIZES,
  FOLLOWUP_VIEWS,
  totalOf,
  type FollowupOverview,
  type FollowupSize,
  type FollowupView,
  type OpenFollowupResponse,
} from "./followupStatus";

const ENDPOINT = "/api/v1/plan-library/followups";
export const POLL_INTERVAL_MS = 60_000;

export interface FollowupQuery {
  view: FollowupView;
  size?: FollowupSize | null;
  repo?: string | null;
  cursor?: string | null;
  limit: number;
}

function readFollowups(q: FollowupQuery): Promise<OpenFollowupResponse> {
  const qs = new URLSearchParams({ state: q.view, limit: String(q.limit) });
  if (q.size) qs.set("size_class", q.size);
  if (q.repo) qs.set("repo", q.repo);
  // The previous page's `next_cursor`, verbatim: the route has no offset.
  if (q.cursor) qs.set("cursor", q.cursor);
  return httpClient.get<OpenFollowupResponse>(`${ENDPOINT}?${qs}`);
}

/** One row gives a view's total, and the oldest open one. Those being fixed
 *  are read whole, so that the stuck ones can be counted. */
const OVERVIEW_LIMIT: Record<FollowupView, number> = {
  open: 1,
  fixing: FIXING_LIMIT,
  resolved: 1,
};

/** Every view's total, whatever tab and filter are on. */
export function useFollowupOverview() {
  const [overview, setOverview] = useState<FollowupOverview>({
    open: null,
    fixing: null,
    resolved: null,
  });
  const [loaded, setLoaded] = useState(false);
  const [failed, setFailed] = useState(false);
  const [readAt, setReadAt] = useState<number | null>(null);
  const read = useCallback(async ({ isNewest }: ReadGuard) => {
    const results = await Promise.allSettled(
      FOLLOWUP_VIEWS.map((view) =>
        readFollowups({ view, limit: OVERVIEW_LIMIT[view] })
      )
    );
    if (!isNewest()) return;
    // A view that could not be read keeps its last good reading.
    setOverview((was) => {
      const next = { ...was };
      FOLLOWUP_VIEWS.forEach((view, i) => {
        const result = results[i];
        if (result?.status === "fulfilled") next[view] = result.value;
      });
      return next;
    });
    const anyFailed = results.some((r) => r.status === "rejected");
    setLoaded(true);
    setFailed(anyFailed);
    if (!anyFailed) setReadAt(Date.now());
  }, []);
  const { refresh } = useGuardedPoll({ read, intervalMs: POLL_INTERVAL_MS });
  return { overview, loaded, failed, readAt, refresh };
}

/** One page of follow-ups. `enabled: false` asks nothing. */
export function useFollowupPage({
  enabled = true,
  view,
  size = null,
  repo = null,
  cursor = null,
  limit,
}: FollowupQuery & { enabled?: boolean }) {
  const [data, setData] = useState<OpenFollowupResponse | null>(null);
  const [failed, setFailed] = useState(false);
  const read = useCallback(
    async ({ isNewest, isCurrentQuestion }: ReadGuard) => {
      if (!enabled) return;
      try {
        const body = await readFollowups({ view, size, repo, cursor, limit });
        if (!isNewest()) return;
        setData(body);
        setFailed(false);
      } catch {
        if (isCurrentQuestion()) setFailed(true);
      }
    },
    [enabled, view, size, repo, cursor, limit]
  );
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

/** `null` or absent: not read. */
export type SizeCounts = Partial<Record<FollowupSize, number | null>>;

/** How many of this view and repository there are of each size. */
export function useSizeCounts(view: FollowupView, repo: string | null) {
  const [counts, setCounts] = useState<SizeCounts>({});
  const read = useCallback(
    async ({ trigger, isNewest }: ReadGuard) => {
      if (trigger === "poll") return;
      const results = await Promise.allSettled(
        FOLLOWUP_SIZES.map((size) =>
          readFollowups({ view, size, repo, limit: 1 })
        )
      );
      if (!isNewest()) return;
      setCounts(
        Object.fromEntries(
          FOLLOWUP_SIZES.map((size, i) => {
            const result = results[i];
            return [
              size,
              result?.status === "fulfilled" ? totalOf(result.value) : null,
            ];
          })
        )
      );
    },
    [view, repo]
  );
  const onQuestionChange = useCallback(() => setCounts({}), []);
  const { refresh } = useGuardedPoll({
    read,
    intervalMs: POLL_INTERVAL_MS,
    onQuestionChange,
  });
  return { counts, refresh };
}

/** The tenant's repositories, for the filter. Empty when they cannot be read:
 *  the filter then offers what the rows on screen name. */
export function useRepoNames(): string[] {
  const [repos, setRepos] = useState<string[]>([]);
  useEffect(() => {
    let live = true;
    fetchRepos().then(
      (body) => {
        // The follow-ups store holds repository names in lower case.
        if (live) setRepos(body.repos.map((r) => r.repo.toLowerCase()));
      },
      () => undefined
    );
    return () => {
      live = false;
    };
  }, []);
  return repos;
}

/** Closes a follow-up without a fix, or puts one back under Not picked up. */
export function setFollowupResolution(
  edgeId: string,
  resolution: "dismissed" | "open",
  reason: string
): Promise<unknown> {
  return httpClient.post(
    `/api/v1/plan-library/edges/${encodeURIComponent(edgeId)}/resolution`,
    { resolution, resolution_note: reason }
  );
}

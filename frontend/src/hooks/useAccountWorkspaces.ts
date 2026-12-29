"use client";

/**
 * useAccountWorkspaces — the signed-in user's workspaces, and which of them
 * may use the user's computers.
 *
 * The query is the source of truth. A write never edits the cache: what a
 * choice did to each computer is known only by reading it back.
 */

import { useCallback, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { useAuth } from "@/contexts/auth-context";
import {
  fetchAccountWorkspaces,
  type AccountWorkspace,
} from "@/lib/api/operations/accountWorkspaces";
import { allowedNotConnected } from "@/lib/account-workspaces";

/**
 * After a yes, look again this often and for this long while an allowed computer
 * is not connected. Bounded: nothing promises that it ever connects.
 */
const WATCH_INTERVAL_MS = 30_000;
const WATCH_FOR_MS = 3 * 60_000;

export function useAccountWorkspaces() {
  const { user } = useAuth();
  const [watchUntil, setWatchUntil] = useState(0);
  const watchForConnections = useCallback(
    () => setWatchUntil(Date.now() + WATCH_FOR_MS),
    []
  );
  const query = useQuery<AccountWorkspace[], Error>({
    // Keyed by account: the cache outlives a sign-out in the same tab.
    queryKey: ["account", "workspaces", user?.id ?? null],
    queryFn: fetchAccountWorkspaces,
    // `httpClient` already retried; the section offers "Try again".
    retry: false,
    staleTime: 10_000,
    refetchInterval: (q) =>
      Date.now() < watchUntil &&
      q.state.data?.some((w) =>
        w.devices.some((d) => allowedNotConnected(w, d))
      )
        ? WATCH_INTERVAL_MS
        : false,
  });
  return { ...query, watchForConnections };
}

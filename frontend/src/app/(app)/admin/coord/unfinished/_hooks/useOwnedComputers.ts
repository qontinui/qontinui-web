"use client";

import { useCallback, useState } from "react";
import { useSingleFlightPoll } from "@/components/operations/useSingleFlightPoll";
import { listRunners } from "@/lib/api/runners";

const OWNED_POLL_MS = 300_000;

export interface OwnedComputers {
  /** Coord's ids of the signed-in person's own computers; null = not read. */
  owned: ReadonlySet<string> | null;
  state: "reading" | "failed" | "read";
  refresh: () => Promise<void>;
}

/**
 * Which computers belong to the signed-in person. Only their owner can end a
 * tab on them, and the server checks that again. A failed read keeps the last
 * good one: ownership hardly ever changes.
 */
export function useOwnedComputers(): OwnedComputers {
  const [owned, setOwned] = useState<ReadonlySet<string> | null>(null);
  const [failed, setFailed] = useState(false);

  const poll = useCallback(async (isCurrent: () => boolean) => {
    try {
      const runners: unknown = await listRunners();
      if (!Array.isArray(runners)) throw new Error("no list of computers");
      if (!isCurrent()) return;
      setOwned(new Set(runners.map((runner: { id: string }) => runner.id)));
      setFailed(false);
    } catch {
      if (isCurrent()) setFailed(true);
    }
  }, []);

  const { refresh } = useSingleFlightPoll(poll, OWNED_POLL_MS);
  const state = owned !== null ? "read" : failed ? "failed" : "reading";
  return { owned, state, refresh };
}

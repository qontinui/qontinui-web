"use client";

import { useCallback, useState } from "react";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import { useSingleFlightPoll } from "@/components/operations/useSingleFlightPoll";
import { operationsErrorReading } from "@/lib/api/operations/base";
import { fetchLeftOpenPage } from "@/lib/api/operations/unfinished";
import type { BackendErrorReading } from "@/lib/errors/backend-error-message";
import { readLeftOpen, type LeftOpenRead } from "../_lib/leftOpenRead";

/** So a session leaves the list about a minute after its tab has closed. */
export const LEFT_OPEN_POLL_MS = 60_000;

/** Asks coord once, outside the poll. Rejects when the read fails. */
export function readLeftOpenNow(): Promise<LeftOpenRead> {
  return readLeftOpen((cursor) =>
    fetchLeftOpenPage(cursor, COORD_DASHBOARD_POLL_OPTIONS)
  );
}

/**
 * The finished sessions whose tab is still open, read again every minute.
 *
 * A failed read keeps the last good one and sets `error`, so what was known
 * stays on the page with its age and never turns into "none".
 */
export function useLeftOpen() {
  const [read, setRead] = useState<LeftOpenRead | null>(null);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [error, setError] = useState<BackendErrorReading | null>(null);

  const poll = useCallback(async (isCurrent: () => boolean) => {
    try {
      const next = await readLeftOpenNow();
      if (!isCurrent()) return;
      setRead(next);
      setReadAt(Date.now());
      setError(null);
    } catch (err) {
      if (isCurrent()) setError(operationsErrorReading(err));
    }
  }, []);

  const { refresh } = useSingleFlightPoll(poll, LEFT_OPEN_POLL_MS);
  return { read, readAt, error, refresh };
}

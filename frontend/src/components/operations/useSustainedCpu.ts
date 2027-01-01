"use client";

/**
 * The open resource-headroom alerts, polled, for the full-CPU line (plan
 * `2027-01-01-devops-a-host-at-full-cpu-reads-headroom-ok-because-the-computer-model-and-alerts-skip-cpu-busy`
 * Phase 4). Single-flight, no retries: the next tick is the retry. A failed or
 * unusable answer keeps the last good body beside the error, so a machine
 * already named does not vanish because one poll failed.
 */

import { useCallback, useState } from "react";
import { fetchDatedOpenAlertsOfKinds } from "@/lib/api/operations/alerts";
import {
  COORD_DASHBOARD_POLL_OPTIONS,
  describeCoordPollError,
} from "./coordPollError";
import { HEADROOM_ALERT_KIND, unusableAnswer } from "./sustainedCpu";
import { useSingleFlightPoll } from "./useSingleFlightPoll";

export const SUSTAINED_CPU_POLL_MS = 30_000;

export interface SustainedCpuRead {
  /** The last answer this page could read; `null` before the first. */
  body: unknown;
  /** Why the LATEST read is not usable; `null` after a good one. */
  error: string | null;
  /** When `body` arrived, on the viewer's clock. Only for measuring elapsed time. */
  fetchedAtMs: number | null;
  /** When the server says it gave `body`; `null` when it did not say. */
  servedAtMs: number | null;
}

export function useSustainedCpu(): SustainedCpuRead {
  const [read, setRead] = useState<SustainedCpuRead>({
    body: null,
    error: null,
    fetchedAtMs: null,
    servedAtMs: null,
  });
  const poll = useCallback(async (isCurrent: () => boolean) => {
    try {
      const { body, servedAtMs } = await fetchDatedOpenAlertsOfKinds(
        [HEADROOM_ALERT_KIND],
        COORD_DASHBOARD_POLL_OPTIONS
      );
      if (!isCurrent()) return;
      const unusable = unusableAnswer(body);
      if (unusable !== null) {
        setRead((r) => ({ ...r, error: unusable }));
        return;
      }
      setRead({ body, error: null, fetchedAtMs: Date.now(), servedAtMs });
    } catch (e) {
      if (!isCurrent()) return;
      const error = describeCoordPollError(e);
      setRead((r) => ({ ...r, error }));
    }
  }, []);
  useSingleFlightPoll(poll, SUSTAINED_CPU_POLL_MS);
  return read;
}

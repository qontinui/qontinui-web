"use client";

/**
 * `GET /overview/schedule` (`fetchSchedule`) — the project's phases,
 * milestones and decision gates as coord holds them.
 *
 * Polls no faster than the server's 60 s cache (`SCHEDULE_POLL_MS`),
 * single-flight, and a failed read KEEPS the previous envelope: a failed read
 * is evidence about the network, not about the schedule, so the page keeps the
 * last answer (with its own `observed_at`) and says the refresh failed rather
 * than clearing to nothing. A project change drops the retained envelope
 * first, so one project's phases are never shown under another's name.
 *
 * Inside a document's `SharedReadsBoundary` the read is shared: every block
 * that shows the schedule makes one read per poll interval between them, and
 * all of them show the same envelope (a figure in a report cannot disagree
 * with the same figure beside it). Outside a boundary, as on the Timeline page,
 * the read is made directly.
 */

import { useCallback, useRef, useState } from "react";
import { useSingleFlightPoll } from "@/components/operations/useSingleFlightPoll";
import { useSharedRead } from "@/components/overview/editing/sharedReads";
import { useOverviewPin } from "@/components/overview/view-context";
import {
  SCHEDULE_POLL_MS,
  fetchSchedule,
  isScheduleEnvelope,
  type ScheduleEnvelope,
} from "../_lib/schedule-api";

/** Numbers explicit refreshes, so each one reads past the shared window. */
let refreshSeq = 0;

export interface UseScheduleResult {
  data: ScheduleEnvelope | null;
  loading: boolean;
  /** Transport failure; `data` is kept. */
  error: string | null;
  refresh: () => Promise<void>;
}

export function useSchedule(
  tenantId: string | null,
  hold: boolean
): UseScheduleResult {
  const pin = useOverviewPin();
  const project = pin?.tenant ?? tenantId;
  const [data, setData] = useState<ScheduleEnvelope | null>(null);
  const [loading, setLoading] = useState(true);
  const [error, setError] = useState<string | null>(null);
  const share = useSharedRead();
  const bypass = useRef(false);
  const [dataTenant, setDataTenant] = useState<string | null>(project);
  if (dataTenant !== project) {
    setDataTenant(project);
    setData(null);
    setError(null);
    setLoading(true);
  }

  const poll = useCallback(
    async (isCurrent: () => boolean) => {
      if (hold) return;
      try {
        // The window is part of the key so a document that stays open reads
        // again each interval instead of keeping its first answer for good.
        // A poll that joins a shared read can therefore be up to one
        // interval old (the server caches for that long anyway); an explicit
        // `refresh()` takes a key of its own and so always reads afresh. The
        // scope keeps only the latest read of this project, so the document's
        // memory does not grow with the windows.
        const asked = bypass.current;
        bypass.current = false;
        const key: unknown[] = [
          "schedule",
          project,
          pin?.tenant,
          Math.floor(Date.now() / SCHEDULE_POLL_MS),
        ];
        if (asked) key.push("refresh", ++refreshSeq);
        const body = await share(
          key,
          () => fetchSchedule({ pin }),
          `schedule:${project}`
        );
        if (!isCurrent()) return;
        if (!isScheduleEnvelope(body)) {
          setError("the service answered without a schedule");
          return;
        }
        setData(body);
        setError(null);
      } catch (e) {
        if (!isCurrent()) return;
        setError(e instanceof Error ? e.message : String(e));
      } finally {
        if (isCurrent()) setLoading(false);
      }
    },
    // `project` names the active-tenant header the request carries, so a new
    // `poll` identity is what makes the poll re-ask.
    [project, pin, hold, share]
  );

  const { refresh: pollNow } = useSingleFlightPoll(poll, SCHEDULE_POLL_MS, {
    supersedeOnChange: true,
  });
  /** Read again now, past any read the document already shares. */
  const refresh = useCallback(() => {
    bypass.current = true;
    return pollNow();
  }, [pollNow]);

  return { data, loading, error, refresh };
}

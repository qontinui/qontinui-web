"use client";

import { useCallback, useState } from "react";
import { toast } from "sonner";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import { useSingleFlightPoll } from "@/components/operations/useSingleFlightPoll";
import {
  dismissUnfinishedSession,
  fetchUnfinishedSessions,
  resumeUnfinishedSession,
  type UnfinishedSession,
  type UnfinishedSessionsView,
} from "@/lib/api/operations/unfinished";
import { operationsErrorMessage } from "@/lib/api/operations/base";
import {
  resumeAccount,
  resumeBlockedReason,
  resumeNotClosedMessage,
} from "../_lib/unfinished";

const UNFINISHED_POLL_MS = 60_000;

function message(err: unknown, fallback: string): string {
  return err instanceof Error ? err.message : fallback;
}

/**
 * The fleet-wide unfinished-sessions read, repeated every minute, plus the two
 * per-row actions.
 *
 * * `view.state === "unknown"` is surfaced as-is — `sessions` is `null` there
 *   and the page renders UNKNOWN, never "nothing unfinished".
 * * A failed re-read keeps the last good view (stale) and sets `error`; it
 *   never blanks the list into something that reads as empty.
 * * A mutation re-reads afterwards instead of editing the list locally, so
 *   what is shown is always coord's answer.
 */
export function useUnfinishedSessions() {
  const [view, setView] = useState<UnfinishedSessionsView | null>(null);
  const [readAt, setReadAt] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busyId, setBusyId] = useState<string | null>(null);

  const poll = useCallback(async (isCurrent: () => boolean) => {
    try {
      const next = await fetchUnfinishedSessions(COORD_DASHBOARD_POLL_OPTIONS);
      if (!isCurrent()) return;
      setView(next);
      setReadAt(Date.now());
      setError(null);
    } catch (err) {
      if (isCurrent()) {
        setError(message(err, "Failed to read unfinished sessions"));
      }
    }
  }, []);
  const { refresh } = useSingleFlightPoll(poll, UNFINISHED_POLL_MS);

  const dismiss = useCallback(
    async (row: UnfinishedSession): Promise<boolean> => {
      setBusyId(row.claude_session_id);
      try {
        await dismissUnfinishedSession(row.claude_session_id);
        toast.success("Dismissed — the session is marked finished.");
        await refresh();
        return true;
      } catch (err) {
        toast.error(
          `Failed to dismiss the session: ${operationsErrorMessage(err)}`
        );
        // A lost/ambiguous answer may still have applied: re-read.
        await refresh();
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [refresh]
  );

  const resume = useCallback(
    async (row: UnfinishedSession): Promise<boolean> => {
      const account = resumeAccount(row);
      if (resumeBlockedReason(row) !== null || account === null) return false;
      setBusyId(row.claude_session_id);
      try {
        await resumeUnfinishedSession(row.coord_session_id, {
          target_device_id: row.device_id,
          account,
        });
        toast.success(
          "Resume requested — the device will pick it up; this row clears once a child session exists."
        );
        await refresh();
        return true;
      } catch (err) {
        toast.error(
          resumeNotClosedMessage(err) ??
            `Failed to request the resume: ${operationsErrorMessage(err)}`
        );
        await refresh();
        return false;
      } finally {
        setBusyId(null);
      }
    },
    [refresh]
  );

  return { view, readAt, error, busyId, refresh, dismiss, resume };
}

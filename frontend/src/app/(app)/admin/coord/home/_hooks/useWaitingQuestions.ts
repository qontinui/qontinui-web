"use client";

/**
 * The agent questions waiting on the operator, read beside coord's project
 * state. Coord's `needs_me` lists the 20 OLDEST decisions, so once more than
 * 20 approvals are old no question is ever on the page; this read brings them
 * back, and tells questions from policy gaps and automatic reports, which
 * coord's figure counts together. It runs only while questions wait
 * (`enabled`).
 *
 * The whole queue is asked for (coord's own maximum), so automatic reports
 * are counted over all of it. That is a large body, so it polls every five
 * minutes; the page's refresh button re-reads it at once.
 */

import { useCallback, useEffect, useRef, useState } from "react";
import { useRetainedValue } from "@/components/console";
import { useVisiblePoll } from "@/components/admin/coord/useVisiblePoll";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import { fetchPendingAgentQuestions } from "@/lib/api/operations/agentQuestions";
import {
  parseWaitingQuestions,
  type WaitingQuestions,
} from "../_lib/homeTriage";
import { PENDING_INBOX_LIMIT } from "../_lib/pendingInbox";

export const WAITING_QUESTIONS_POLL_MS = 5 * 60_000;

export interface WaitingQuestionsRead {
  questions: WaitingQuestions | null;
  /** The latest read failed; `questions` is then the last good one, if any. */
  failed: boolean;
  refresh: () => Promise<void>;
}

export function useWaitingQuestions(
  enabled: boolean,
  counted: number | null
): WaitingQuestionsRead {
  const axis = useRetainedValue<WaitingQuestions | null>(null);
  const { issue, settle } = axis;
  const [failed, setFailed] = useState(false);
  const cancelled = useRef(false);
  const wanted = useRef(enabled);
  const inFlight = useRef<Promise<void> | null>(null);

  const read = useCallback((): Promise<void> => {
    if (!wanted.current) return Promise.resolve();
    if (inFlight.current) return inFlight.current;
    const seq = issue();
    const pending = fetchPendingAgentQuestions(
      { limit: PENDING_INBOX_LIMIT, audience: "operator" },
      COORD_DASHBOARD_POLL_OPTIONS
    )
      .then(parseWaitingQuestions, () => null)
      .then((parsed) => {
        if (cancelled.current) return;
        settle(seq, parsed === null ? null : { value: parsed });
        setFailed(parsed === null);
      })
      .finally(() => {
        inFlight.current = null;
      });
    inFlight.current = pending;
    return pending;
  }, [issue, settle]);

  useEffect(() => {
    cancelled.current = false;
    return () => {
      cancelled.current = true;
    };
  }, []);

  // The page learns that it needs this from coord's first answer.
  useEffect(() => {
    wanted.current = enabled;
    if (enabled) void read();
    // `counted` is coord's own figure: when it moves, this read is out of date.
  }, [enabled, counted, read]);

  useVisiblePoll(read, WAITING_QUESTIONS_POLL_MS, { runOnMount: false });

  return { questions: enabled ? axis.value : null, failed, refresh: read };
}

"use client";

/**
 * What the overlord did, read again by itself while somebody looks. After a failed
 * read the last good answer stays on the page, and `failed` says so.
 */

import { useCallback, useEffect, useState, type RefObject } from "react";
import { useVisiblePoll } from "@/components/admin/coord/useVisiblePoll";
import { createReadSequence } from "@/components/console";
import {
  fetchOverlordActivity,
  type ActivityHours,
  type OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import { readFailure, type ReadFailure } from "./readFailure";
import { NO_PROJECT, useProject } from "./useProject";

/** As long as the server keeps an answer: asking sooner brings the same one. */
const MINUTE = 60_000;

export interface ActivityView {
  /** The last good answer of this project; null before the first. */
  activity: OverlordActivity | null;
  /** `activity` lists the follow-ups too. */
  followUps: boolean;
  /** The newest read of what is asked for now failed. */
  failed: boolean;
  /** Why it failed. */
  error: string | null;
  /** The browser's own words for it, where `error` says what they mean. */
  technical: string | null;
  /** Reads coord again, past the kept answer. */
  refresh: () => Promise<void>;
}

interface Answer {
  tenant: string;
  activity: OverlordActivity;
  followUps: boolean;
}

/** Why a read failed, and what it had asked for. */
interface Failure extends ReadFailure {
  tenant: string;
  hours: ActivityHours;
  followUps: boolean;
}

export function useActivity(
  asked: {
    hours: ActivityHours;
    /** False: only the numbers, without a line per session. */
    lines?: boolean;
    followUps?: boolean;
  },
  {
    every = MINUTE,
    paused,
  }: {
    /** Milliseconds from one read to the next. */
    every?: number;
    /** True while you write: nothing may move, so the page does not read by itself. */
    paused?: RefObject<boolean>;
  } = {}
): ActivityView {
  const { hours, lines = true, followUps = false } = asked;
  const { pin, noProject, readerKnown } = useProject();
  const [answer, setAnswer] = useState<Answer | null>(null);
  const [failure, setFailure] = useState<Failure | null>(null);
  const [sequence] = useState(createReadSequence);

  const read = useCallback(
    async (fresh: boolean): Promise<void> => {
      if (pin === undefined) return;
      const { tenant } = pin;
      const ticket = sequence.issue();
      try {
        const activity = await fetchOverlordActivity(
          { hours, lines, follow_ups: followUps, fresh },
          pin
        );
        if (!sequence.settle(ticket, true)) return;
        setAnswer({ tenant, activity, followUps });
        if (!sequence.isStale()) setFailure(null);
      } catch (err) {
        sequence.settle(ticket, false);
        if (sequence.isStale() || !sequence.hasDelivered()) {
          setFailure({ tenant, hours, followUps, ...readFailure(err) });
        }
      }
    },
    [pin, hours, lines, followUps, sequence]
  );

  useEffect(() => {
    void read(false);
  }, [read]);

  const poll = useCallback(
    () => (paused?.current ? undefined : read(false)),
    [paused, read]
  );
  useVisiblePoll(poll, every);

  const refresh = useCallback(() => read(true), [read]);

  const shown =
    readerKnown && answer !== null && answer.tenant === pin?.tenant
      ? answer
      : null;
  const failed =
    failure !== null &&
    failure.tenant === pin?.tenant &&
    failure.hours === hours &&
    failure.followUps === followUps
      ? failure
      : null;
  const error = noProject ? NO_PROJECT : (failed?.error ?? null);
  return {
    activity: shown?.activity ?? null,
    followUps: shown?.followUps ?? false,
    failed: error !== null,
    error,
    technical: failed?.technical ?? null,
    refresh,
  };
}

/** What the runs of the last thirty days did with the rules and the comments. */
export function useThirtyDays(): ActivityView {
  return useActivity({ hours: 720, lines: false }, { every: 5 * MINUTE });
}

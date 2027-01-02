"use client";

/**
 * The reads behind the work-unit list: one question to coord walked to its
 * end, coord's own count per status, and why each blocked unit is blocked.
 *
 * Each fails alone. A walk shows its rows page by page; a later read that
 * fails keeps the good one before it, marked.
 */

import { useCallback, useEffect, useMemo, useRef, useState } from "react";
import type { CoordPlanRow } from "@/components/admin/coord/planStatus";
import {
  useGuardedPoll,
  type ReadGuard,
} from "@/components/admin/coord/useGuardedPoll";
import { COORD_DASHBOARD_POLL_OPTIONS } from "@/components/operations/coordPollError";
import { fetchPendingAgentQuestions } from "@/lib/api/operations/agentQuestions";
import {
  fetchPlan,
  fetchPlans,
  fetchPlansOverview,
} from "@/lib/api/operations/coordPlans";
import { operationsErrorReading } from "@/lib/api/operations/base";
import type { BackendErrorReading } from "@/lib/errors/backend-error-message";
import { walkWorkUnits, type ServerOrder, type WalkOutcome } from "./planWalk";
import {
  PENDING_INBOX_LIMIT,
  readPendingInbox,
} from "../home/_lib/pendingInbox";
import { readBlock, type BlockReading, type Tally } from "./workUnits";

export interface UnitsRead {
  /** What is known now: part of the list while the first read runs. */
  rows: CoordPlanRow[];
  /** How the last finished read ended; null while none has. */
  outcome: WalkOutcome | null;
  readAt: number | null;
  /** The last read failed: with an `outcome`, what is shown is older. */
  failure: BackendErrorReading | null;
  refreshFailed: boolean;
}

const NOTHING: UnitsRead = {
  rows: [],
  outcome: null,
  readAt: null,
  failure: null,
  refreshFailed: false,
};

/** Did this read reach the end of what it asked for? */
export function isWhole(outcome: WalkOutcome | null): boolean {
  return (
    outcome?.kind === "complete" ||
    (outcome?.kind === "single_page" && !outcome.truncated)
  );
}

/** Answers kept beside the one on screen; a whole list is thousands of rows. */
const KEPT = 4;

/**
 * Everything coord lists for `query`, in `order`. Disabled, it reads nothing,
 * except that a first read which has begun to answer is read to its end.
 *
 * The last few questions keep their answers, and one that is still good is not
 * asked again: to look at another order and come back must not cost a whole
 * walk.
 */
export function useUnits({
  query,
  order = "authored_desc",
  intervalMs,
  enabled = true,
  maxPages,
}: {
  query: string;
  order?: ServerOrder;
  intervalMs: number;
  enabled?: boolean;
  /** Stop after so many pages: the answer is then `partial`. */
  maxPages?: number;
}): UnitsRead & { refresh: () => Promise<unknown> } {
  const question = `${order}?${query}`;
  const [answers, setAnswers] = useState<ReadonlyMap<string, UnitsRead>>(
    () => new Map()
  );
  const kept = useRef(answers);
  const answer = answers.get(question) ?? NOTHING;
  const active =
    enabled ||
    (answer.rows.length > 0 &&
      answer.outcome === null &&
      answer.failure === null);

  const read = useCallback(
    async ({ trigger, isNewest, isCurrentQuestion }: ReadGuard) => {
      if (!active) return;
      const last = kept.current.get(question);
      if (
        trigger === "question" &&
        last?.readAt &&
        isWhole(last.outcome) &&
        !last.refreshFailed &&
        Date.now() < last.readAt + intervalMs
      ) {
        return;
      }
      const update = (next: (was: UnitsRead) => UnitsRead) => {
        const all = new Map(kept.current);
        const was = all.get(question) ?? NOTHING;
        all.delete(question);
        all.set(question, next(was));
        for (const oldest of all.keys()) {
          if (all.size <= KEPT) break;
          all.delete(oldest);
        }
        kept.current = all;
        setAnswers(all);
      };
      try {
        const outcome = await walkWorkUnits(
          // On a tick, the next tick is the retry. A page of a walk is another
          // matter: losing one would cut the whole list short.
          (qs) =>
            fetchPlans(
              qs,
              trigger === "poll" && !qs.has("after_slug")
                ? COORD_DASHBOARD_POLL_OPTIONS
                : {}
            ),
          new URLSearchParams(query),
          order,
          isNewest,
          (rows) =>
            update((was) =>
              was.outcome !== null
                ? was
                : {
                    ...NOTHING,
                    // A walk begun again shows no less than the one before.
                    rows: rows.length > was.rows.length ? rows : was.rows,
                  }
            ),
          maxPages
        );
        if (outcome === null || !isNewest()) return;
        update((was) =>
          // A read cut short says less than the whole list before it.
          outcome.kind === "partial" && isWhole(was.outcome)
            ? { ...was, refreshFailed: true }
            : {
                rows: outcome.rows,
                outcome,
                readAt: Date.now(),
                failure: null,
                refreshFailed: false,
              }
        );
      } catch (e) {
        if (!isCurrentQuestion()) return;
        const failure = operationsErrorReading(e);
        update((was) => ({ ...was, failure, refreshFailed: true }));
      }
    },
    [query, order, question, active, intervalMs, maxPages]
  );

  const { refresh } = useGuardedPoll({ read, intervalMs });
  return { ...answer, refresh };
}

const TALLY_INTERVAL_MS = 60_000;

/** coord's count per status: one quick read, whatever the size of the list. */
export function useTally(): { tally: Tally; refresh: () => Promise<unknown> } {
  const [tally, setTally] = useState<Tally>({ state: "pending" });
  const read = useCallback(
    async ({ isNewest, isCurrentQuestion }: ReadGuard) => {
      try {
        const overview = await fetchPlansOverview(COORD_DASHBOARD_POLL_OPTIONS);
        if (isNewest()) setTally({ state: "loaded", overview });
      } catch {
        if (isCurrentQuestion()) setTally({ state: "failed" });
      }
    },
    []
  );
  const { refresh } = useGuardedPoll({ read, intervalMs: TALLY_INTERVAL_MS });
  return { tally, refresh };
}

export type BlockState = BlockReading | "failed";

/** Two at a time: each is a request of its own, and coord serves everyone. */
const REASON_READERS = 2;

/**
 * Why each of these blocked units is blocked. The list does not carry it, so
 * each unit's history is read once, and again only when the unit changed. A
 * read that failed is tried again in the next `round` (each read of the list).
 */
export function useBlockReasons(
  rows: readonly CoordPlanRow[],
  round: number | null
): ReadonlyMap<string, BlockState> {
  const [known, setKnown] = useState<
    ReadonlyMap<string, { of: string; block: BlockState }>
  >(() => new Map());
  const versionOf = (r: CoordPlanRow) => `${r.slug}@${r.updated_at ?? ""}`;
  const wanted = rows.map(versionOf).join("\n");

  useEffect(() => {
    let live = true;
    const queue = rows.filter((r) => {
      const found = known.get(r.slug);
      return found?.of !== versionOf(r) || found.block === "failed";
    });
    const reader = async () => {
      for (let row = queue.shift(); live && row; row = queue.shift()) {
        const { slug } = row;
        const of = versionOf(row);
        let block: BlockState;
        try {
          const unit = await fetchPlan(slug, COORD_DASHBOARD_POLL_OPTIONS);
          block = readBlock(row, unit.recent_history ?? []);
        } catch {
          block = "failed";
        }
        setKnown((was) => {
          // A reason that was read stands until a newer one is; the unit is
          // asked about again in the next round.
          if (block === "failed" && typeof was.get(slug)?.block === "object") {
            return was;
          }
          return new Map(was).set(slug, { of, block });
        });
      }
    };
    for (let i = 0; i < REASON_READERS; i += 1) void reader();
    return () => {
      live = false;
    };
    // `known` is left out on purpose: it is what this effect fills.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [wanted, round]);

  return useMemo(() => {
    const bySlug = new Map<string, BlockState>();
    for (const row of rows) {
      const found = known.get(row.slug);
      if (found !== undefined) bySlug.set(row.slug, found.block);
    }
    return bySlug;
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [known, wanted]);
}

function openQuestionIds(
  body: unknown
): { ids: string[]; whole: boolean } | null {
  const inbox = readPendingInbox(body);
  if (inbox === null) return null;
  const rows = Object.values(inbox).filter(Array.isArray).flat();
  return {
    ids: rows
      .map((r: { question_id?: unknown }) => r.question_id)
      .filter((id): id is string => typeof id === "string"),
    whole: inbox.whole,
  };
}

/** Is the question a block names still open? By the first part of its id. */
export type QuestionState =
  | { state: "open"; id: string }
  /** Answered or withdrawn: every open question was read, and it is not there. */
  | { state: "gone" }
  | { state: "reading" }
  | { state: "unknown" };

/**
 * The open questions, read only when a block `named` one. A text can be older
 * than the answer, so the page never says from the text alone that something
 * waits for the operator. Give the names once they are all known: each new
 * set is a new read.
 */
export function useNamedQuestions(
  named: readonly string[],
  round: number | null
): (id: string) => QuestionState {
  const [read, setRead] = useState<{
    names: string;
    answer: { ids: string[]; whole: boolean } | null;
  } | null>(null);
  const names = [...new Set(named)].sort().join();
  useEffect(() => {
    if (names === "") return;
    let live = true;
    const settle = (answer: { ids: string[]; whole: boolean } | null) => {
      if (live) setRead({ names, answer });
    };
    fetchPendingAgentQuestions(
      { limit: PENDING_INBOX_LIMIT },
      COORD_DASHBOARD_POLL_OPTIONS
    ).then(
      (body) => settle(openQuestionIds(body)),
      () => settle(null)
    );
    return () => {
      live = false;
    };
  }, [names, round]);

  return useCallback(
    (name) => {
      // A question newer than the read would look answered.
      if (!read?.names.split(",").includes(name)) return { state: "reading" };
      if (read.answer === null) return { state: "unknown" };
      const id = read.answer.ids.find((known) => known.startsWith(name));
      if (id !== undefined) return { state: "open", id };
      return { state: read.answer.whole ? "gone" : "unknown" };
    },
    [read]
  );
}

"use client";

import { useCallback, useMemo, useRef, useState } from "react";
import {
  useGuardedPoll,
  type ReadGuard,
} from "@/components/admin/coord/useGuardedPoll";
import { httpStatusOf } from "@/components/admin/coord/httpStatus";
import { COORD_DASHBOARD_POLL_OPTIONS as ONCE } from "@/components/operations/coordPollError";
import { fetchAgentQuestion } from "@/lib/api/operations/agentQuestions";
import {
  fetchGatesList,
  gatesListEnvelope,
} from "@/lib/api/operations/coordGates";
import { fetchPlanProgress } from "@/lib/api/operations/coordPlanProgress";
import {
  fetchPlanDelivery,
  fetchPlans,
  planRowsOf,
  type PlanDeliveryResponse,
} from "@/lib/api/operations/coordPlans";
import type { LivePlanRow } from "@/app/(app)/admin/coord/plans/planList";
import { workingSession } from "@/app/(app)/admin/coord/plans/planList";
import { isOpenGate } from "./gateRoles";
import { readPlanProgress, type PlanProgress } from "./readPlanProgress";
import {
  NOT_READ,
  READING,
  read,
  servedPart,
  valueOf,
  type AskedQuestion,
  type GateRow,
  type Part,
  type PlanGates,
  type PlanProgressAnswer,
  type PlanProgressInput,
  type PlanRecord,
  type WorkingNow,
} from "./types";
import { partOf, WAITING, type Slot } from "./useSlot";
import { msOf } from "./words";

export const PLAN_POLL_MS = 60_000;
/** The most gates coord returns at once. */
const MOST_GATES = 500;

interface Reads {
  record: Slot<PlanDeliveryResponse | "no_such_plan">;
  gates: Slot<PlanGates>;
  answer: Slot<PlanProgressAnswer | "not_served">;
  workingNow: Slot<WorkingNow[]>;
  questions: ReadonlyMap<string, Slot<AskedQuestion>>;
  now: number;
}

const nothingRead = (): Reads => ({
  record: WAITING,
  gates: WAITING,
  answer: WAITING,
  workingNow: WAITING,
  questions: new Map(),
  now: Date.now(),
});

type SlotKey = "record" | "gates" | "answer" | "workingNow";

async function readRecord(
  slug: string
): Promise<PlanDeliveryResponse | "no_such_plan"> {
  try {
    return await fetchPlanDelivery(slug, ONCE);
  } catch (err) {
    if (httpStatusOf(err) === 404) return "no_such_plan";
    throw err;
  }
}

/** An older server ignores the name and answers with the gates of every plan. */
async function readGates(slug: string): Promise<PlanGates> {
  const { rows, truncated, total } = gatesListEnvelope(
    await fetchGatesList(ONCE, {
      workUnitSlug: slug,
      includeArchived: true,
      limit: MOST_GATES,
    })
  );
  if (rows.some((g) => g.work_unit_slug !== slug))
    throw new Error("The answer holds gates of other plans.");
  return {
    rows,
    // An older server does not say it: then a full page may not be all.
    complete:
      truncated !== true &&
      (total === null ? rows.length < MOST_GATES : total <= rows.length),
  };
}

async function readAnswer(
  slug: string
): Promise<PlanProgressAnswer | "not_served"> {
  try {
    return await fetchPlanProgress(slug, ONCE);
  } catch (err) {
    if (httpStatusOf(err) === 404) return "not_served";
    throw err;
  }
}

/** Who reports work now, from the plan's row in the list. */
async function readWorkingNow(slug: string): Promise<WorkingNow[]> {
  const body = await fetchPlans(
    new URLSearchParams({
      slug_prefix: slug,
      include_live_sessions: "true",
      resolve_session_names: "true",
      limit: "20",
    }),
    ONCE
  );
  const row = planRowsOf(body).find((r) => r.slug === slug) as
    | LivePlanRow
    | undefined;
  if (!row?.live_sessions) throw new Error("The list does not name this plan.");
  return row.live_sessions.map((s) => {
    const { id, name, lastSeen } = workingSession(s);
    return {
      session_id: id,
      name: id === null ? null : name,
      reported_at: lastSeen ?? "",
    };
  });
}

function questionIds(gates: readonly GateRow[]): string[] {
  return [
    ...new Set(
      gates.flatMap((g) => {
        const id = g.predicate.question_id;
        return isOpenGate(g) && typeof id === "string" ? [id] : [];
      })
    ),
  ];
}

async function readQuestion(id: string): Promise<AskedQuestion> {
  const row = (await fetchAgentQuestion(id, ONCE)) as {
    question_id?: string;
    question?: string;
    audience?: string | null;
    responded_at?: string | null;
    withdrawn_at?: string | null;
  } | null;
  if (row?.question_id !== id || typeof row.question !== "string")
    throw new Error("The answer is not about this question.");
  return {
    text: row.question,
    forOperator: row.audience === "operator",
    open: !row.responded_at && !row.withdrawn_at,
    withdrawn: !row.responded_at && !!row.withdrawn_at,
  };
}

function pick<T, U>(part: Part<T>, of: (value: T) => U | null | undefined) {
  if (part.state !== "read") return part;
  const value = of(part.value);
  return value === null || value === undefined ? NOT_READ : read(value);
}

export function inputOf(slug: string, reads: Reads): PlanProgressInput {
  const record =
    reads.record.value === "no_such_plan"
      ? NOT_READ
      : partOf(reads.record as Slot<PlanDeliveryResponse>);
  const answer =
    reads.answer.value === "not_served"
      ? NOT_READ
      : partOf(reads.answer as Slot<PlanProgressAnswer>);
  return {
    slug,
    now: reads.now,
    record: pick<PlanDeliveryResponse, PlanRecord>(record, (r) =>
      r.work_unit
        ? {
            unit: r.work_unit,
            history: r.recent_history ?? null,
            documentStatus: r.document_status ?? null,
            // A server that does not say it did not look either.
            documentRead: r.document_status_read === true,
          }
        : null
    ),
    proof: pick(record, (r) => (r.delivery_error ? null : r.delivery)),
    citations: pick(record, (r) => (r.citations_error ? null : r.citations)),
    gates: partOf(reads.gates),
    answer,
    // Coord's answer names them itself. Only without it is the list asked.
    workingNow:
      answer.state === "not_read"
        ? partOf(reads.workingNow)
        : answer.state === "reading"
          ? READING
          : NOT_READ,
    questions: new Map(
      questionIds(reads.gates.value?.rows ?? []).map((id) => [
        id,
        partOf(reads.questions.get(id) ?? WAITING),
      ])
    ),
  };
}

function workingTimes({ answer, workingNow }: PlanProgressInput): number[] {
  const working =
    servedPart(answer, "working_now")?.items ?? valueOf(workingNow) ?? [];
  return working.flatMap((w) => msOf(w.reported_at) ?? []);
}

export interface PlanReading {
  progress: PlanProgress;
  /** No plan of this project has the name. */
  unknown: boolean;
  /** The plan's record has not come back yet, good or bad. */
  recordOnTheWay: boolean;
  /** When each session that works now has reported. */
  workingAt: number[];
  /** What could not be read and for which nothing older is shown, in words. */
  missing: string[];
  /** A refresh failed, so at least one part is older than it should be. */
  late: boolean;
  /** Everything shown was read at this time or later. */
  readAt: number | null;
  /** The plan as the start form takes it. */
  record: PlanRecord | null;
  now: number;
  refresh(): Promise<unknown>;
}

const SLOTS: readonly SlotKey[] = ["record", "gates", "answer", "workingNow"];

const PART_NAMES: Record<SlotKey, string> = {
  record: "the plan's record",
  gates: "what it waits for",
  answer: "coord's summary of its sessions, pull requests and dates",
  workingNow: "who works on it now",
};

const PROOF = "the proof of its phases";
const CITED = "its pull requests";
const OWN_TEXT = "the status in its own text";
const A_QUESTION = "a question it waits for";

/** How the sentences of a plan's state begin when they name such a part. */
const SAID_AS: Readonly<Record<string, string>> = {
  [PART_NAMES.record]: "Its record could not be read",
  [PART_NAMES.gates]: "What it waits for could not be read",
  [PART_NAMES.workingNow]: "Whether a session works on it now",
  [PROOF]: "Whether its phases are confirmed could not be read",
  [CITED]: "Its pull requests could not be read",
  [OWN_TEXT]: "What its own text says about it could not be read",
  [A_QUESTION]: "Whether it waits for you could not be read",
};

/** The missing parts that the state does not name itself. */
export function missingBeside({
  missing,
  progress,
}: Pick<PlanReading, "missing" | "progress">): string[] {
  const said = [progress.state.sentence, ...progress.state.detail].join(" ");
  return missing.filter((name) => {
    const words = SAID_AS[name];
    return words === undefined || !said.includes(words);
  });
}

/** Coord's answer names the questions itself. Only without them is each one
 *  asked for, and only then does it matter whether that worked. */
const asksForQuestions = ({ answer }: PlanProgressInput): boolean =>
  servedPart(answer, "decisions") === null;

/** The parts that are missing, by what a reader knows them as */
function missingParts(
  reads: Reads,
  input: PlanProgressInput,
  used: readonly SlotKey[]
): string[] {
  const { record } = input;
  const gone = (part: Part<unknown>) => part.state === "not_read";
  return [
    ...used
      .filter((key) => reads[key].failed && reads[key].value === null)
      .map((key) => PART_NAMES[key]),
    ...(record.state === "read"
      ? [
          gone(input.proof) && PROOF,
          gone(input.citations) && CITED,
          !record.value.documentRead && OWN_TEXT,
        ]
      : []),
    asksForQuestions(input) &&
      [...input.questions.values()].some(gone) &&
      A_QUESTION,
  ].filter((name): name is string => name !== false);
}

/**
 * Reads one plan. Every part has its own state, so a part that fails or is
 * slow leaves the others: a refresh that fails keeps the last good answer.
 */
export function usePlanProgress(slug: string): PlanReading {
  const [reads, setReads] = useState<Reads>(nothingRead);
  /** No plan has this name: then only that is asked again. */
  const unknown = useRef(false);

  const readAll = useCallback(
    async (guard: ReadGuard) => {
      async function settle<K extends SlotKey>(
        key: K,
        reading: Promise<NonNullable<Reads[K]["value"]>>
      ): Promise<Reads[K]["value"]> {
        try {
          const value = await reading;
          if (guard.isNewest())
            setReads((r) => ({
              ...r,
              now: Date.now(),
              [key]: { value, at: Date.now(), failed: false },
            }));
          return value;
        } catch {
          if (guard.isNewest())
            setReads((r) => ({
              ...r,
              now: Date.now(),
              [key]: { ...r[key], failed: true },
            }));
          return null;
        }
      }
      async function settleQuestion(id: string) {
        const put = (of: (old: Slot<AskedQuestion>) => Slot<AskedQuestion>) =>
          setReads((r) => ({
            ...r,
            questions: new Map(r.questions).set(
              id,
              of(r.questions.get(id) ?? WAITING)
            ),
          }));
        try {
          const value = await readQuestion(id);
          if (guard.isNewest())
            put(() => ({ value, at: Date.now(), failed: false }));
        } catch {
          if (guard.isNewest()) put((old) => ({ ...old, failed: true }));
        }
      }
      const record = settle("record", readRecord(slug)).then((r) => {
        if (r !== null && guard.isCurrentQuestion())
          unknown.current = r === "no_such_plan";
        return r;
      });
      if (unknown.current) {
        const found = await record;
        if (found === null || unknown.current || !guard.isNewest()) return;
        // It is there now. What a plan that was not there had says nothing.
        setReads(({ record: mine }) => ({ ...nothingRead(), record: mine }));
      }
      const gates = settle("gates", readGates(slug));
      const answer = settle("answer", readAnswer(slug)).then(async (a) => {
        // What coord's answer does not say, older reads say in part.
        const served = a === "not_served" ? null : a;
        if (!guard.isCurrentQuestion()) return;
        await Promise.all([
          served ?? settle("workingNow", readWorkingNow(slug)),
          gates.then(async (g) => {
            // Without the gates nobody knows what is asked: the last answers stay.
            if (g === null || !guard.isCurrentQuestion()) return;
            if (served?.decisions.state === "read") return;
            await Promise.all(questionIds(g.rows).map(settleQuestion));
          }),
        ]);
      });
      await Promise.all([record, gates, answer]);
    },
    [slug]
  );

  const { refresh } = useGuardedPoll({
    read: readAll,
    intervalMs: PLAN_POLL_MS,
    onQuestionChange: useCallback(() => {
      unknown.current = false;
      setReads(nothingRead());
    }, []),
  });

  return useMemo(() => {
    const input = inputOf(slug, reads);
    const used = SLOTS.filter(
      (key) => key !== "workingNow" || input.answer.state === "not_read"
    );
    const asked = asksForQuestions(input)
      ? [...input.questions.keys()].flatMap(
          (id) => reads.questions.get(id) ?? []
        )
      : [];
    const unknown = reads.record.value === "no_such_plan";
    // Of an address without a plan only the record is read again.
    const shown = unknown
      ? [reads.record]
      : [...used.map((key) => reads[key]), ...asked];
    const times = shown.flatMap((slot) => slot.at ?? []);
    return {
      progress: readPlanProgress(input),
      unknown,
      recordOnTheWay: input.record.state === "reading",
      workingAt: workingTimes(input),
      missing: missingParts(reads, input, used),
      late: shown.some((slot) => slot.failed && slot.value !== null),
      readAt: times.length > 0 ? Math.min(...times) : null,
      record: input.record.state === "read" ? input.record.value : null,
      now: reads.now,
      refresh,
    };
  }, [slug, reads, refresh]);
}

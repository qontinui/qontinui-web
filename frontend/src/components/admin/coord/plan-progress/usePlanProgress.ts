"use client";

import { useCallback, useMemo, useState } from "react";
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
import { isOpenGate } from "./gateRoles";
import { readPlanProgress, type PlanProgress } from "./readPlanProgress";
import {
  NOT_READ,
  READING,
  read,
  type AskedQuestion,
  type GateRow,
  type Part,
  type PlanGates,
  type PlanProgressAnswer,
  type PlanProgressInput,
  type PlanRecord,
  type WorkingNow,
} from "./types";

export const PLAN_POLL_MS = 60_000;
/** The most gates coord returns at once. */
const MOST_GATES = 500;

/** One read: its last good answer, and whether the newest try failed. */
interface Slot<T> {
  value: T | null;
  at: number | null;
  failed: boolean;
}

interface Reads {
  record: Slot<PlanDeliveryResponse | "no_such_plan">;
  gates: Slot<PlanGates>;
  answer: Slot<PlanProgressAnswer | "not_served">;
  workingNow: Slot<WorkingNow[]>;
  questions: ReadonlyMap<string, Part<AskedQuestion>>;
  now: number;
}

const WAITING: Slot<never> = { value: null, at: null, failed: false };

const nothingRead = (): Reads => ({
  record: WAITING,
  gates: WAITING,
  answer: WAITING,
  workingNow: WAITING,
  questions: new Map(),
  now: Date.now(),
});

export type SlotKey = "record" | "gates" | "answer" | "workingNow";

function partOf<T>(slot: Slot<T>): Part<T> {
  if (slot.value !== null) return read(slot.value);
  return slot.failed ? NOT_READ : READING;
}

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
    complete: truncated !== true && (total === null || total <= rows.length),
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

interface LiveSession {
  agent_session_id?: string | null;
  session_name?: string | null;
  updated_at?: string | null;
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
    | { live_sessions?: LiveSession[] | null }
    | undefined;
  if (!row?.live_sessions) throw new Error("The list does not name this plan.");
  return row.live_sessions.flatMap((s) =>
    s.updated_at
      ? [
          {
            session_id: s.agent_session_id ?? null,
            name: s.session_name ?? null,
            reported_at: s.updated_at,
          },
        ]
      : []
  );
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

async function readQuestion(id: string): Promise<Part<AskedQuestion>> {
  try {
    const row = (await fetchAgentQuestion(id)) as {
      question_id?: string;
      question?: string;
      audience?: string | null;
      responded_at?: string | null;
      withdrawn_at?: string | null;
    } | null;
    if (row?.question_id !== id || typeof row.question !== "string")
      return NOT_READ;
    return read({
      text: row.question,
      forOperator: row.audience === "operator",
      open: !row.responded_at && !row.withdrawn_at,
    });
  } catch {
    return NOT_READ;
  }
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
            history: r.recent_history ?? [],
            documentStatus: r.document_status ?? null,
          }
        : null
    ),
    proof: pick(record, (r) => r.delivery),
    citations: pick(record, (r) => r.citations),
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
        reads.questions.get(id) ?? READING,
      ])
    ),
  };
}

export interface PlanReading {
  progress: PlanProgress;
  /** No plan of this project has the name. */
  unknown: boolean;
  /** The parts of which nothing has come back yet, good or bad. */
  onTheWay: ReadonlySet<SlotKey>;
  /** The parts that could not be read and for which nothing older is shown. */
  missing: ReadonlySet<SlotKey | "proof" | "citations">;
  /** A refresh failed, so at least one part is older than it should be. */
  late: boolean;
  /** Everything shown was read at this time or later. */
  readAt: number | null;
  /** Coord's read for one plan is served, so its sessions are known. */
  served: boolean;
  /** The plan as the start form takes it. */
  record: PlanRecord | null;
  now: number;
  refresh(): Promise<unknown>;
}

const SLOTS: readonly SlotKey[] = ["record", "gates", "answer", "workingNow"];

/**
 * Reads one plan. Every part has its own state, so a part that fails or is
 * slow leaves the others: a refresh that fails keeps the last good answer.
 */
export function usePlanProgress(slug: string): PlanReading {
  const [reads, setReads] = useState<Reads>(nothingRead);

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
          if (guard.isCurrentQuestion())
            setReads((r) => ({
              ...r,
              now: Date.now(),
              [key]: { ...r[key], failed: true },
            }));
          return null;
        }
      }
      const gates = settle("gates", readGates(slug));
      const answer = settle("answer", readAnswer(slug)).then(async (a) => {
        // What coord's answer does not say, older reads say in part.
        const served = a === "not_served" ? null : a;
        await Promise.all([
          served ?? settle("workingNow", readWorkingNow(slug)),
          gates.then(async (g) => {
            if (served?.decisions.state === "read") return;
            const ids = questionIds(g?.rows ?? []);
            const questions = new Map(
              await Promise.all(
                ids.map(async (id) => [id, await readQuestion(id)] as const)
              )
            );
            if (guard.isNewest()) setReads((r) => ({ ...r, questions }));
          }),
        ]);
      });
      await Promise.all([settle("record", readRecord(slug)), gates, answer]);
    },
    [slug]
  );

  const { refresh } = useGuardedPoll({
    read: readAll,
    intervalMs: PLAN_POLL_MS,
    onQuestionChange: useCallback(() => setReads(nothingRead()), []),
  });

  return useMemo(() => {
    const input = inputOf(slug, reads);
    const used = SLOTS.filter(
      (key) => key !== "workingNow" || input.workingNow.state !== "not_read"
    );
    const missing = new Set<SlotKey | "proof" | "citations">(
      SLOTS.filter((key) => reads[key].failed && reads[key].value === null)
    );
    if (input.record.state === "read") {
      if (input.proof.state === "not_read") missing.add("proof");
      if (input.citations.state === "not_read") missing.add("citations");
    }
    const times = used.flatMap((key) => reads[key].at ?? []);
    return {
      progress: readPlanProgress(input),
      unknown: reads.record.value === "no_such_plan",
      onTheWay: new Set(
        SLOTS.filter((key) => reads[key].value === null && !reads[key].failed)
      ),
      missing,
      late: used.some((key) => reads[key].failed && reads[key].value !== null),
      readAt: times.length > 0 ? Math.min(...times) : null,
      served:
        reads.answer.value !== null && reads.answer.value !== "not_served",
      record: input.record.state === "read" ? input.record.value : null,
      now: reads.now,
      refresh,
    };
  }, [slug, reads, refresh]);
}

/**
 * What a plan asks the operator: open approvals that only they may give, and
 * open questions addressed to them.
 */

import { isByHandJob } from "@/app/(app)/admin/coord/gates/byHand";
import { isOpenGate } from "./gateRoles";
import type { OpenAsk } from "./planFacts";
import type { WaitReading } from "./starts";
import {
  eitherPart,
  mapPart,
  partOfAnswer,
  servedPart,
  valueOf,
  type Ask,
  type GateRow,
  type Part,
  type PlanProgressInput,
} from "./types";
import type { Wait } from "./waits";
import { msOf, withoutMarks } from "./words";

export function askWords(a: Ask): Omit<OpenAsk, "then"> {
  const ofApproval = isByHandJob(a.text) ? "job" : "approval";
  return {
    kind: a.kind === "question" ? "question" : ofApproval,
    text: withoutMarks(a.text),
    since: msOf(a.since),
  };
}

/** What the button to it says. */
export const askVerb = (a: Pick<OpenAsk, "kind">): string =>
  ({
    question: "Answer",
    approval: "Open the approval",
    job: "Open the job",
  })[a.kind];

/** The wait that one of the operator's decisions ends. */
export function waitOfAsk(a: Ask, waits: WaitReading | null): Wait | undefined {
  return waits?.waits.find((w) =>
    w.gates.some((g) =>
      a.gate_id !== null
        ? g.gate_id === a.gate_id
        : g.predicate.question_id === a.question_id
    )
  );
}

/** What one gate asks the operator; null when it asks nothing, or somebody else. */
function askOfGate(
  g: GateRow,
  questions: PlanProgressInput["questions"]
): Ask | null {
  const ask = {
    gate_id: g.gate_id,
    phase_name: g.phase_name ?? null,
    since: g.created_at ?? null,
  };
  const { kind, prompt, question_id: id } = g.predicate;
  if (kind === "operator_approval" && g.clearance_audience === "operator")
    return {
      ...ask,
      kind: "approval",
      text: typeof prompt === "string" ? prompt.trim() : "",
      question_id: null,
    };
  if (kind !== "question_answered" || typeof id !== "string") return null;
  const question = valueOf(questions.get(id) ?? { state: "not_read" });
  return question?.forOperator && question.open
    ? { ...ask, kind: "question", text: question.text, question_id: id }
    : null;
}

/** What the operator is asked, and what follows. */
export interface AskReading {
  ask: Ask;
  open: OpenAsk;
}

export interface AsksReading {
  /** The longest wait first. */
  items: AskReading[];
  /** "read" when these are all; else what became of the rest. */
  others: Part<unknown>["state"];
}

/** Until coord serves them they are read from the gates. Branch clean-ups ask
 *  the operator too, but not about this plan, so they are no wait of it. */
function asksOfGates(
  { gates, questions }: PlanProgressInput,
  waits: WaitReading | null
): Part<{ items: Ask[]; others: AsksReading["others"] }> {
  return mapPart(gates, ({ rows, complete }) => {
    const asking = rows.filter(
      (g) =>
        isOpenGate(g) &&
        !g.muted &&
        waits?.waits.some((w) => w.gates.includes(g))
    );
    const states = asking.flatMap(({ predicate: { question_id: id, kind } }) =>
      kind === "question_answered" && typeof id === "string"
        ? [questions.get(id)?.state ?? "not_read"]
        : []
    );
    const of = (state: AsksReading["others"]) => states.includes(state);
    return {
      items: asking.flatMap((g) => askOfGate(g, questions) ?? []),
      others: of("reading")
        ? "reading"
        : of("not_read") || !complete
          ? "not_read"
          : "read",
    };
  });
}

/** One question is one thing to answer, however many gates wait for it. */
function onceEach(asks: readonly Ask[]): Ask[] {
  const seen = new Set<string>();
  return asks.filter(({ question_id: id }) => {
    if (id === null) return true;
    if (seen.has(id)) return false;
    seen.add(id);
    return true;
  });
}

/** Those that are known stand there, also when others could not be read. */
export function readAsks(
  input: PlanProgressInput,
  waits: WaitReading | null
): Part<AsksReading> {
  const served = mapPart(partOfAnswer(input.answer, "decisions"), (d) => ({
    items: d.items,
    others: "read" as const,
  }));
  const allStarts =
    waits?.complete === true || servedPart(input.answer, "starts") !== null;
  return mapPart(
    eitherPart<{ items: Ask[]; others: AsksReading["others"] }>(
      served,
      asksOfGates(input, waits)
    ),
    ({ items, others }): AsksReading => ({
      others,
      items: onceEach(items)
        .map((ask): AskReading => {
          const follows = waitOfAsk(ask, waits)?.follows ?? "not_known";
          // A session can stand among the gates that were not read.
          const open = follows === "nothing" && !allStarts;
          const then = follows === "not_known" || open ? null : follows;
          return { ask, open: { ...askWords(ask), then } };
        })
        .sort(
          (a, b) => (a.open.since ?? Infinity) - (b.open.since ?? Infinity)
        ),
    })
  );
}

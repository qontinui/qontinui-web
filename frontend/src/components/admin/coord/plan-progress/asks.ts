/**
 * What a plan asks the operator: open approvals that only they may give, and
 * open questions addressed to them.
 */

import { isByHandJob } from "@/app/(app)/admin/coord/gates/byHand";
import { isOpenGate } from "./gateRoles";
import type { OpenAsk } from "./planFacts";
import type { WaitReading } from "./starts";
import {
  servedPart,
  valueOf,
  type Ask,
  type GateRow,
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
      text: String(prompt ?? ""),
      question_id: null,
    };
  if (kind !== "question_answered" || typeof id !== "string") return null;
  const question = valueOf(questions.get(id) ?? { state: "not_read" });
  return question?.forOperator && question.open
    ? { ...ask, kind: "question", text: question.text, question_id: id }
    : null;
}

/** Whether a question of this plan is for the operator is known only from its own record. */
export const questionsInReading = (input: PlanProgressInput): boolean =>
  !servedPart(input.answer, "decisions") &&
  [...input.questions.values()].some((q) => q.state === "reading");

/** What the operator is asked, and what follows. */
export interface AskReading {
  ask: Ask;
  open: OpenAsk;
}

/** The longest wait first; null when it is not known. */
export function readAsks(
  input: PlanProgressInput,
  waits: WaitReading | null
): AskReading[] | null {
  // Until coord serves them they are read from the gates. Branch clean-ups
  // ask the operator too, but not about this plan, so they are no wait of it.
  const served = servedPart(input.answer, "decisions");
  if (questionsInReading(input)) return null;
  const asks =
    served?.items ??
    valueOf(input.gates)
      ?.rows.filter((g) => isOpenGate(g) && !g.muted)
      .flatMap((g) => askOfGate(g, input.questions) ?? [])
      .filter((a) => waitOfAsk(a, waits) !== undefined);
  if (!asks) return null;
  return asks
    .map((ask): AskReading => {
      const follows = waitOfAsk(ask, waits)?.follows ?? "not_known";
      const then = follows === "not_known" ? null : follows;
      return { ask, open: { ...askWords(ask), then } };
    })
    .sort((a, b) => (a.open.since ?? 0) - (b.open.since ?? 0));
}

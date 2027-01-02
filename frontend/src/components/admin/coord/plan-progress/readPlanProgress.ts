/**
 * From what was read about a plan to what its page says.
 *
 * Nothing here fetches. A part that was not read stays "not known" all the
 * way to the sentence; it never turns into "none".
 */

import { planTitle } from "@/app/(app)/admin/coord/plans/planList";
import type { DeliveryView } from "@/lib/api/operations/coordPlans";
import {
  questionsInReading,
  readAsks,
  waitOfAsk,
  type AskReading,
} from "./asks";
import { blockedWords } from "./blockedWords";
import { readChanges, type Change } from "./changes";
import { startedAt } from "./gateRoles";
import { outlookOf } from "./outlook";
import { readPhases, type PhaseReading } from "./phaseState";
import { lastChangeWords, type PlanFacts } from "./planFacts";
import { planStateOf, type PlanState } from "./planState";
import {
  pullRequestWords,
  readPullRequests,
  type PlanPullRequest,
} from "./pullRequests";
import {
  incompleteInARow,
  readSessions,
  type SessionReading,
} from "./sessions";
import { readWaits, type WaitReading } from "./starts";
import { documentSays, statusKindOf } from "./statusWords";
import {
  servedPart,
  valueOf,
  type PlanProgressInput,
  type PlanRecord,
} from "./types";
import { later } from "./waits";
import { DAY, msOf, withoutMarks } from "./words";

/** Coord's own rule for a plan that stopped. */
const QUIET_AFTER = 14 * DAY;

/** What a plan's page says. Null for what was not read. */
export interface PlanProgress {
  title: string;
  state: PlanState;
  /** What the operator is asked, the longest wait first. */
  asks: AskReading[] | null;
  phases: PhaseReading;
  waits: WaitReading | null;
  pullRequests: PlanPullRequest[] | null;
  sessions: SessionReading | null;
  changes: Change[] | null;
  lastChangeAt: number | null;
}

const newest = (times: readonly (number | null)[]): number | null =>
  times.reduce<number | null>(later, null);

function lastChange(
  input: PlanProgressInput,
  record: PlanRecord | null,
  proof: DeliveryView | null
): number | null {
  const served = servedPart(input.answer, "last_change");
  if (served) return msOf(served.at);
  return newest([
    msOf(record?.unit.created_at),
    msOf(record?.unit.first_in_progress_at),
    ...(record?.history.map((h) => msOf(h.transitioned_at)) ?? []),
    ...(valueOf(input.gates)?.rows.map(startedAt) ?? []),
    ...(proof?.phases_attested_detail?.map((d) => msOf(d.attested_at)) ?? []),
  ]);
}

function statusOf(record: PlanRecord | null): PlanFacts["status"] {
  if (!record) return null;
  const word = record.unit.status ?? "";
  const kind = statusKindOf(word);
  const started = (s: string | null | undefined) =>
    statusKindOf(s) === "in_progress";
  return {
    kind,
    word,
    since:
      newest(
        record.history
          .filter((h) => h.to_status === word && h.from_status !== word)
          .map((h) => msOf(h.transitioned_at))
      ) ?? (kind === "shipped" ? msOf(record.unit.first_shipped_at) : null),
    wasStarted:
      !!record.unit.first_in_progress_at ||
      record.history.some((h) => started(h.from_status)),
  };
}

function blockedBecause(record: PlanRecord | null): string | null {
  if (!record) return null;
  const change = record.history.find((h) => h.to_status === "blocked");
  return blockedWords(change?.reason || record.unit.metadata?.blocked_on);
}

/** Coord's class where it is served, else worked out by the same rule. */
function isQuiet(
  input: PlanProgressInput,
  lastChangeAt: number | null,
  unfinished: PlanFacts["unfinished"]
): boolean | null {
  const served = servedPart(input.answer, "class");
  if (served) return served.class === "stalled";
  if (unfinished === null || lastChangeAt === null) return null;
  // Coord's answer decides it, so its own rule waits until that is there.
  if (input.answer.state === "reading") return null;
  return unfinished.length === 0 && input.now - lastChangeAt >= QUIET_AFTER;
}

/** Landed pull requests that do not say which phase they deliver. */
function landedWithoutPhase(
  input: PlanProgressInput,
  pullRequests: readonly PlanPullRequest[] | null,
  proof: DeliveryView | null
): number {
  const landed =
    pullRequests?.filter((p) => p.state === "landed" && !p.planTextOnly) ?? [];
  if (servedPart(input.answer, "pull_requests"))
    return landed.filter((p) => p.phases?.length === 0).length;
  // Coord cannot tell what is left exactly when none of them names a phase.
  return proof !== null && proof.phases_remaining === null ? landed.length : 0;
}

// ---------------------------------------------------------------------------

export function readPlanProgress(input: PlanProgressInput): PlanProgress {
  const record = valueOf(input.record);
  const proof = valueOf(input.proof);
  const gates = valueOf(input.gates);
  const inOrder = readWaits(input);
  const pullRequests = readPullRequests(input);
  const sessions = readSessions(input);
  const asks = readAsks(input, inOrder);
  const yours = new Set(
    asks?.flatMap(({ ask }) => waitOfAsk(ask, inOrder) ?? [])
  );
  const waits = inOrder && {
    ...inOrder,
    waits: [...yours, ...inOrder.waits.filter((w) => !yours.has(w))],
  };
  const phases = readPhases(record?.unit.metadata, proof, {
    waits,
    gates: gates?.rows ?? null,
    pullRequests,
    asksYou: (w) => yours.has(w),
  });
  const working =
    servedPart(input.answer, "working_now")?.items ?? valueOf(input.workingNow);
  const lastChangeAt = lastChange(input, record, proof);
  const unfinished =
    pullRequests
      ?.filter(
        (p) =>
          !p.planTextOnly &&
          p.number !== null &&
          (p.state === "open" || p.state === null)
      )
      .map((p) => ({ name: pullRequestWords(p), open: p.state === "open" })) ??
    null;
  const facts: PlanFacts = {
    now: input.now,
    reading:
      [
        input.record,
        input.proof,
        input.citations,
        input.gates,
        input.answer,
        input.workingNow,
      ].some((part) => part.state === "reading") || questionsInReading(input)
        ? "Reading the plan…"
        : null,
    status: statusOf(record),
    documentSays: documentSays(record?.documentStatus),
    confirmed: phases.confirmed,
    asks: asks?.map(({ open }) => open) ?? null,
    working:
      working?.flatMap((w) => {
        const at = msOf(w.reported_at);
        return at === null ? [] : [{ name: w.name, at }];
      }) ?? null,
    outlook: waits && outlookOf(waits, input.now),
    failedStart: waits?.failed ?? null,
    unfinished,
    landedWithoutPhase: landedWithoutPhase(input, pullRequests, proof),
    quiet: isQuiet(input, lastChangeAt, unfinished),
    lastChangeAt,
    lastChangeWas: lastChangeWords(servedPart(input.answer, "last_change")),
    // Those the gates started are not all of them, so they decide nothing.
    sessions: sessions?.all ? sessions.lines : null,
    unreadPlans: waits?.unreadDependencies ?? 0,
    blockedBecause: blockedBecause(record),
    incompleteSessions: incompleteInARow(sessions?.lines ?? []),
    untouched:
      sessions?.total === 0 &&
      (phases.confirmed?.confirmed ?? 0) === 0 &&
      pullRequests !== null &&
      pullRequests.every((p) => p.planTextOnly),
  };
  return {
    title: withoutMarks(planTitle(record?.unit.title, input.slug)),
    state: planStateOf(facts),
    asks,
    phases,
    waits,
    pullRequests,
    sessions,
    changes:
      record &&
      readChanges({
        history: record.history,
        pullRequests: pullRequests ?? [],
        proof,
        sessions: sessions?.lines ?? [],
      }),
    lastChangeAt,
  };
}

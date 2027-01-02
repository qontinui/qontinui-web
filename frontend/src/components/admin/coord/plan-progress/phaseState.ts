/**
 * How each phase of a plan stands: confirmed, or what was found about it.
 */

import type { DeliveryView } from "@/lib/api/operations/coordPlans";
import {
  CONFIRMED_BY,
  readProof,
  type ConfirmedPhases,
  type PhaseRef,
  type ReadPhase,
} from "./phaseProof";
import { pullRequestWords, type PlanPullRequest } from "./pullRequests";
import { NEVER, type SessionLine, type SessionReading } from "./sessions";
import type { WaitReading } from "./starts";
import type { Wait } from "./waits";
import { afterWhen, inSentence } from "./words";

export type PhaseStateKind =
  | "not_read"
  | "confirmed"
  | "needs_you"
  | "waiting"
  | "in_pull_request"
  | "landing_not_known"
  /** A pull request for it has landed, and coord does not count it yet. */
  | "landed"
  /** What it waits for can never happen. */
  | "cannot_happen"
  | "worked_on"
  | "pull_request_closed"
  | "nothing_recorded";

/** Everything that names a phase. */
interface FoundForPhase {
  waits: Wait[];
  pullRequests: PlanPullRequest[];
  sessions: SessionLine[];
}

interface Mark {
  state: PhaseStateKind;
  /** What stands beside the mark. */
  reason: string | null;
  /** How many more waits name this phase. */
  more: number;
  since: number | null;
  /** Sentences for the opened line. */
  explain: string[];
}

export interface PhaseLine extends PhaseRef, Mark, FoundForPhase {
  /** Its place in the plan: two phases can have the same number. */
  key: string;
}

export interface PhaseReading {
  /** What holds the phases is still on its way. */
  onTheWay: boolean;
  lines: PhaseLine[];
  /** Null when it is not known for every phase. */
  confirmed: ConfirmedPhases | null;
}

interface PhaseSources {
  waits: WaitReading | null;
  sessions: SessionReading | null;
  pullRequests: readonly PlanPullRequest[] | null;
  asksYou: (wait: Wait) => boolean;
  /** One of the three is still on its way. */
  onTheWay: boolean;
}

/** "Phase 4a" also goes by coord's number 4, unless another phase of the plan
 *  is the one with that number. */
function namesOf(p: ReadPhase, all: readonly ReadPhase[]): string[] {
  const index = String(p.index ?? "");
  return all.some((other) => other.number === index)
    ? [p.number]
    : [p.number, index];
}

function foundFor(names: readonly string[], s: PhaseSources): FoundForPhase {
  const isNamedIn = (phases: readonly string[] | null) =>
    phases?.some((phase) => names.includes(phase)) ?? false;
  return {
    waits: s.waits?.waits.filter((w) => isNamedIn(w.phases)) ?? [],
    pullRequests:
      s.pullRequests?.filter(
        (r) => !r.planTextOnly && (r.wholePlan || isNamedIn(r.phases))
      ) ?? [],
    sessions: s.sessions?.entries.filter((l) => isNamedIn(l.phases)) ?? [],
  };
}

function closedWords(r: PlanPullRequest): string {
  return `${pullRequestWords(r)} was closed ${
    r.replacedBy
      ? `and replaced by ${pullRequestWords(r.replacedBy)}`
      : "without landing"
  }`;
}

/** The mark of a phase that nothing confirms, the most useful one; null when
 *  nothing names the phase. */
function markOfFound(
  { waits, pullRequests, sessions }: FoundForPhase,
  asksYou: PhaseSources["asksYou"]
): (Pick<Mark, "state" | "reason"> & Partial<Mark>) | null {
  const open = waits.filter((w) => w.impossible === null);
  const yours = open.find(asksYou);
  if (yours)
    return {
      state: "needs_you",
      reason:
        yours.kind === "question" ? "waits for your answer" : "waits for you",
      since: yours.since,
    };
  const [first] = open;
  if (first)
    return {
      state: "waiting",
      reason: first.line,
      more: open.length - 1,
      since: first.since,
    };
  const thatIs = (state: PlanPullRequest["state"]) =>
    pullRequests.find((r) => r.state === state);
  const [openOne, unknown, landed] = [
    thatIs("open"),
    thatIs(null),
    thatIs("landed"),
  ];
  if (openOne)
    return {
      state: "in_pull_request",
      reason: `${pullRequestWords(openOne)} is open`,
    };
  if (unknown)
    return {
      state: "landing_not_known",
      reason: `whether ${pullRequestWords(unknown)} has landed is not known`,
    };
  if (landed)
    return {
      state: "landed",
      reason: `${pullRequestWords(landed)} has landed`,
      explain: ["Coord does not count that pull request as proof yet."],
    };
  const [dead] = waits;
  if (dead)
    return {
      state: "cannot_happen",
      reason: `${dead.line}, but ${dead.impossible}`,
      since: dead.since,
    };
  const working = sessions.find((l) => l.over !== true && l.end !== NEVER);
  const closed = thatIs("closed");
  if (closed && !working)
    return { state: "pull_request_closed", reason: closedWords(closed) };
  const session = working ?? sessions[0];
  return session
    ? {
        state: "worked_on",
        reason: `by ${inSentence(session.name) ?? "a session"}: ${session.end}`,
        since: session.startedAt,
      }
    : null;
}

/** The mark of a phase that nothing names. */
function markOfNothing(s: PhaseSources): Pick<Mark, "state"> & Partial<Mark> {
  if (
    !s.waits?.complete ||
    s.sessions === null ||
    s.pullRequests === null ||
    s.onTheWay
  )
    return {
      state: "not_read",
      reason: s.onTheWay
        ? "what holds it is still being read"
        : "not everything about it was read",
      explain: [
        `Nothing confirms this phase. ${s.onTheWay ? "What holds it is still being read." : "Not everything about it was read."}`,
      ],
    };
  // Only coord's answer about one plan says what its pull requests are for.
  const someNameNone = s.pullRequests.some(
    (r) => !r.planTextOnly && !r.wholePlan && r.phases === null
  );
  return {
    state: "nothing_recorded",
    explain: [
      "Nothing is recorded for this phase. It may still be done: a measurement or a decision leaves no pull request.",
      ...(someNameNone
        ? ["Which phases the plan's pull requests are for is not known."]
        : []),
    ],
  };
}

function markOf(
  by: ReadPhase["by"],
  found: FoundForPhase,
  s: PhaseSources
): Pick<Mark, "state"> & Partial<Mark> {
  if (by === "not_read")
    return {
      state: "not_read",
      reason: "whether it is confirmed is not known",
      explain: ["Whether this phase is confirmed could not be read."],
    };
  if (by === "nothing")
    return markOfFound(found, s.asksYou) ?? markOfNothing(s);
  const next = found.waits.find((w) => w.impossible === null);
  return {
    state: "confirmed",
    reason: next
      ? `more is planned: ${afterWhen(next.line)}`
      : CONFIRMED_BY[by],
    explain: [`Confirmed: ${CONFIRMED_BY[by]}.`],
  };
}

/** One line per phase, and the count of the confirmed ones. */
export function readPhases(
  metadata: Record<string, unknown> | null,
  proof: DeliveryView | null,
  sources: PhaseSources
): PhaseReading {
  const { phases, confirmed } = readProof(metadata, proof);
  return {
    onTheWay: sources.onTheWay,
    lines: phases.map((p, place): PhaseLine => {
      const found = foundFor(namesOf(p, phases), sources);
      return {
        key: String(place),
        number: p.number,
        name: p.name,
        reason: null,
        more: 0,
        since: null,
        explain: [],
        ...found,
        ...markOf(p.by, found, sources),
      };
    }),
    confirmed,
  };
}

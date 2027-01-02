/**
 * How far a plan got: one line per phase, and which of them are confirmed.
 *
 * "Confirmed" means a landed pull request names the phase, somebody recorded
 * proof for it, or one landed pull request covers the whole plan. A phase
 * that is not confirmed may still be done.
 */

import type { DeliveryView } from "@/lib/api/operations/coordPlans";
import { numberInName, phaseName, phasesNamedBy } from "./phaseLabels";
import type { PlanPullRequest } from "./pullRequests";
import type { GateRow } from "./types";
import type { WaitReading } from "./starts";
import type { Wait } from "./waits";
import { afterWhen, msOf, repoName } from "./words";

export interface PhaseRef {
  /** "10", "4b" or "B". */
  number: string;
  name: string;
}

interface DeclaredPhase extends PhaseRef {
  /** Coord's index; null for a phase with a letter. */
  index: number | null;
}

/** The phases a plan names, in the order of the plan. */
function declaredPhases(
  metadata: unknown,
  proof: DeliveryView | null
): DeclaredPhase[] {
  const meta = (metadata ?? {}) as Record<string, unknown>;
  const list = (key: string) =>
    Array.isArray(meta[key]) ? (meta[key] as Record<string, unknown>[]) : [];
  const numbered = list("phases").flatMap((p): DeclaredPhase[] =>
    typeof p?.index === "number"
      ? [
          {
            index: p.index,
            number: numberInName(String(p.name ?? "")) ?? String(p.index),
            name: phaseName(String(p.name ?? "")),
          },
        ]
      : []
  );
  const lettered = list("phase_labels").flatMap((p): DeclaredPhase[] =>
    typeof p?.label === "string"
      ? [
          {
            index: null,
            number: p.label,
            name: phaseName(String(p.name ?? "")),
          },
        ]
      : []
  );
  const declared = [...numbered, ...lettered];
  // Coord may know a phase whose name it never got.
  for (const index of proof?.phases_declared_indices ?? [])
    if (!declared.some((p) => p.index === index))
      declared.push({ index, number: String(index), name: "" });
  for (const label of proof?.phases_declared_labels ?? [])
    if (!declared.some((p) => p.number === label))
      declared.push({ index: null, number: label, name: "" });
  return declared;
}

/** What confirms a phase. */
export type Proof = "pull_request" | "whole_plan" | "recorded";

function proofOf(p: DeclaredPhase, proof: DeliveryView): Proof | null {
  const inList = (
    indexes: number[] | undefined,
    labels: string[] | undefined
  ) =>
    (p.index !== null && indexes?.includes(p.index)) ||
    labels?.includes(p.number);
  if (inList(proof.phases_delivered, proof.phases_delivered_labels))
    return "pull_request";
  if (inList(proof.phases_attested, proof.phases_attested_labels))
    return "recorded";
  return proof.phases_complete_scope === true ? "whole_plan" : null;
}

const CONFIRMED_BY: Record<Proof, string> = {
  pull_request: "a landed pull request names it",
  recorded: "proof was recorded for it",
  whole_plan: "one landed pull request covers the whole plan",
};

export interface PhaseProof extends DeclaredPhase {
  /** Whether it is confirmed, and by what. */
  words: string;
}

/** What confirms each phase, where nothing but the proof is shown. */
export function phaseProofs(
  metadata: unknown,
  proof: DeliveryView | null
): PhaseProof[] {
  return declaredPhases(metadata, proof).map((p) => {
    const by = proof && proofOf(p, proof);
    return {
      ...p,
      words:
        proof === null
          ? "Could not be read"
          : by === null
            ? "Not confirmed"
            : `Confirmed: ${CONFIRMED_BY[by]}`,
    };
  });
}

export interface ConfirmedPhases {
  /** How many phases the plan names. */
  declared: number;
  confirmed: number;
  /** The phases nothing confirms, in the order of the plan. A list of plans
   *  names only the first three. */
  left: PhaseRef[];
  /** One landed pull request covers the whole plan. */
  wholePlan: boolean;
}

export type PhaseStateKind =
  | "not_read"
  | "confirmed"
  | "needs_you"
  | "waiting"
  | "in_pull_request"
  | "worked_on"
  | "nothing_recorded";

export interface PhaseLine extends PhaseRef {
  state: PhaseStateKind;
  /** What stands beside the mark. */
  reason: string | null;
  /** How many more waits name this phase. */
  more: number;
  since: number | null;
  waits: Wait[];
  /** Sentences for the opened line. */
  explain: string[];
}

export interface PhaseReading {
  lines: PhaseLine[];
  /** Null when the proof was not read. */
  confirmed: ConfirmedPhases | null;
}

function byPhase<T>(items: readonly T[], of: (item: T) => readonly string[]) {
  return (phase: PhaseRef) =>
    items.filter((item) => of(item).includes(phase.number));
}

/** The gates that started a session, newest first. */
function startedFor(rows: readonly GateRow[]): GateRow[] {
  const at = (g: GateRow) =>
    msOf(g.continuation_consumed_at) ?? msOf(g.continuation_dispatched_at) ?? 0;
  return rows
    .filter((g) =>
      /^(?:spawned|work_completed|work_abandoned|work_unreported)$/.test(
        g.continuation_state ?? ""
      )
    )
    .sort((a, b) => at(b) - at(a));
}

const SESSION_WORDS: Readonly<Record<string, string>> = {
  work_completed: "a session reported it complete",
  work_abandoned: "a session gave up on it",
  work_unreported: "a session started and never reported",
  spawned: "a session started, no report yet",
};

interface PhaseSources {
  waits: WaitReading | null;
  gates: readonly GateRow[] | null;
  pullRequests: readonly PlanPullRequest[] | null;
  asksYou: (wait: Wait) => boolean;
}

function lineOf(
  p: DeclaredPhase,
  proof: DeliveryView | null,
  s: PhaseSources,
  waitsOf: (p: PhaseRef) => Wait[],
  sessionsOf: (p: PhaseRef) => GateRow[]
): PhaseLine {
  const waits = waitsOf(p);
  const [first] = waits;
  const line = (
    state: PhaseStateKind,
    reason: string | null,
    more: Partial<PhaseLine> = {}
  ): PhaseLine => ({
    number: p.number,
    name: p.name,
    state,
    reason,
    more: 0,
    since: null,
    waits,
    explain: [],
    ...more,
  });

  if (proof === null)
    return line("not_read", "whether it is confirmed is not known");
  const by = proofOf(p, proof);
  if (by !== null)
    return line(
      "confirmed",
      first ? `more is planned: ${afterWhen(first.line)}` : CONFIRMED_BY[by],
      { explain: [`Confirmed: ${CONFIRMED_BY[by]}.`] }
    );
  const yours = waits.find(s.asksYou);
  if (yours)
    return line(
      "needs_you",
      yours.kind === "question" ? "waits for your answer" : "waits for you",
      { since: yours.since }
    );
  if (first)
    return line("waiting", first.line, {
      more: waits.length - 1,
      since: first.since,
    });
  const open = s.pullRequests?.find(
    (r) => r.state === "open" && (r.wholePlan || r.phases?.includes(p.number))
  );
  if (open)
    return line(
      "in_pull_request",
      `#${open.number} in ${repoName(open.repo)} is open`
    );
  const [session] = sessionsOf(p);
  if (session)
    return line(
      "worked_on",
      SESSION_WORDS[session.continuation_state ?? ""] ?? null,
      {
        since:
          msOf(session.continuation_consumed_at) ??
          msOf(session.continuation_dispatched_at),
      }
    );
  if (s.waits === null || s.gates === null || s.pullRequests === null)
    return line("not_read", "not everything about it was read", {
      explain: [
        "Nothing confirms this phase. Not everything about it was read.",
      ],
    });
  return line("nothing_recorded", null, {
    explain: [
      "Nothing is recorded for this phase. It may still be done: a measurement or a decision leaves no pull request.",
    ],
  });
}

/** One line per phase, and the count of the confirmed ones. */
export function readPhases(
  metadata: unknown,
  proof: DeliveryView | null,
  sources: PhaseSources
): PhaseReading {
  const declared = declaredPhases(metadata, proof);
  const waitsOf = byPhase(
    sources.waits?.waits.filter((w) => w.impossible === null) ?? [],
    (w) => w.phases
  );
  const sessionsOf = byPhase(startedFor(sources.gates ?? []), (g) =>
    phasesNamedBy(g.phase_name)
  );
  const lines = declared.map((p) =>
    lineOf(p, proof, sources, waitsOf, sessionsOf)
  );
  if (proof === null) return { lines, confirmed: null };
  const left = lines.filter((l) => l.state !== "confirmed");
  return {
    lines,
    confirmed: {
      declared: lines.length,
      confirmed: lines.length - left.length,
      left: left.map(({ number, name }) => ({ number, name })),
      wholePlan: proof.phases_complete_scope === true,
    },
  };
}

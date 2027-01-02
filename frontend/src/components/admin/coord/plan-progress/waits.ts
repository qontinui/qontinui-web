/**
 * The things a plan waits for. A wait is one thing that must happen, however
 * many gates name it.
 */

import { gateVerdictGroupOf } from "@/app/(app)/admin/coord/gates/gateStatus";
import {
  checkWasGivenUp,
  conditionOf,
  couldNotBeChecked,
  whyItFailed,
  whyNotChecked,
  type Condition,
} from "./conditionWords";
import { isFailedGate, isOpenGate, leaderId, successorOf } from "./gateRoles";
import { phasesNamedBy } from "./phaseLabels";
import {
  servedPart,
  valueOf,
  type GateRow,
  type PlanProgressInput,
  type ServedPlanWait,
} from "./types";
import { afterWhen, dayAndTimeWords, durationWords, msOf } from "./words";

/** What happens when a wait has ended. */
export type Follows =
  | "session"
  /** A session starts when others have ended as well. */
  | "session_with_others"
  | "nothing"
  | "not_known";

export interface Wait extends Condition {
  /** Stands in brackets behind the line when another wait reads the same. */
  note: string | null;
  gates: GateRow[];
  /** The phases its gates are for. */
  phases: string[];
  since: number | null;
  /** When a paused wait is looked at again. */
  wakesAt: number | null;
  checkedAt: number | null;
  /** Why the last check could not run, as a sentence. */
  notChecked: string | null;
  /** Coord tried for a while and then stopped checking. */
  gaveUp: boolean;
  follows: Follows;
}

function newWait(condition: Condition): Wait {
  return {
    ...condition,
    note: null,
    gates: [],
    phases: [],
    since: null,
    wakesAt: null,
    checkedAt: null,
    notChecked: null,
    gaveUp: false,
    follows: "nothing",
  };
}

export const earlier = (a: number | null, b: number | null) =>
  a === null || (b !== null && b < a) ? b : a;
export const later = (a: number | null, b: number | null) =>
  a === null || (b !== null && b > a) ? b : a;

function plain(key: string, line: string, impossible: string | null = null) {
  return {
    key,
    kind: "other" as const,
    line,
    apart: null,
    dueAt: null,
    pullRequests: [],
    plan: null,
    explain: [],
    impossible,
  };
}

/** The waits of one plan, each thing once. */
export class WaitBook {
  readonly byId: ReadonlyMap<string, GateRow>;
  private readonly waits = new Map<string, Wait>();
  /** Null for a gate that has nothing left to wait for. */
  private readonly ofGate = new Map<string, Wait | null>();
  /** The gates on the way to the one that is looked at. */
  private readonly onTheWay = new Set<string>();
  private readonly otherPlans: ReadonlyMap<string, ServedPlanWait>;

  constructor(
    rows: readonly GateRow[],
    private readonly input: PlanProgressInput
  ) {
    this.byId = new Map(rows.map((g) => [g.gate_id, g]));
    this.otherPlans = new Map(
      servedPart(input.answer, "waits_for_plans")?.items.flatMap((p) =>
        p.gate_id === null ? [] : [[p.gate_id, p] as const]
      )
    );
  }

  /** The wait this gate stands for. */
  of(g: GateRow): Wait | null {
    const known = this.ofGate.get(g.gate_id);
    if (known !== undefined) return known;
    this.onTheWay.add(g.gate_id);
    const condition = this.conditionFor(g);
    this.onTheWay.delete(g.gate_id);
    const wait = condition && this.add(condition);
    this.ofGate.set(g.gate_id, wait);
    if (wait) addGate(wait, g);
    return wait;
  }

  /** The wait of a gate that coord names; it can be newer than what was read. */
  ofId(id: string): Wait[] {
    const g = this.byId.get(id);
    const wait = g
      ? this.of(g)
      : this.add(
          plain(`unread:${id}`, "Something happens that was not read yet")
        );
    return wait ? [wait] : [];
  }

  add(condition: Condition): Wait {
    const wait = this.waits.get(condition.key) ?? newWait(condition);
    this.waits.set(condition.key, wait);
    return wait;
  }

  /** Is the thing this gate names waited for already? */
  hasThingOf(g: GateRow): boolean {
    return this.waits.has(this.conditionFor(g)?.key ?? "");
  }

  /** All of them, the most important first. */
  sorted(): Wait[] {
    const waits = [...this.waits.values()].sort(byImportance);
    tellApart(waits);
    return waits;
  }

  /** What a gate waits for that follows another gate; null when that ended. */
  private followed(g: GateRow): Condition | null {
    const id = leaderId(g) ?? "";
    const named = this.byId.get(id);
    if (!named) return plain(`outside:${id}`, "A wait outside this plan ends");
    const leader = successorOf(named, this.byId);
    if (this.onTheWay.has(leader.gate_id))
      return plain(
        `circle:${leader.gate_id}`,
        "Another wait of this plan ends",
        "the two wait for each other"
      );
    const group = gateVerdictGroupOf(leader.verdict);
    if (group === "cleared") return null;
    if (isOpenGate(leader)) return this.of(leader);
    return plain(
      `gone:${id}`,
      "Another wait of this plan ends",
      group === "withdrawn"
        ? "that wait was called off"
        : "that wait can no longer end"
    );
  }

  /** The gate it counts from has ended, so the day is known. */
  private countedFrom(own: Condition, g: GateRow, ms: number): Condition {
    const named = this.byId.get(leaderId(g) ?? "");
    const endedAt = msOf(named && successorOf(named, this.byId).cleared_at);
    if (endedAt === null) return own;
    const dueAt = endedAt + ms;
    return { ...own, line: dayAndTimeWords(dueAt), dueAt, explain: [] };
  }

  private conditionFor(g: GateRow): Condition | null {
    if (g.predicate.kind === "gate_cleared") return this.followed(g);
    const question = g.predicate.question_id;
    const own = conditionOf(g, {
      slug: this.input.slug,
      phases: phasesNamedBy(g.phase_name),
      otherPlan: this.otherPlans.get(g.gate_id) ?? null,
      question:
        typeof question === "string"
          ? valueOf(this.input.questions.get(question) ?? { state: "not_read" })
          : null,
    });
    // The time of some dates counts from the end of another gate.
    const seconds = g.predicate.duration_secs;
    if (own.kind !== "date" || own.dueAt !== null || !leaderId(g)) return own;
    if (typeof seconds !== "number") return own;
    const first = this.followed(g);
    if (first === null) return this.countedFrom(own, g, seconds * 1000);
    if (seconds === 0) return first;
    return {
      ...own,
      line: `${durationWords(seconds * 1000)} after ${afterWhen(first.line)}`,
      dueAt: first.dueAt === null ? null : first.dueAt + seconds * 1000,
      impossible: first.impossible,
    };
  }
}

function addGate(wait: Wait, g: GateRow): void {
  wait.gates.push(g);
  for (const phase of phasesNamedBy(g.phase_name))
    if (!wait.phases.includes(phase)) wait.phases.push(phase);
  wait.since = earlier(wait.since, msOf(g.created_at));
  // It is paused only while every gate that waits for it is.
  const pauses = wait.gates.map((o) => msOf(o.snoozed_until) ?? 0);
  wait.wakesAt = Math.min(...pauses) || null;
  wait.checkedAt = later(wait.checkedAt, msOf(g.evaluated_at));
  if (isFailedGate(g)) {
    wait.gaveUp ||= checkWasGivenUp(g);
    wait.impossible ??= whyItFailed(g);
  } else if (couldNotBeChecked(g)) {
    wait.notChecked ??= whyNotChecked(g);
  }
}

const ORDER: readonly Condition["kind"][] = [
  "question",
  "approval",
  "date",
  "pull_request",
  "plan",
  "repository",
  "change",
];

/** What starts a session, then the rest. What the operator himself has to do
 *  goes before all of them, which `readPlanProgress` sees to. */
function byImportance(a: Wait, b: Wait): number {
  const rank = (w: Wait) => {
    const kind = ORDER.indexOf(w.kind);
    return (
      (w.follows === "nothing" ? 100 : 0) + (kind === -1 ? ORDER.length : kind)
    );
  };
  return (
    rank(a) - rank(b) ||
    (a.dueAt ?? Infinity) - (b.dueAt ?? Infinity) ||
    (a.since ?? 0) - (b.since ?? 0)
  );
}

/** Two different things must not read the same. */
function tellApart(waits: readonly Wait[]): void {
  const lines = new Map<string, Wait[]>();
  for (const w of waits) lines.set(w.line, [...(lines.get(w.line) ?? []), w]);
  for (const same of lines.values()) {
    if (same.length < 2) continue;
    const used = new Map<string, number>();
    for (const w of same) {
      const nth = (used.get(w.apart ?? "") ?? 0) + 1;
      used.set(w.apart ?? "", nth);
      w.note = [w.apart, nth > 1 || !w.apart ? `no. ${nth}` : null]
        .filter(Boolean)
        .join(", ");
    }
  }
}

/**
 * What a gate is for a plan: something it waits for, something that follows
 * its own status, or neither.
 */

import { approvalKindOf } from "@/app/(app)/admin/coord/gates/approvals";
import {
  gateVerdictGroupOf,
  isTerminalGateVerdict,
} from "@/app/(app)/admin/coord/gates/gateStatus";
import {
  deriveContinuationStatus,
  type ContinuationStatusInput,
} from "@/app/(app)/admin/coord/gates/continuationStatus";
import type { GateRow } from "./types";
import { HOUR, msOf } from "./words";

/** They call for help when something goes wrong. Nobody waits for them. */
const ALARMS: ReadonlySet<unknown> = new Set([
  "pr_ci_red",
  "pr_conflicting",
  "alert_open",
  "branch_reapable",
]);

export const isAlarm = (g: GateRow): boolean => ALARMS.has(g.predicate.kind);

/** Coord still looks at it. A verdict that this page does not know counts as
 *  one: else its start would be missing without a word. */
export function isOpenGate(g: GateRow): boolean {
  return !g.archived_at && !isTerminalGateVerdict(g.verdict);
}

export function hasEnded(g: GateRow): boolean {
  return gateVerdictGroupOf(g.verdict) === "cleared";
}

/** Failed, and nobody has put it away: what it waited for cannot happen. */
export function isFailedGate(g: GateRow): boolean {
  return !g.archived_at && gateVerdictGroupOf(g.verdict) === "failed";
}

/** A session follows this gate, and not only a note to somebody. Coord does
 *  not check a muted gate, so nothing follows that one. */
export function isForSession(g: GateRow): boolean {
  return !g.muted && (g.continuation_action ?? "run_skill") === "run_skill";
}

/** How coord's text begins for a gate that somebody ended by hand, or that a
 *  repair of coord ended. Coord starts nothing after these, on purpose. */
const ENDED_BY_FORCE =
  /^\s*(?:operator force-clear:|agent force-clear \(|backfilled by gate-doctor:)/;

function wasEndedByForce(g: GateRow): boolean {
  return hasEnded(g) && ENDED_BY_FORCE.test(g.verdict_reason ?? "");
}

/**
 * Coord says that a session starts after this gate. Its answer looks at the
 * start alone, so it stays true for a gate that failed or was called off.
 */
export function promisesSession(g: GateRow): boolean {
  return (
    g.continuation_will_dispatch === true &&
    isForSession(g) &&
    !wasEndedByForce(g)
  );
}

/** The gate ended, and its session is still to start. */
export function startIsDue(g: GateRow, now: number): boolean {
  return hasEnded(g) && promisesSession(g) && whyStartWasLost(g, now) === null;
}

/**
 * The gate ended and its session has not started, although the row still
 * promises it: why nobody starts it any more, or null while it can still
 * start. A start that another gate holds back is never lost.
 */
export function whyStartWasLost(g: GateRow, now: number): string | null {
  if (!hasEnded(g) || !promisesSession(g)) return null;
  if (g.dispatch_held_by?.length) return null;
  if (g.continuation_dispatched_at) return whyNobodyTookIt(g, now);
  // Coord tries nothing for a gate that it has put away. It starts a session
  // when the gate ends, and counts one that it has not sent out an hour later
  // as left behind (DEFAULT_UNACTIONED_ALERT_SECS in its
  // continuation_stall_watcher.rs). One it holds back itself is not lost.
  const endedAt = msOf(g.cleared_at);
  const lost =
    !!g.archived_at ||
    (!g.continuation_deferred_reason &&
      endedAt !== null &&
      now - endedAt > HOUR);
  return lost ? "coord stopped trying" : null;
}

/** The Gates page says with the same limits that a start which was sent to the
 *  computers is stuck. */
function whyNobodyTookIt(g: GateRow, now: number): string | null {
  switch (
    deriveContinuationStatus(g as ContinuationStatusInput, now)?.status.kind
  ) {
    case "dispatch_stalled":
      return "no computer took it";
    case "deferral_stuck":
      return `it was turned down ${g.continuation_deferred_count} times`;
    case "deferral_abandoned":
      return "it was turned down, and no computer looks at it any more";
    default:
      return null;
  }
}

/** The gate that stands for this one now. Coord can move a gate onto another
 *  pull request: then it calls the old one off and sets a new one. */
export function successorOf(
  g: GateRow,
  byId: ReadonlyMap<string, GateRow>,
  seen: ReadonlySet<GateRow> = new Set()
): GateRow {
  if (isOpenGate(g) || hasEnded(g) || seen.has(g)) return g;
  const next = g.lineage?.find((l) => l.direction === "superseded_by");
  const successor = byId.get(next?.replacement_gate_id ?? "");
  return successor ? successorOf(successor, byId, new Set([...seen, g])) : g;
}

/** When the session after this gate started; null when none did. */
export function startedAt(g: GateRow): number | null {
  return STARTED.test(g.continuation_state ?? "")
    ? (msOf(g.continuation_consumed_at) ?? msOf(g.continuation_dispatched_at))
    : null;
}

const STARTED =
  /^(?:claimed|spawned|work_completed|work_abandoned|work_unreported)$/;

function asText(value: unknown): string | null {
  return typeof value === "string" && value !== "" ? value : null;
}

/** The gate that this one waits for, or counts its time from. */
export function leaderId(g: GateRow): string | null {
  if (g.predicate.kind === "gate_cleared") return asText(g.predicate.gate_id);
  return g.predicate.kind === "time_elapsed"
    ? asText(g.predicate.since_gate)
    : null;
}

export type GateRole =
  | "wait"
  /** It ends when the plan itself has moved on, so the plan does not wait. */
  | "own_status"
  | "not_a_wait";

export function roleOf(
  g: GateRow,
  byId: ReadonlyMap<string, GateRow>,
  seen: ReadonlySet<string> = new Set()
): GateRole {
  const { kind } = g.predicate;
  if (g.muted || isAlarm(g)) return "not_a_wait";
  if (
    (kind === "unit_status" || kind === "unit_ready") &&
    g.predicate.work_unit_id === g.work_unit_id
  )
    return "own_status";
  if (kind === "operator_approval" && isBranchCleanUp(g)) return "not_a_wait";
  const named = byId.get(leaderId(g) ?? "");
  const leader = named && successorOf(named, byId);
  // Once the other one has ended, this one waits for a day like any other.
  const follows = leader && (isOpenGate(leader) || isAlarm(leader));
  if (follows && !seen.has(leader.gate_id)) {
    const role = roleOf(leader, byId, new Set([...seen, g.gate_id]));
    if (role !== "wait") return role;
  }
  return "wait";
}

/** Coord asks about finished branches with the same kind of gate. */
function isBranchCleanUp(g: GateRow): boolean {
  return (
    approvalKindOf(g as Parameters<typeof approvalKindOf>[0]) ===
    "branch-cleanup"
  );
}

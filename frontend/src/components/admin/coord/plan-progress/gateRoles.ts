/**
 * What a gate is for a plan: something it waits for, something that follows
 * its own status, or neither.
 */

import { approvalKindOf } from "@/app/(app)/admin/coord/gates/approvals";
import { gateVerdictGroupOf } from "@/app/(app)/admin/coord/gates/gateStatus";
import type { GateRow } from "./types";
import { HOUR, msOf } from "./words";

/** They call for help when something goes wrong. Nobody waits for them. */
const ALARMS: ReadonlySet<unknown> = new Set([
  "pr_ci_red",
  "pr_conflicting",
  "alert_open",
  "branch_reapable",
]);

export function isOpenGate(g: GateRow): boolean {
  const group = gateVerdictGroupOf(g.verdict);
  return !g.archived_at && (group === "pending" || group === "evaluating");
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

/**
 * Coord says that a session starts after this gate. Its answer looks at the
 * start alone, so it stays true for a gate that failed or was called off.
 */
export function promisesSession(g: GateRow): boolean {
  return g.continuation_will_dispatch === true && isForSession(g);
}

/** The gate ended, and its session is still to start. */
export function startIsDue(g: GateRow, now: number): boolean {
  return hasEnded(g) && promisesSession(g) && !startWasLost(g, now);
}

/**
 * The gate ended and its session was never sent, although the row still
 * promises it. A start that another gate holds back is never lost. Otherwise
 * coord tries nothing for a gate that it has put away. For the rest it tries
 * for an hour, and for a week where it holds the start back itself.
 */
export function startWasLost(g: GateRow, now: number): boolean {
  if (!hasEnded(g) || !promisesSession(g) || g.continuation_dispatched_at)
    return false;
  if (g.dispatch_held_by?.length) return false;
  if (g.archived_at) return true;
  const endedAt = msOf(g.cleared_at);
  return (
    !g.continuation_deferred_reason && endedAt !== null && now - endedAt > HOUR
  );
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
  if (g.muted || ALARMS.has(kind)) return "not_a_wait";
  if (
    (kind === "unit_status" || kind === "unit_ready") &&
    g.predicate.work_unit_id === g.work_unit_id
  )
    return "own_status";
  if (kind === "operator_approval" && isBranchCleanUp(g)) return "not_a_wait";
  const leader = byId.get(leaderId(g) ?? "");
  if (leader && !seen.has(leader.gate_id)) {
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

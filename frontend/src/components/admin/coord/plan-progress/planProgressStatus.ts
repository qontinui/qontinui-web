/**
 * The colours of a plan's state, of its phases and of what it waits for.
 *
 * The state's colour is worked out with its sentence in `planState.ts`, because
 * one state can have two: a start that is due is calm for an hour. So the
 * palette is keyed by the colour itself, and the word comes from the state.
 */
import type { AttentionMap } from "@/components/console/attention";
import {
  AUTHOR_RED,
  INERT,
  STATUS_BADGE_CLASS,
  UNKNOWN_AMBER,
  WAITING_AMBER,
  type RowStatus,
  type StatusPalette,
} from "@/components/console/statusRow";
import type { PhaseLine, PhaseStateKind } from "./phaseState";
import type { PlanState, Tone } from "./planState";
import type { Wait } from "./waits";

const DONE_GREEN = STATUS_BADGE_CLASS.merged;

export const PLAN_STATE_ATTENTION_BY_TONE: AttentionMap<Tone> = {
  red: "author",
  amber: "waiting",
  grey: "none",
  green: "none",
};

export const PLAN_STATE_CLASS: Record<Tone, string> = {
  red: AUTHOR_RED,
  amber: WAITING_AMBER,
  grey: INERT,
  green: DONE_GREEN,
};

export const PLAN_STATE_AUTHOR_GLYPH_TONES: ReadonlySet<Tone> = new Set([
  "red",
]);

export const PLAN_STATE_PALETTE: StatusPalette<Tone> = {
  badgeClass: PLAN_STATE_CLASS,
  authorGlyphKinds: PLAN_STATE_AUTHOR_GLYPH_TONES,
  doneGlyphKinds: new Set(["green"]),
};

export function planStatus(state: PlanState): RowStatus<Tone> {
  return {
    kind: state.tone,
    label: state.badge,
    reason: state.sentence,
    attention: PLAN_STATE_ATTENTION_BY_TONE[state.tone],
  };
}

export const PLAN_PHASE_ATTENTION_BY_STATE: AttentionMap<PhaseStateKind> = {
  not_read: "waiting",
  confirmed: "none",
  needs_you: "author",
  waiting: "waiting",
  in_pull_request: "waiting",
  landing_not_known: "waiting",
  landed: "none",
  // The state of the plan says whether anybody has to act on it.
  cannot_happen: "none",
  worked_on: "none",
  pull_request_closed: "none",
  nothing_recorded: "none",
};

export const PLAN_PHASE_CLASS: Record<PhaseStateKind, string> = {
  not_read: UNKNOWN_AMBER,
  confirmed: DONE_GREEN,
  needs_you: AUTHOR_RED,
  waiting: WAITING_AMBER,
  in_pull_request: WAITING_AMBER,
  landing_not_known: UNKNOWN_AMBER,
  landed: INERT,
  cannot_happen: INERT,
  worked_on: INERT,
  pull_request_closed: INERT,
  nothing_recorded: INERT,
};

export const PLAN_PHASE_AUTHOR_GLYPH_STATES: ReadonlySet<PhaseStateKind> =
  new Set(["needs_you"]);

export const PLAN_PHASE_PALETTE: StatusPalette<PhaseStateKind> = {
  badgeClass: PLAN_PHASE_CLASS,
  authorGlyphKinds: PLAN_PHASE_AUTHOR_GLYPH_STATES,
  doneGlyphKinds: new Set(["confirmed"]),
};

const PHASE_LABEL: Record<PhaseStateKind, string> = {
  not_read: "Not read",
  confirmed: "Confirmed",
  needs_you: "Needs you",
  waiting: "Waiting",
  in_pull_request: "In a pull request",
  landing_not_known: "Landing not known",
  landed: "Landed",
  cannot_happen: "Cannot happen",
  worked_on: "Worked on",
  pull_request_closed: "Pull request closed",
  nothing_recorded: "Nothing recorded",
};

export function phaseStatus(line: PhaseLine): RowStatus<PhaseStateKind> {
  return {
    kind: line.state,
    label: PHASE_LABEL[line.state],
    ...(line.reason === null ? {} : { reason: line.reason }),
    attention: PLAN_PHASE_ATTENTION_BY_STATE[line.state],
  };
}

export type WaitMark =
  | "needs_you"
  /** It can never end, and nothing else is set to start the plan. */
  | "dead_end"
  /** It can never end, but the plan can still go on another way. */
  | "cannot_happen"
  | "not_checked";

export const PLAN_WAIT_ATTENTION_BY_MARK: AttentionMap<WaitMark> = {
  needs_you: "author",
  dead_end: "author",
  cannot_happen: "none",
  not_checked: "waiting",
};

export const PLAN_WAIT_CLASS: Record<WaitMark, string> = {
  needs_you: AUTHOR_RED,
  dead_end: AUTHOR_RED,
  cannot_happen: INERT,
  not_checked: UNKNOWN_AMBER,
};

export const PLAN_WAIT_AUTHOR_GLYPH_MARKS: ReadonlySet<WaitMark> = new Set([
  "needs_you",
  "dead_end",
]);

export const PLAN_WAIT_PALETTE: StatusPalette<WaitMark> = {
  badgeClass: PLAN_WAIT_CLASS,
  authorGlyphKinds: PLAN_WAIT_AUTHOR_GLYPH_MARKS,
};

const MARK_LABEL: Record<WaitMark, string> = {
  needs_you: "Needs you",
  dead_end: "Cannot happen",
  cannot_happen: "Cannot happen",
  not_checked: "Not checked",
};

/** The mark on a wait's line, or null for an ordinary wait. */
export function waitStatus(
  wait: Wait,
  { asksYou, planCannotGoOn }: { asksYou: boolean; planCannotGoOn: boolean }
): RowStatus<WaitMark> | null {
  const mark = (kind: WaitMark, reason: string): RowStatus<WaitMark> => ({
    kind,
    label: MARK_LABEL[kind],
    reason,
    attention: PLAN_WAIT_ATTENTION_BY_MARK[kind],
  });
  if (asksYou) return mark("needs_you", "only you can end this wait");
  if (wait.impossible !== null)
    return mark(planCannotGoOn ? "dead_end" : "cannot_happen", wait.impossible);
  if (wait.notChecked !== null) return mark("not_checked", wait.notChecked);
  return null;
}

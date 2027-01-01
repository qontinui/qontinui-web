import type { DeskName } from "../film/project";
import {
  differences,
  isTeam,
  type Choice,
  type Decision,
  type Decisions,
} from "./game";
import type { Change } from "./rules";
import type { Result } from "./switches";

/**
 * What the page remembers of a game: its decisions, and what is open right now. Everything that a
 * screen shows is played again from the decisions (`game.ts`).
 */
export interface PlayState {
  decisions: Decisions;
  /** "Make several decisions at this stop" is ticked; empty again at the next stop. */
  several: boolean;
  /** Chosen at this stop while the clock is held. */
  held: readonly Change[];
  /** The desk that the player opened. */
  desk: DeskName | null;
  /** The clock runs from the last decision to the next stop, or to the end. */
  runs: boolean;
  /** The unfinished game after "Skip to the end": the way back leads to its stop. */
  before: Pick<PlayState, "decisions" | "held"> | null;
  /** A game that the last screen shows instead of the player's own, which stays as it was played. */
  shown: Decisions | null;
  /** How the last game ended, after "Play again". */
  last: Result | null;
}

export type PlayAction =
  /** An answer on a day; null is "Leave it as it is". `isStill`: no playback, for reduced motion. */
  | { type: "choose"; day: number; choice: Choice | null; isStill: boolean }
  | { type: "several"; isOn: boolean }
  | { type: "desk"; desk: DeskName | null }
  | { type: "arrive" }
  | { type: "undo" }
  | { type: "toTheEnd"; decisions: Decisions }
  /** Another game on the last screen; null is the player's own. */
  | { type: "show"; game: Decisions | null }
  | { type: "again"; last: Result }
  | { type: "resume"; decisions: Decisions };

const NOTHING_OPEN = { several: false, held: [], desk: null } as const;
export const NEW_GAME: PlayState = {
  ...NOTHING_OPEN,
  decisions: [],
  runs: false,
  before: null,
  shown: null,
  last: null,
};

/** The list with what is held for a day. */
export const withHeld = (
  decisions: Decisions,
  day: number,
  held: readonly Choice[]
): Decisions =>
  held.length > 0 ? [...decisions, [day, held] satisfies Decision] : decisions;

export function play(state: PlayState, action: PlayAction): PlayState {
  switch (action.type) {
    case "choose": {
      const { day, choice, isStill } = action;
      if (state.several && choice !== null && !isTeam(choice)) {
        return { ...state, held: [...state.held, choice], desk: null };
      }
      const choices = [...state.held, ...(choice === null ? [] : [choice])];
      return {
        ...NEW_GAME,
        decisions: [...state.decisions, [day, choices]],
        runs: !isStill,
      };
    }
    case "several":
      return { ...state, several: action.isOn };
    case "desk":
      return { ...state, desk: action.desk };
    case "arrive":
      return { ...state, runs: false };
    case "undo": {
      if (state.before) {
        const several = state.before.held.length > 0;
        return { ...NEW_GAME, ...state.before, several };
      }
      if (state.held.length > 0) {
        return { ...state, held: state.held.slice(0, -1), desk: null };
      }
      return { ...NEW_GAME, decisions: state.decisions.slice(0, -1) };
    }
    case "toTheEnd":
      return {
        ...NEW_GAME,
        decisions: action.decisions,
        before: { decisions: state.decisions, held: state.held },
      };
    case "show": {
      // A second piece of advice can lead back to the game that was played.
      const isOther =
        action.game !== null && differences(state.decisions, action.game) > 0;
      return { ...state, shown: isOther ? action.game : null };
    }
    case "again":
      return { ...NEW_GAME, last: action.last };
    case "resume":
      return { ...NEW_GAME, decisions: action.decisions };
  }
}

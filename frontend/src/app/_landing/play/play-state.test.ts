import { describe, expect, it } from "vitest";

import {
  NEW_GAME,
  play,
  withHeld,
  type PlayAction,
  type PlayState,
} from "./play-state";

const after = (actions: readonly PlayAction[], from: PlayState = NEW_GAME) =>
  actions.reduce(play, from);
const choose = (
  day: number,
  choice: Extract<PlayAction, { type: "choose" }>["choice"]
): PlayAction => ({ type: "choose", day, choice, isStill: false });
const AT_14 = after([choose(0, "four"), { type: "arrive" }]);

describe("a decision", () => {
  it("starts the clock, and the next stop is clean", () => {
    const state = after(
      [
        { type: "several", isOn: true },
        { type: "desk", desk: "check" },
        choose(14, "agent:check"),
        choose(14, null),
      ],
      AT_14
    );
    expect(state).toEqual({
      ...NEW_GAME,
      decisions: [
        [0, ["four"]],
        [14, ["agent:check"]],
      ],
      runs: true,
    });
  });
  it("does not start the clock for somebody who asked for less motion", () => {
    const state = play(NEW_GAME, {
      type: "choose",
      day: 0,
      choice: "two",
      isStill: true,
    });
    expect(state.runs).toBe(false);
    expect(state.decisions).toEqual([[0, ["two"]]]);
  });
  it("is held while several are made at one stop, and closes the desk", () => {
    const state = after(
      [
        { type: "several", isOn: true },
        { type: "desk", desk: "plan" },
        choose(14, "agent:plan"),
        choose(14, "take:tester"),
      ],
      AT_14
    );
    expect(state.held).toEqual(["agent:plan", "take:tester"]);
    expect(state.desk).toBeNull();
    expect(state.runs).toBe(false);
    expect(withHeld(state.decisions, 14, state.held)).toEqual([
      [0, ["four"]],
      [14, ["agent:plan", "take:tester"]],
    ]);
    expect(play(state, choose(14, null)).decisions.at(-1)).toEqual([
      14,
      ["agent:plan", "take:tester"],
    ]);
  });
});

describe("taking back", () => {
  it("begins with what is held, one after the other", () => {
    const held = after(
      [
        { type: "several", isOn: true },
        choose(14, "agent:plan"),
        choose(14, "take:tester"),
      ],
      AT_14
    );
    const once = play(held, { type: "undo" });
    expect(once.held).toEqual(["agent:plan"]);
    const twice = play(once, { type: "undo" });
    expect(twice.held).toEqual([]);
    expect(twice.decisions).toEqual(AT_14.decisions);
    expect(play(twice, { type: "undo" })).toEqual(NEW_GAME);
  });
  it("leads back to the stop also while the clock runs", () => {
    const running = play(AT_14, choose(14, "agent:build"));
    expect(play(running, { type: "undo" })).toEqual(AT_14);
  });
  it("leads after Skip to the end to the stop at which the player was, with what was held", () => {
    const held = after(
      [{ type: "several", isOn: true }, choose(14, "agent:plan")],
      AT_14
    );
    const end = play(held, {
      type: "toTheEnd",
      decisions: [
        [0, ["four"]],
        [14, ["agent:plan"]],
        [42, []],
      ],
    });
    expect(end.runs).toBe(false);
    expect(play(end, { type: "undo" })).toEqual(held);
  });
});

describe("another game on the last screen", () => {
  const own = play(AT_14, {
    type: "toTheEnd",
    decisions: [
      [0, ["four"]],
      [14, []],
    ],
  });
  const shown = play(own, { type: "show", game: [[0, ["six"]]] });
  it("leaves the player's own as it was", () => {
    expect(shown.decisions).toEqual(own.decisions);
    expect(play(shown, { type: "show", game: null })).toEqual(own);
  });
  it("is the player's own again when it has the same decisions", () => {
    const same = play(shown, {
      type: "show",
      game: [
        [0, ["four"]],
        [14, []],
      ],
    });
    expect(same).toEqual(own);
  });
  it("is gone in a new game, and at the stop to which the way back leads", () => {
    const last = { day: 158, cost: 182_550 };
    expect(play(shown, { type: "again", last })).toEqual({ ...NEW_GAME, last });
    expect(play(shown, { type: "undo" })).toEqual(AT_14);
  });
});

it("a new game keeps only how the last one ended", () => {
  const last = { day: 141, cost: 253_650 };
  expect(play(AT_14, { type: "again", last })).toEqual({ ...NEW_GAME, last });
});

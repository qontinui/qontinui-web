import { describe, expect, it } from "vitest";
import {
  HOOK_WAIT_UNSEEN_MS,
  MAX_HOOK_WAIT_MS,
  MAX_TOTAL_HOOK_TIMEOUT_MS,
  hookWaitBoundMs,
  initialHookWaitState,
  recordHookWait,
  type HookWaitOutcome,
  type HookWaitState,
} from "./hook-wait";

/**
 * The hook-wait bound decides how long every Spec CI spec may wait for the
 * spec-ci hook. Too short and a slow-hydrating page errors "not exposed" on a
 * fine diff; too long and a build without the hook runs the job past its
 * timeout and loses the report. So both directions are pinned here.
 */

function run(outcomes: HookWaitOutcome[]): {
  state: HookWaitState;
  bounds: number[];
} {
  let state = initialHookWaitState();
  const bounds: number[] = [];
  for (const outcome of outcomes) {
    const bound = hookWaitBoundMs(state);
    bounds.push(bound);
    state = recordHookWait(state, outcome, bound);
  }
  return { state, bounds };
}

describe("hookWaitBoundMs", () => {
  it("gives the first wait of a run the full bound", () => {
    expect(hookWaitBoundMs(initialHookWaitState())).toBe(MAX_HOOK_WAIT_MS);
  });

  it("keeps the full bound while every wait sees the hook", () => {
    const { bounds, state } = run(["present", "present", "present"]);
    expect(bounds).toEqual([
      MAX_HOOK_WAIT_MS,
      MAX_HOOK_WAIT_MS,
      MAX_HOOK_WAIT_MS,
    ]);
    expect(state.timeoutSpentMs).toBe(0);
  });

  it("drops to the short bound after one timeout before any sighting", () => {
    const { bounds } = run(["timeout", "timeout", "timeout"]);
    expect(bounds).toEqual([
      MAX_HOOK_WAIT_MS,
      HOOK_WAIT_UNSEEN_MS,
      HOOK_WAIT_UNSEEN_MS,
    ]);
  });

  it("restores the full bound once the hook is seen after an unseen timeout", () => {
    const { bounds } = run(["timeout", "present", "timeout"]);
    expect(bounds).toEqual([
      MAX_HOOK_WAIT_MS,
      HOOK_WAIT_UNSEEN_MS,
      MAX_HOOK_WAIT_MS,
    ]);
  });

  it("gives a later absence the full bound once the hook has been seen", () => {
    const { bounds } = run(["present", "timeout", "timeout"]);
    expect(bounds).toEqual([
      MAX_HOOK_WAIT_MS,
      MAX_HOOK_WAIT_MS,
      MAX_HOOK_WAIT_MS,
    ]);
  });

  it("caps the run once the timed-out waits spend the budget", () => {
    const fullTimeouts = Math.ceil(
      MAX_TOTAL_HOOK_TIMEOUT_MS / MAX_HOOK_WAIT_MS
    );
    const outcomes: HookWaitOutcome[] = [
      "present",
      ...Array<HookWaitOutcome>(fullTimeouts).fill("timeout"),
      "timeout",
      "present",
    ];
    const { bounds, state } = run(outcomes);
    expect(bounds.slice(1, 1 + fullTimeouts)).toEqual(
      Array<number>(fullTimeouts).fill(MAX_HOOK_WAIT_MS)
    );
    // Budget spent: every later wait is short, even one that sees the hook.
    expect(bounds.slice(1 + fullTimeouts)).toEqual([
      HOOK_WAIT_UNSEEN_MS,
      HOOK_WAIT_UNSEEN_MS,
    ]);
    expect(state.timeoutSpentMs).toBe(
      fullTimeouts * MAX_HOOK_WAIT_MS + HOOK_WAIT_UNSEEN_MS
    );
  });

  it("does not charge timeouts before the first sighting to the budget", () => {
    // A slow start: one full and many short timeouts, then the hook appears.
    const { bounds, state } = run([
      ...Array<HookWaitOutcome>(40).fill("timeout"),
      "present",
      "timeout",
    ]);
    expect(state.timeoutSpentMs).toBe(MAX_HOOK_WAIT_MS);
    // The first absence after the sighting still gets the full bound.
    expect(bounds[41]).toBe(MAX_HOOK_WAIT_MS);
  });

  it("never charges a wait that saw the hook to the budget", () => {
    const { state } = run(Array<HookWaitOutcome>(10).fill("present"));
    expect(state.timeoutSpentMs).toBe(0);
    expect(hookWaitBoundMs(state)).toBe(MAX_HOOK_WAIT_MS);
  });

  it("ignores a wait that failed for a reason other than a timeout", () => {
    const { bounds, state } = run(["error", "error"]);
    expect(bounds).toEqual([MAX_HOOK_WAIT_MS, MAX_HOOK_WAIT_MS]);
    expect(state).toEqual(initialHookWaitState());
  });
});

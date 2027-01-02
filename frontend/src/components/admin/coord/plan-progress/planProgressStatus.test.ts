import { describe, expect, it } from "vitest";
import type { PhaseLine } from "./phaseState";
import {
  PLAN_PHASE_ATTENTION_BY_STATE,
  phaseStatus,
  planStatus,
  waitStatus,
} from "./planProgressStatus";
import type { PlanState } from "./planState";
import { gate, gatesOf, input, landing, STARTS } from "./testData";
import { read } from "./types";
import { readWaits } from "./starts";
import type { Wait } from "./waits";

const waitOf = (more: Parameters<typeof gate>[0] = {}): Wait => {
  const [wait] =
    readWaits(input({ gates: read(gatesOf([gate({ ...STARTS, ...more })])) }))
      ?.waits ?? [];
  if (!wait) throw new Error("the gate is no wait");
  return wait;
};
const mark = (wait: Wait, asksYou = false, planCannotGoOn = false) =>
  waitStatus(wait, { asksYou, planCannotGoOn });

describe("the mark of a wait", () => {
  it("is none for an ordinary one", () => {
    expect(mark(waitOf())).toBeNull();
  });

  it("is red only where the operator must act", () => {
    expect(mark(waitOf(), true)).toMatchObject({
      label: "Needs you",
      attention: "author",
      reason: "only you can end this wait",
    });
    const dead = { ...waitOf(), impossible: "#4760 was closed" };
    // Another way is open: nobody has to do anything.
    expect(mark(dead)).toMatchObject({
      label: "Cannot happen",
      attention: "none",
      reason: "#4760 was closed",
    });
    expect(mark(dead, false, true)).toMatchObject({
      label: "Cannot happen",
      attention: "author",
    });
  });

  it("is amber where the last check said nothing", () => {
    expect(
      mark({ ...waitOf(), notChecked: "GitHub did not answer" })
    ).toMatchObject({
      label: "Not checked",
      attention: "waiting",
      reason: "GitHub did not answer",
    });
  });

  it("says first what he has to do, then what can never happen", () => {
    const both = {
      ...waitOf({ predicate: landing(4761) }),
      impossible: "closed",
      notChecked: "no answer",
    };
    expect(mark(both, true)?.kind).toBe("needs_you");
    expect(mark(both)?.kind).toBe("cannot_happen");
  });
});

describe("the colour", () => {
  it("of a plan is the one that was worked out with its sentence", () => {
    const state = {
      kind: "start_due",
      badge: "Start is due",
      sentence: "A session has been due since 11:30.",
    } as PlanState;
    expect(planStatus({ ...state, tone: "grey" })).toMatchObject({
      kind: "grey",
      label: "Start is due",
      attention: "none",
    });
    expect(planStatus({ ...state, tone: "amber" }).attention).toBe("waiting");
    expect(planStatus({ ...state, tone: "red" }).attention).toBe("author");
  });

  it("of a phase is red for one that needs the operator, and no other", () => {
    const red = Object.entries(PLAN_PHASE_ATTENTION_BY_STATE)
      .filter(([, attention]) => attention === "author")
      .map(([state]) => state);
    expect(red).toEqual(["needs_you"]);
    const line = { state: "waiting", reason: "#1 lands" } as PhaseLine;
    expect(phaseStatus(line)).toEqual({
      kind: "waiting",
      label: "Waiting",
      reason: "#1 lands",
      attention: "waiting",
    });
    expect(phaseStatus({ ...line, reason: null })).not.toHaveProperty("reason");
  });
});

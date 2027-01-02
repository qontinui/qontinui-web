import { describe, expect, it } from "vitest";
import {
  activityLine,
  questionId,
  workLeftLine,
} from "../__fixtures__/activity";
import { lookOf } from "../__fixtures__/record";
import { recordGaps } from "./recordGaps";

const WHOLE = { evidence: { decided_by: { rules: ["a-rule"] } } };
const BARE = {
  evidence: {
    plain_reason: null,
    class_rationale: null,
    owed_items: [],
    prs: [],
    worktrees: [],
  },
};

describe("recordGaps", () => {
  it("is silent when the record says everything", () => {
    expect(recordGaps(activityLine(1), lookOf(WHOLE))).toBeNull();
  });

  it("names everything that is missing in one line", () => {
    const line = activityLine(1, { computer: null });
    expect(recordGaps(line, lookOf({ ...BARE, executed: false }))).toBe(
      "The run did not write down why. Not recorded: which rules decided, what it found, why it was not marked finished, where the session worked, which computer judged it."
    );
  });

  it("takes the run's own note for a reason", () => {
    const note = { evidence: { ...BARE.evidence, why: "No proof." } };
    expect(recordGaps(activityLine(1), lookOf(note))).toBe(
      "Not recorded: which rules decided, what it found, where the session worked."
    );
  });

  it("misses the note only where the work stands in one", () => {
    const line = workLeftLine(1, "note");
    expect(recordGaps(line, lookOf(WHOLE))).toBe(
      "Not recorded: in which note the work stands."
    );
    const named = {
      evidence: { ...WHOLE.evidence, finding_id: questionId(1) },
    };
    expect(recordGaps(line, lookOf(named))).toBeNull();
  });

  it("does not ask why where the session was marked, now or before", () => {
    const evidence = { ...WHOLE.evidence, bound: "already-finished" };
    const before = lookOf({ executed: false, evidence });
    expect(recordGaps(activityLine(1), before)).toBeNull();
  });
});

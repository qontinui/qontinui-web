// @vitest-environment node
import { describe, expect, it } from "vitest";

import {
  countStepOutcomes,
  firstFailedStep,
  isFailedStep,
  type RecordedStep,
  stepOutcome,
} from "./test-run-steps";

const step = (fields: Partial<RecordedStep> = {}): RecordedStep => ({
  status: "success",
  action_type: "click",
  duration_ms: 120,
  error_message: null,
  ...fields,
});

/** As the runner records it: 0 ms, and not a word on why. */
const lookThatFoundNothing = step({
  status: "failed",
  action_type: "find",
  duration_ms: 0,
});

describe("how a step ended", () => {
  it.each([
    ["success", "succeeded"],
    ["failed", "failed"],
    ["timeout", "failed"],
    ["error", "failed"],
    ["skipped", "skipped"],
    ["pending", "pending"],
  ] as const)("a click with the status %s has %s", (status, outcome) => {
    expect(stepOutcome(step({ status }))).toBe(outcome);
    expect(isFailedStep(step({ status }))).toBe(outcome === "failed");
  });

  it.each(["failed", "timeout", "error"] as const)(
    "one look for an image that found nothing is no failed step (%s)",
    (status) => {
      expect(stepOutcome({ ...lookThatFoundNothing, status })).toBe(
        "not_found"
      );
      expect(isFailedStep({ ...lookThatFoundNothing, status })).toBe(false);
    }
  );

  it.each([
    ["has a duration", { duration_ms: 3000 }],
    ["has an error text", { error_message: "Pattern file missing" }],
  ])("a find action that %s has failed", (_which, fields) => {
    expect(isFailedStep({ ...lookThatFoundNothing, ...fields })).toBe(true);
  });

  it.each(["custom", "click"])(
    "a failed %s step without a duration has failed all the same",
    // The API reads `find_all`, among others, back as `custom`.
    (action_type) => {
      expect(isFailedStep({ ...lookThatFoundNothing, action_type })).toBe(true);
    }
  );

  it("a look that found its image has succeeded", () => {
    expect(stepOutcome({ ...lookThatFoundNothing, status: "success" })).toBe(
      "succeeded"
    );
  });
});

describe("the steps of a run", () => {
  const steps = [
    step(),
    step({ status: "skipped" }),
    lookThatFoundNothing,
    step({ status: "timeout" }),
    step(),
    step({ status: "error" }),
    step({ status: "pending" }),
  ];

  it("are counted in groups that add up to all of them", () => {
    const count = countStepOutcomes(steps);

    expect(count).toEqual({
      succeeded: 2,
      failed: 2,
      skipped: 1,
      not_found: 1,
      pending: 1,
    });
    expect(Object.values(count).reduce((sum, n) => sum + n)).toBe(steps.length);
  });

  it("name the first failed one by its place in the run", () => {
    expect(firstFailedStep(steps)).toEqual({ step: steps[3], number: 4 });
  });

  it("name none when none has failed", () => {
    expect(firstFailedStep(steps.slice(0, 3))).toBeNull();
    expect(firstFailedStep([])).toBeNull();
  });
});

import { describe, expect, it } from "vitest";

import { formatCoverage, formatRunDuration } from "./utils";

describe("the coverage of a run", () => {
  it("is a percentage and a share of the states when the total was recorded", () => {
    expect(
      formatCoverage({
        coverage_percentage: 80,
        states_covered: 8,
        total_states: 10,
      })
    ).toEqual({ percentage: "80.0%", states: "8 / 10 states" });
  });

  it("is a count of the visited states when no total was recorded", () => {
    expect(
      formatCoverage({
        coverage_percentage: null,
        states_covered: 4,
        total_states: null,
      })
    ).toEqual({
      percentage: null,
      states: "States visited: 4 (total not recorded)",
    });
  });

  it("shows a recorded 0", () => {
    expect(
      formatCoverage({
        coverage_percentage: 0,
        states_covered: 0,
        total_states: 10,
      })
    ).toEqual({ percentage: "0.0%", states: "0 / 10 states" });
  });

  it("reads right for an application with one state", () => {
    expect(
      formatCoverage({
        coverage_percentage: 100,
        states_covered: 1,
        total_states: 1,
      }).states
    ).toBe("1 / 1 state");
  });
});

describe("the duration of a run", () => {
  it.each([
    [65, "1m 5s"],
    [3700, "61m 40s"],
    // It ended within its first second, which is not the same as not ending.
    [0, "0m 0s"],
    [null, "not finished"],
    // The clock of the runner was behind that of the server.
    [-62, "unknown"],
  ])("reads %s seconds as %s", (seconds, text) => {
    expect(formatRunDuration(seconds)).toBe(text);
  });
});

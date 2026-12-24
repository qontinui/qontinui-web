/**
 * The sentences a stop's method fits into, and numbers that must stay true
 * when they are shortened (`vocabulary.ts`, `delta.tsx`).
 */

import { describe, expect, it } from "vitest";
import { deltaSentence, formatValue } from "./delta";
import { deltaOf, measuredWords, methodPredicate } from "./vocabulary";

describe("a stop's method in a sentence", () => {
  it.each([
    ["full_review", "measured 1 Oct, by full review", "a full review"],
    ["light_check", "measured 1 Oct, by light check", "a light check"],
    ["measured", "measured 1 Oct", "measured directly"],
    ["manual", "entered by hand, as of 1 Oct", "entered by hand"],
    [
      "added-later",
      "as of 1 Oct, method not stated",
      "taken by a method it does not state",
    ],
  ])("%s", (kind, measured, predicate) => {
    expect(measuredWords(kind, "1 Oct")).toBe(measured);
    expect(methodPredicate(kind)).toBe(predicate);
  });
});

describe("formatValue", () => {
  it.each([
    [0, "0"],
    [100, "100"],
    [98.5, "98.5"],
    [10 / 3, "3.33"],
    [1234567.891, "1,234,567.89"],
    [0.1 + 0.2, "0.3"],
    [3.0000000000000004, "3"],
    // Never a whole number it is not.
    [0.004, "0.004"],
    [-0.001, "-0.001"],
    [99.996, "99.996"],
    [0.00000000000123, "0.00000000000123"],
  ])("writes %d as %s", (value, text) => {
    expect(formatValue(value)).toBe(text);
  });

  it("writes two different numbers differently when they stand together", () => {
    expect([formatValue(99.991, 99.994), formatValue(99.994, 99.991)]).toEqual([
      "99.991",
      "99.994",
    ]);
    expect(formatValue(100, 99.996)).toBe("100");
    expect(formatValue(5, 5, null, undefined)).toBe("5");
  });

  it("says a small move as the move it was", () => {
    expect(deltaSentence("up", 0.001, 0.004, "Baseline")).toBe(
      "up from 0.001 to 0.004 since Baseline"
    );
  });
});

describe("deltaOf", () => {
  it("calls the arithmetic noise of two sums no change", () => {
    expect(deltaOf(0.3, 0.1 + 0.2)).toBe("same");
    expect(deltaOf(0.001, 0.004)).toBe("up");
    expect(deltaOf(0.004, 0.001)).toBe("down");
  });
});

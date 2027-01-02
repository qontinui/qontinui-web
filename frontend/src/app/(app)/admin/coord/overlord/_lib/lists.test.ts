import { describe, expect, it } from "vitest";
import {
  activityLine,
  activityOf,
  mayNeedYouLine,
  needsYouLine,
} from "../__fixtures__/activity";
import { firstLines, forYou, isUnasked, linesIn } from "./lists";

describe("linesIn", () => {
  it("lists what may need you apart from what does", () => {
    const activity = activityOf([needsYouLine(1), activityLine(2)], {
      may_need_you: [mayNeedYouLine(3)],
    });
    expect(linesIn(activity).map(({ group }) => group)).toEqual([
      "needs_you",
      "finished",
      "may_need_you",
    ]);
  });
});

describe("isUnasked", () => {
  it("is what needs you without a question", () => {
    const asked = needsYouLine(1);
    const unasked = needsYouLine(2, { questions: [] });
    expect([asked, unasked].map(isUnasked)).toEqual([false, true]);
    expect([asked, unasked].every(forYou)).toBe(true);
    expect(isUnasked(activityLine(3))).toBe(false);
  });
});

describe("firstLines", () => {
  it("shows three of every list on a phone", () => {
    expect(firstLines("finished", false)).toBe(8);
    expect(firstLines("finished", true)).toBe(3);
    expect(firstLines("needs_you", true)).toBe(3);
  });
});

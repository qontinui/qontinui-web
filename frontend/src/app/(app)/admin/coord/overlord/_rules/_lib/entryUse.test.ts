import { describe, expect, it } from "vitest";
import type {
  ActivityUse,
  OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import { activityOf, minutesAgo } from "../../__fixtures__/activity";
import { usedMark, usedSentence } from "./entryUse";

const USE: ActivityUse = {
  decided: 12,
  finished: 5,
  kept_open: 4,
  follow_ups: 2,
  wrong: 1,
  wrong_ones: [{ id: "d1", session: "s1" }],
  last_at: minutesAgo(5),
  last: { id: "d2", session: "s2" },
};
const NOTHING_RECORDED = [{ at: minutesAgo(1), rules: null, comments: null }];

/** The records of 30 days, in which the rule `one` has this use. */
const used = (
  use: Partial<ActivityUse> = {},
  over: Partial<OverlordActivity> = {}
) =>
  activityOf([], {
    hours: 720,
    rules_used: { one: { ...USE, ...use } },
    runs: [{ at: minutesAgo(1), rules: 3, comments: 2 }],
    ...over,
  });

describe("how often runs used a rule or a comment", () => {
  const words = (activity: OverlordActivity, id = "one") =>
    usedSentence("rule", id, activity, false);

  it("names every way in which the decisions came out, and only what happened", () => {
    expect(words(used())).toBe(
      "Used 12 times in the last 30 days: 5 finished, 4 kept open, 2 follow-ups, 1 found wrong."
    );
    const once = {
      decided: 1,
      finished: 0,
      kept_open: 0,
      follow_ups: 1,
      wrong: 0,
    };
    expect(words(used(once))).toBe(
      "Used 1 time in the last 30 days: 1 follow-up."
    );
    expect(words(used({ ...once, follow_ups: 0 }))).toBe(
      "Used 1 time in the last 30 days."
    );
  });

  it("is a lower bound where a part of the records is missing", () => {
    const part = used({}, { complete: false });
    expect(words(part)).toMatch(
      /^Used at least 12 times in the last 30 days: /
    );
    expect(words(part, "another")).toBe(
      "No decision has named it in what could be read of the last 30 days."
    );
  });

  it("tells none from not known", () => {
    expect(words(used(), "another")).toBe(
      "No decision has named it in the last 30 days."
    );
    // The runs say what they read, and no decision named anything.
    expect(words(used({}, { rules_used: {} }))).toBe(
      "No decision has named it in the last 30 days."
    );
    const silent = { rules_used: {}, runs: NOTHING_RECORDED };
    expect(words(used({}, silent), "another")).toBe(
      "How often runs used it is not known: no run has recorded it yet."
    );
    expect(usedSentence("rule", "one", null, true)).toBe(
      "How often runs used it is not known: the records could not be read."
    );
    expect(usedSentence("rule", "one", null, false)).toBe(
      "Reading how often runs used it…"
    );
  });

  it("does not take the use of a rule for that of a comment", () => {
    const activity = used({}, { comments_used: { two: USE } });
    expect(usedSentence("comment", "one", activity, false)).toMatch(/^No /);
    expect(usedSentence("comment", "two", activity, false)).toMatch(/^Used 12/);
  });
});

describe("the mark of a row", () => {
  it("says what matters most, and nothing for no use or for what is not known", () => {
    expect(usedMark("rule", "one", used())).toBe("1 found wrong since");
    expect(usedMark("rule", "one", used({ wrong: 0 }))).toBe("used 12 times");
    expect(usedMark("rule", "another", used())).toBeNull();
    expect(usedMark("rule", "one", null)).toBeNull();
  });
});

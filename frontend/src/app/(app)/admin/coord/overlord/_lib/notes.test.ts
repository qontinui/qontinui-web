import { describe, expect, it } from "vitest";
import {
  NOW,
  activityLine,
  activityOf,
  decisionId,
  minutesAgo,
} from "../__fixtures__/activity";
import { wireDecision, wirePage } from "../__fixtures__/record";
import { looksOf } from "./decisionRecord";
import { missingNote, otherLookNote, windowNote } from "./notes";

describe("windowNote", () => {
  const day = activityOf([]);

  it("says which window you see while another one is read", () => {
    expect(windowNote(day, 168, false, null, NOW)).toBe(
      "Reading the last 7 days. Until then you see the last 24 hours."
    );
    expect(windowNote(day, 168, true, null, NOW)).toBe(
      "The last 7 days could not be read. You see the last 24 hours."
    );
    expect(windowNote(day, 24, false, null, NOW)).toBeNull();
  });

  it("says when the last visit is out of reach", () => {
    const month = { ...day, hours: 720 as const };
    const longAgo = minutesAgo(40 * 24 * 60);
    expect(windowNote(month, 720, false, longAgo, NOW)).toBe(
      "Your last visit was longer ago than that. You see the last 30 days."
    );
    expect(windowNote(month, 720, false, minutesAgo(60), NOW)).toBeNull();
  });
});

describe("missingNote", () => {
  it("says why a decision is not there, and blames a gap when there is one", () => {
    const month = activityOf([], { hours: 720 });
    expect(missingNote(month)).toBe(
      "The decision you came for is not listed here. It is older than the last 30 days, or the overlord has looked at that session again since."
    );
    expect(missingNote({ ...month, complete: false })).toBe(
      "The decision you came for is not listed here. It may be in the part of the records that could not be read."
    );
  });
});

describe("otherLookNote", () => {
  const line = activityLine(1);
  const earlier = looksOf(wirePage([wireDecision(9)])) ?? [];

  it("points to the earlier look you came for", () => {
    expect(otherLookNote(line, earlier, decisionId(9))).toBe(
      "The overlord has looked at this session again since the decision you came for. That one is under “Earlier looks”."
    );
  });

  it("claims no order where the record does not hold that look", () => {
    expect(otherLookNote(line, earlier, decisionId(5))).toBe(
      "The decision you came for is not listed here. This is another look at the same session."
    );
  });

  it("is silent when this is the one", () => {
    expect(otherLookNote(line, earlier, line.id)).toBeNull();
    expect(otherLookNote(line, earlier, null)).toBeNull();
  });
});

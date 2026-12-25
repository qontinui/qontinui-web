import { describe, expect, it } from "vitest";
import { at, hoursAgo, NOW } from "../__tests__/leftOpen";
import { clockTime, counted, isOverADay, sinceWhen } from "./words";

describe("clockTime", () => {
  it("names the day only when it is not today", () => {
    expect(clockTime(at(9, 5), NOW)).toBe("09:05");
    expect(clockTime(at(9, 5, 23), NOW)).toBe("23 Dec, 09:05");
    expect(clockTime(new Date(2025, 11, 24, 9, 5).getTime(), NOW)).toBe(
      "24 Dec 2025, 09:05"
    );
  });

  it("has no words for a time that is not there", () => {
    for (const nothing of [null, undefined, "", "soon"]) {
      expect(clockTime(nothing, NOW)).toBeNull();
      expect(sinceWhen(nothing, NOW)).toBe("since an unknown time");
    }
  });
});

describe("isOverADay", () => {
  it("counts hours, not calendar days", () => {
    expect(isOverADay(hoursAgo(23.9), NOW)).toBe(false);
    expect(isOverADay(hoursAgo(24.1), NOW)).toBe(true);
  });

  it("is false for a time that cannot be read", () => {
    for (const nothing of [null, undefined, "soon"]) {
      expect(isOverADay(nothing, NOW)).toBe(false);
    }
  });
});

describe("counted", () => {
  it("agrees in number", () => {
    expect(counted(1, "session")).toBe("1 session");
    expect(counted(0, "session")).toBe("0 sessions");
    expect(counted(2, "waits", "wait")).toBe("2 wait");
    expect(counted(1200, "session")).toBe("1,200 sessions");
  });
});

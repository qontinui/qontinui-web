import { describe, expect, it } from "vitest";
import {
  ago,
  clock,
  counted,
  day,
  onDay,
  shortTime,
  shortened,
  sinceWords,
} from "./words";

/** Monday, 4 January 2027, 14:05 on the clock of whoever runs the test. */
const NOW = new Date(2027, 0, 4, 14, 5).getTime();

function at(
  year: number,
  month: number,
  date: number,
  hour = 0,
  minute = 0
): string {
  return new Date(year, month - 1, date, hour, minute).toISOString();
}

describe("counted", () => {
  it("knows one from many and groups the digits", () => {
    expect(counted(1, "session", "sessions")).toBe("1 session");
    expect(counted(0, "session", "sessions")).toBe("0 sessions");
    expect(counted(1164, "session", "sessions")).toBe("1,164 sessions");
  });
});

describe("shortened", () => {
  it("cuts at a word and says that it cut", () => {
    expect(shortened("push the branch", 15)).toBe("push the branch");
    expect(shortened("push the branch now", 15)).toBe("push the branch…");
    expect(shortened("push the branches", 15)).toBe("push the…");
  });
});

describe("ago", () => {
  it("counts minutes, hours and days", () => {
    expect(ago(at(2027, 1, 4, 14, 5), NOW)).toBe("less than a minute ago");
    expect(ago(at(2027, 1, 4, 14, 1), NOW)).toBe("4 minutes ago");
    expect(ago(at(2027, 1, 4, 13, 5), NOW)).toBe("1 hour ago");
    expect(ago(at(2027, 1, 3, 10, 0), NOW)).toBe("28 hours ago");
    expect(ago(at(2027, 1, 1, 14, 0), NOW)).toBe("3 days ago");
  });

  it("says that a missing time is not known", () => {
    expect(ago(null, NOW)).toBe("not known");
    expect(ago("no time", NOW)).toBe("not known");
  });
});

describe("clock", () => {
  it("names the day only when it is not today", () => {
    expect(clock(at(2027, 1, 4, 14, 2), NOW)).toBe("14:02");
    expect(clock(at(2026, 12, 31, 14, 2), NOW)).toBe("31 December, 14:02");
  });

  it("names the year once the date would be read as the wrong one", () => {
    expect(clock(at(2026, 3, 1, 9, 30), NOW)).toBe("1 March 2026, 09:30");
  });
});

describe("day and onDay", () => {
  it("read today, yesterday, then the date", () => {
    expect(day(at(2027, 1, 4, 0, 1), NOW)).toBe("today");
    expect(day(at(2027, 1, 3, 23, 59), NOW)).toBe("yesterday");
    expect(day(at(2026, 12, 25, 4, 53), NOW)).toBe("25 December");
  });

  it("differ in the one word that a date needs inside a sentence", () => {
    expect(onDay(at(2027, 1, 4, 0, 1), NOW)).toBe("today");
    expect(onDay(at(2027, 1, 3, 23, 59), NOW)).toBe("yesterday");
    expect(onDay(at(2026, 12, 25, 4, 53), NOW)).toBe("on 25 December");
  });
});

describe("sinceWords and shortTime", () => {
  it("name the weekday within a week", () => {
    expect(sinceWords(at(2027, 1, 4, 9, 12), NOW)).toBe("09:12");
    expect(sinceWords(at(2027, 1, 1, 18, 40), NOW)).toBe("Friday 18:40");
    expect(shortTime(at(2027, 1, 1, 18, 40), NOW)).toBe("Fri 18:40");
  });

  it("name the date from the same weekday of the week before on", () => {
    expect(sinceWords(at(2026, 12, 28, 18, 40), NOW)).toBe(
      "28 December, 18:40"
    );
    expect(shortTime(at(2026, 12, 28, 18, 40), NOW)).toBe("28 Dec");
  });
});

import { describe, expect, it } from "vitest";
import { dateInWords, dateOf, momentInWords } from "./dates";

const NOW = new Date("2027-01-05T12:00:00Z");

describe("dateOf", () => {
  it("is the day on the clock of the person, not the one in Greenwich", () => {
    expect(dateOf(new Date(2027, 0, 5, 0, 5))).toBe("2027-01-05");
    expect(dateOf(new Date(2027, 0, 5, 23, 55))).toBe("2027-01-05");
  });
});

describe("dateInWords", () => {
  it("names the year only when the day is far away", () => {
    expect(dateInWords("2026-10-17", NOW)).toBe("17 October");
    expect(dateInWords("2025-10-17", NOW)).toBe("17 October 2025");
  });

  it("gives back what is not a day", () => {
    expect(dateInWords("", NOW)).toBe("");
    expect(dateInWords("soon", NOW)).toBe("soon");
  });
});

describe("momentInWords", () => {
  it("names the time on the clock of the person, where one is known", () => {
    const at = new Date(2027, 0, 4, 0, 5).toISOString();
    expect(momentInWords(at, NOW)).toBe("4 January at 00:05");
    expect(momentInWords("2027-01-04", NOW)).toBe("4 January");
    expect(momentInWords("soon", NOW)).toBe("soon");
  });
});

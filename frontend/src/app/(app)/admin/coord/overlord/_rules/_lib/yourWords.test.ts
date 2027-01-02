import { describe, expect, it } from "vitest";
import { comment, NO_WORDS, RED_TESTS } from "../__fixtures__/comments";
import { byLastSaid, lastSaid, lastWords, timeSaid } from "./yourWords";

const TWICE = comment("said-twice", "2026-12-03", {
  bounds: [
    'The operator, 2026-12-03: "ask once"',
    'The operator, 2027-01-03: "once, not twice"',
  ].join("\n"),
});

describe("your words", () => {
  it("are those you said last, with their day", () => {
    expect(lastWords(TWICE)).toBe("once, not twice");
    expect(lastSaid(TWICE)).toBe("2027-01-03");
    expect(lastWords(RED_TESTS)).toBe("red is never done");
    expect(lastSaid(RED_TESTS)).toBe("2027-01-02");
  });

  it("are the last ones that say something", () => {
    const again = comment("agreed", "2026-12-03", {
      bounds: [
        'The operator, 2027-01-03: ""',
        'The operator, 2026-12-03: "ask once"',
      ].join("\n"),
    });
    expect(lastWords(again)).toBe("ask once");
    expect(lastSaid(again)).toBe("2027-01-03");
  });

  it("are empty when none were kept, and the day is that of the comment", () => {
    expect(lastWords(NO_WORDS)).toBe("");
    expect(lastSaid(NO_WORDS)).toBe("2026-11-28");
  });

  it("have the day when you said them, and not when they were written down", () => {
    const late = comment("late", "2026-12-03", {
      links: ["kind:general", "operator 2027-01-04"],
    });
    expect(lastSaid(late)).toBe("2026-12-03");
  });
});

describe("the order of your comments", () => {
  const typed = (id: string, date: string, time: string, more = {}) =>
    comment(id, date, {
      links: [`operator ${date}`, `said ${date}T${time}:00.000Z line 12`],
      ...more,
    });
  const ids = (comments: ReturnType<typeof comment>[]) =>
    comments.sort(byLastSaid).map(({ id }) => id);

  it("is that of your newest words, by the time where it is known", () => {
    expect(
      ids([
        comment("without-a-time", "2026-12-01", { position: 9 }),
        typed("in-the-morning", "2026-12-01", "08:00"),
        typed("in-the-evening", "2026-12-01", "17:00"),
        comment("the-day-after", "2026-12-02"),
      ])
    ).toEqual([
      "the-day-after",
      "in-the-evening",
      "in-the-morning",
      "without-a-time",
    ]);
  });

  it("is that of the document for one day without times, the last one first", () => {
    expect(
      ids([
        comment("z-first", "2026-12-01", { position: 1 }),
        comment("a-second", "2026-12-01", { position: 2 }),
      ])
    ).toEqual(["a-second", "z-first"]);
  });

  it("does not move for a later correction", () => {
    const corrected = comment("corrected", "2026-11-01", {
      bounds: [
        'The operator, 2026-11-01: "ask once"',
        "Changed 2027-01-02 by the operator: a typo",
      ].join("\n"),
    });
    expect(ids([corrected, comment("newer", "2026-12-01")])).toEqual([
      "newer",
      "corrected",
    ]);
  });

  it("knows no time for words that you added later", () => {
    const again = typed("again", "2026-12-01", "08:00", {
      bounds: [
        'The operator, 2026-12-02: "not twice"',
        'The operator, 2026-12-01: "ask once"',
      ].join("\n"),
    });
    expect([lastSaid(again), timeSaid(again)]).toEqual(["2026-12-02", ""]);
    expect(timeSaid(typed("once", "2026-12-01", "08:00"))).toBe(
      "2026-12-01T08:00:00.000Z"
    );
  });
});

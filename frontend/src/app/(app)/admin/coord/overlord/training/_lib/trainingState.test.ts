import { describe, expect, it } from "vitest";
import type { OverlordActivity } from "@/lib/api/operations/overlordActivity";
import { activityOf, minutesAgo, NOW } from "../../__fixtures__/activity";
import { trainingState } from "./trainingState";

const run = (minutes: number, comments: number | null) => ({
  at: minutesAgo(minutes),
  rules: 1,
  comments,
});
const RUNS = [run(5, 2), run(65, 2), run(125, 1)];

function state(
  over: Partial<OverlordActivity> = {},
  {
    waiting = 0,
    commentsOf = null,
    failed = false,
  }: { waiting?: number; commentsOf?: string | null; failed?: boolean } = {}
) {
  const activity = activityOf([], { runs: RUNS, ...over });
  return trainingState(waiting, commentsOf, activity, failed, NOW);
}

describe("the first line", () => {
  it("is calm when nothing waits, and says how well the overlord judges", () => {
    expect(state()).toEqual({
      level: "green",
      headline: "Nothing waits for you.",
      detail: [
        "All runs read your comments, last at 14:00.",
        "How often it judges as you would is not known yet: that takes 30 verdicts from you on Activity, and there are none yet.",
        "Finishes checked by the daily check or by you: 256, 7 of them wrong.",
      ],
    });
  });

  it("is amber, never red, while a comment waits for your yes or no", () => {
    expect(state({}, { waiting: 1 })).toMatchObject({
      level: "amber",
      headline: "1 comment waits for your yes or no.",
    });
    expect(state({}, { waiting: 2 }).headline).toBe(
      "2 comments wait for your yes or no."
    );
  });

  it("is calm while the records are still read", () => {
    expect(trainingState(0, null, null, false, NOW)).toEqual({
      level: "green",
      headline: "Nothing waits for you.",
      detail: ["Reading what the runs did…"],
    });
  });
});

describe("do runs read the comments", () => {
  const reading = (runs: OverlordActivity["runs"]) => {
    const { level, detail } = state({ runs });
    return [level, detail[0]];
  };

  it("is not known, and amber, as long as no run has recorded it", () => {
    const words =
      "Not known yet whether runs read your comments: no run has recorded it.";
    for (const runs of [[], [run(5, null)]]) {
      expect(state({ runs })).toMatchObject({
        level: "amber",
        headline: `Nothing waits for you. ${words}`,
      });
    }
  });

  it("counts only from the first run that recorded it", () => {
    expect(reading([...RUNS, run(200, null), run(300, null)])).toEqual([
      "green",
      "All runs read your comments, last at 14:00.",
    ]);
  });

  it("names the runs in between that did not record it", () => {
    expect(reading([run(5, null), run(65, 2), run(125, 1)])).toEqual([
      "green",
      "Runs read your comments, last at 13:00, but 1 of the last 3 runs did not record it.",
    ]);
  });
});

describe("how often it judges as you would", () => {
  const words = (given: number, agreed: number, complete = true) =>
    state({ verdicts: { given, agreed }, complete }).detail[1];
  const UNKNOWN =
    "How often it judges as you would is not known yet: that takes 30 verdicts from you on Activity, and";

  it("counts your verdicts below 30", () => {
    expect(words(1, 1)).toBe(`${UNKNOWN} there is 1.`);
    expect(words(29, 20)).toBe(`${UNKNOWN} there are 29.`);
  });

  it("is a share of all your verdicts from then on", () => {
    expect(words(40, 30)).toBe(
      "How often it judges as you would: 75%, 30 of 40 verdicts."
    );
  });

  it("is a lower bound while a part of the records is missing", () => {
    expect(words(12, 9, false)).toBe(`${UNKNOWN} there are at least 12.`);
    expect(words(0, 0, false)).toBe(`${UNKNOWN} none could be read.`);
  });
});

it("says of the daily check how many finishes were right, or that it is not known", () => {
  const words = (checks: OverlordActivity["checks"]) =>
    state({ checks }).detail[2];
  const { checks } = activityOf([]);
  expect(words(null)).toBe(
    "Finishes checked by the daily check or by you: not known."
  );
  expect(words(checks && { ...checks, checked: 0, wrong: 0 })).toBe(
    "Finishes checked by the daily check or by you: none yet."
  );
});

describe("what could not be read", () => {
  it("is amber, and named in the first sentences: a part of the records", () => {
    expect(state({ complete: false })).toMatchObject({
      level: "amber",
      headline: "Nothing waits for you. Some of the records could not be read.",
    });
    expect(
      state({ complete: false, gap: "Two days are missing." }, { waiting: 1 })
        .headline
    ).toBe("1 comment waits for your yes or no. Two days are missing.");
  });

  it("is the newest read of the records, or every read of them", () => {
    expect(state({}, { failed: true })).toMatchObject({
      level: "amber",
      headline:
        "Nothing waits for you. What the runs did could not be read again: you see it as of 14:02.",
    });
    expect(trainingState(0, null, null, true, NOW)).toEqual({
      level: "amber",
      headline: "Nothing waits for you. What the runs did could not be read.",
      detail: ["Not known whether runs read your comments."],
    });
  });

  it("is the comments: then it says when nothing waited", () => {
    expect(state({}, { commentsOf: minutesAgo(65) })).toMatchObject({
      level: "amber",
      headline: "Nothing waited for you at 13:00.",
    });
    const commentsOf = new Date(2026, 11, 31, 14, 20).toISOString();
    expect(state({}, { commentsOf }).headline).toBe(
      "Nothing waited for you on 31 December, 14:20."
    );
  });
});

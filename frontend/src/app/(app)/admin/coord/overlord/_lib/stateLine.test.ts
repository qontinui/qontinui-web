import { describe, expect, it } from "vitest";
import type { ActivityPart } from "@/lib/api/operations/overlordActivity";
import {
  NOW,
  activityLine,
  activityOf,
  decisionId,
  followUpLine,
  mayNeedYouLine,
  messageLine,
  minutesAgo,
  needsYouLine,
  part,
  question,
  workLeftLine,
} from "../__fixtures__/activity";
import { countsSentence, lastLook, stateLine } from "./stateLine";

const quiet = { state: "none", last_at: null } as const;
/** No part has run in the window. */
const ASLEEP = activityOf([]).parts.map((p) => ({ ...p, ...quiet }));

describe("what needs you", () => {
  it("is said first, in red, with what may need you beside it", () => {
    const line = stateLine(
      activityOf(
        [1, 2, 3, 4, 5].map((n) => needsYouLine(n)),
        { may_need_you: [mayNeedYouLine(2), mayNeedYouLine(3)] }
      ),
      false,
      NOW
    );
    expect(line.level).toBe("red");
    expect(line.headline).toBe("5 sessions need you, and 2 more may.");
    const one = stateLine(activityOf([needsYouLine(1)]), false, NOW);
    expect(one.headline).toBe("1 session needs you.");
  });

  it("is red for a question that a follow-up left, and then says no “nothing needs you”", () => {
    const asks = followUpLine(3, "open", { questions: [question(3)] });
    expect(stateLine(activityOf([asks]), false, NOW)).toMatchObject({
      level: "red",
      headline: "1 follow-up left a question for you.",
    });
    const both = [needsYouLine(1), asks, { ...asks, id: decisionId(4) }];
    expect(stateLine(activityOf(both), false, NOW).headline).toBe(
      "1 session needs you. 2 follow-ups left a question for you."
    );
  });

  it("stays calm when it is only possible", () => {
    const line = stateLine(
      activityOf([activityLine(1)], { may_need_you: [mayNeedYouLine(2)] }),
      false,
      NOW
    );
    expect(line.level).toBe("green");
    expect(line.headline).toBe("Working. Nothing needs you. 1 session may.");
  });

  it("is a smallest number while a part of the records is missing", () => {
    const part = { complete: false, gap: "One page could not be read." };
    const line = stateLine(activityOf([needsYouLine(1)], part), false, NOW);
    expect(line.headline).toBe("At least 1 session needs you.");
    expect(line.detail).toContain("One page could not be read.");
  });
});

describe("the reason for the colour", () => {
  it("is green only when every part runs", () => {
    expect(stateLine(activityOf([activityLine(4)]), false, NOW)).toEqual({
      level: "green",
      headline: "Working. Nothing needs you.",
      detail: ["Last look 4 minutes ago (workbench)."],
      read: "As of 14:02.",
    });
  });

  it("names the part that is late before it says that nothing needs you", () => {
    const late = stateLine(
      activityOf([activityLine(4)], {
        parts: part("daily_check", { state: "late" }),
      }),
      false,
      NOW
    );
    expect(late.level).toBe("amber");
    expect(late.headline).toBe(
      "The daily check of finishes is late. Nothing needs you."
    );
  });

  it("names the part whose last run is not known", () => {
    const unknown = stateLine(
      activityOf([activityLine(4)], {
        parts: part("follow_ups", { state: "unknown", last_at: null }),
      }),
      false,
      NOW
    );
    expect(unknown.level).toBe("amber");
    expect(unknown.headline).toBe(
      "Last run not known: follow-ups that did not start. Nothing needs you."
    );
  });

  it("stands behind what needs you, which is why it is red", () => {
    const line = stateLine(
      activityOf([needsYouLine(4)], {
        parts: part("closed_sessions", { state: "late" }),
      }),
      false,
      NOW
    );
    expect(line.level).toBe("red");
    expect(line.headline).toBe(
      "1 session needs you. The half-hourly check of closed sessions is late."
    );
  });

  it("gives the time of the last look once it is older than a day", () => {
    const at = new Date(2026, 11, 31, 14, 2).toISOString();
    const line = stateLine(
      activityOf([activityLine(1, { at })], { parts: ASLEEP }),
      false,
      NOW
    );
    expect(line.level).toBe("amber");
    expect(line.headline).toBe(
      "No look since 31 December, 14:02. Nothing needs you."
    );
  });

  it("tells no look from a look that could not be read", () => {
    const headline = (parts: ActivityPart[]) =>
      stateLine(activityOf([], { parts }), false, NOW).headline;
    expect(headline(ASLEEP)).toBe(
      "No look in the last 24 hours. Nothing needs you."
    );
    const unread = ASLEEP.map((p) =>
      p.part === "open_tabs" ? { ...p, state: "unknown" as const } : p
    );
    expect(headline(unread)).toBe(
      "Last run not known: round over the open tabs. Nothing needs you."
    );
  });

  it("gives no all-clear for a window that was read in part", () => {
    const gap = "2 of 6 pages could not be read.";
    const line = stateLine(
      activityOf([activityLine(4)], { complete: false, gap }),
      false,
      NOW
    );
    expect(line.level).toBe("amber");
    expect(line.headline).toBe("Nothing needs you in what could be read.");
    expect(line.detail).toContain(gap);
  });
});

describe("after a failed read", () => {
  it("is not known, and not an empty day", () => {
    expect(stateLine(null, true, NOW)).toEqual({
      level: "amber",
      headline: "Not known: the records could not be read.",
      detail: [],
      read: null,
    });
    expect(stateLine(null, false, NOW).headline).toBe("Reading the records…");
  });

  it("takes the all-clear back, and keeps what it did not know then", () => {
    const line = stateLine(activityOf([activityLine(4)]), true, NOW);
    expect(line.level).toBe("amber");
    expect(line.headline).toBe(
      "Not known since 14:02. Nothing needed you then."
    );
    expect(line.detail[0]).toBe(
      "The last refresh failed: this is how it stood at 14:02."
    );
    const gap = "One page could not be read.";
    const cut = activityOf([activityLine(4)], { complete: false, gap });
    expect(stateLine(cut, true, NOW).headline).toBe(
      "Not known since 14:02. Nothing needed you then in what could be read."
    );
  });

  it("keeps the red of an older answer, and says that it is older", () => {
    const line = stateLine(activityOf([needsYouLine(4)]), true, NOW);
    expect(line.level).toBe("red");
    expect(line.headline).toBe("1 session needs you.");
    expect(line.detail[0]).toMatch(/^The last refresh failed/);
  });
});

describe("the runs that could not start", () => {
  const detail = (
    could_not_start: ReturnType<typeof activityOf>["could_not_start"],
    hours: 24 | 720 = 24
  ) => {
    const since = minutesAgo(hours * 60);
    const activity = activityOf([activityLine(1)], {
      hours,
      since,
      could_not_start,
    });
    return stateLine(activity, false, NOW).detail;
  };

  it("are counted, and dated when coord keeps them for a shorter time", () => {
    const since = minutesAgo(24 * 60);
    expect(detail({ count: 10, since })).toContain("10 runs could not start.");
    const twoWeeks = minutesAgo(14 * 24 * 60);
    expect(detail({ count: 1, since: twoWeeks }, 720)).toContain(
      "1 run could not start since 21 December."
    );
  });

  it("are not none when their number could not be read", () => {
    expect(detail(null)).toContain(
      "How many runs could not start is not known."
    );
    expect(detail({ count: 0, since: minutesAgo(5) })).toHaveLength(1);
  });
});

describe("countsSentence", () => {
  const lines = [
    activityLine(1),
    activityLine(2),
    workLeftLine(3, "gate"),
    messageLine(4),
    followUpLine(5, "done"),
  ];

  it("holds the window and the counts for a phone", () => {
    expect(countsSentence(activityOf(lines))).toBe(
      "Last 24 hours: 2 finished, 1 with work left, 1 told to go on, 1 follow-up."
    );
    expect(countsSentence(activityOf(lines, { complete: false }))).toBe(
      "Last 24 hours, at least: 2 finished, 1 with work left, 1 told to go on, 1 follow-up."
    );
    expect(countsSentence(activityOf([]))).toBeNull();
  });
});

describe("lastLook", () => {
  it("names the computer only when the newest look is one of the lines", () => {
    const line = activityLine(4);
    expect(lastLook(activityOf([line]))?.computer).toBe("workbench");
    const newerElsewhere = part("follow_ups", { last_at: minutesAgo(1) });
    expect(lastLook(activityOf([line], { parts: newerElsewhere }))).toEqual({
      at: minutesAgo(1),
      computer: null,
    });
    const same = part("single_runs", { last_at: line.at });
    expect(lastLook(activityOf([line], { parts: same }))?.computer).toBe(
      "workbench"
    );
  });

  it("does not take the daily check for a look at a session", () => {
    const checked = ASLEEP.map((p) =>
      p.part === "daily_check"
        ? { ...p, last_at: minutesAgo(5), state: "fine" as const }
        : p
    );
    expect(lastLook(activityOf([], { parts: checked }))).toBeNull();
  });
});

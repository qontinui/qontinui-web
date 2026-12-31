import { describe, expect, it } from "vitest";

import {
  describePause,
  formatCoverage,
  formatRunDuration,
  formatRunTime,
  formatSince,
  formatStepKind,
  isLate,
  isUnused,
  runVerdict,
  usualPause,
} from "./utils";

it.each([
  ["go_to_state", "Go to state"],
  ["custom", "Custom"],
  ["ai_prompt", "AI prompt"],
])("reads the step kind %s as %s", (kind, words) => {
  expect(formatStepKind(kind)).toBe(words);
});

describe("the coverage of a run", () => {
  it("is a percentage and a share of the states when the total was recorded", () => {
    expect(
      formatCoverage({
        coverage_percentage: 80,
        states_covered: 8,
        total_states: 10,
      })
    ).toEqual({ percentage: "80.0%", states: "8 / 10 states" });
  });

  it("is a count of the visited states when no total was recorded", () => {
    expect(
      formatCoverage({
        coverage_percentage: null,
        states_covered: 4,
        total_states: null,
      })
    ).toEqual({
      percentage: null,
      states: "States visited: 4 (total not recorded)",
    });
  });

  it("shows a recorded 0", () => {
    expect(
      formatCoverage({
        coverage_percentage: 0,
        states_covered: 0,
        total_states: 10,
      })
    ).toEqual({ percentage: "0.0%", states: "0 / 10 states" });
  });

  it("reads right for an application with one state", () => {
    expect(
      formatCoverage({
        coverage_percentage: 100,
        states_covered: 1,
        total_states: 1,
      }).states
    ).toBe("1 / 1 state");
  });
});

describe("the duration of a run", () => {
  it.each([
    [65, "1m 5s"],
    [3700, "61m 40s"],
    // It ended within its first second, which is not the same as not ending.
    [0, "0m 0s"],
    [null, "not finished"],
    // The clock of the runner was behind that of the server.
    [-62, "unknown"],
  ])("reads %s seconds as %s", (seconds, text) => {
    expect(formatRunDuration(seconds)).toBe(text);
  });
});

const ENDED_BADLY = ["failed", "timeout", "cancelled"] as const;
const GOING = ["running", "paused", "pending"] as const;

describe("the verdict on a run", () => {
  it("is that it did its job when it completed and no step failed", () => {
    expect(runVerdict({ status: "completed", failed_steps: 0 })).toEqual({
      status: "completed",
      kind: "done",
      hasFailed: false,
    });
  });

  it("is that it did not when it completed and a step failed", () => {
    expect(runVerdict({ status: "completed", failed_steps: 1 })).toEqual({
      status: "completed",
      kind: "not_done",
      hasFailed: true,
    });
  });

  it.each(ENDED_BADLY)("is never that %s did its job", (status) => {
    for (const failed_steps of [0, 1, null]) {
      expect(runVerdict({ status, failed_steps }).kind).toBe(
        status === "cancelled" ? "cancelled" : "not_done"
      );
    }
  });

  it.each(GOING)("waits for the end of a run that is %s", (status) => {
    expect(runVerdict({ status, failed_steps: 0 })).toMatchObject({
      kind: "going",
      hasFailed: false,
    });
    expect(runVerdict({ status, failed_steps: 2 })).toMatchObject({
      kind: "going",
      hasFailed: true,
    });
  });

  it("is open while nobody has counted the failed steps", () => {
    expect(runVerdict({ status: "completed", failed_steps: null }).kind).toBe(
      "unknown"
    );
  });

  it.each([
    { run_type: "debug" },
    { run_type: "recording" },
    { run_type: "live_automation", execution_mode: "mock" },
    { run_type: "qa_test", execution_mode: "screenshot" },
  ] as const)("is not given for %o", (facts) => {
    expect(
      runVerdict({ status: "failed", failed_steps: 1, ...facts }).kind
    ).toBe("not_judged");
  });

  it.each(["live_automation", "qa_test", "integration_test"] as const)(
    "is given for the type %s",
    (run_type) => {
      const facts = { status: "completed", failed_steps: 0, run_type } as const;
      expect(runVerdict({ ...facts, execution_mode: null }).kind).toBe("done");
      expect(runVerdict({ ...facts, execution_mode: "real" }).kind).toBe(
        "done"
      );
    }
  );
});

const HOUR = 3_600_000;
const DAY = 24 * HOUR;

/** Local times, because weekdays are those of the reader. */
const at = (day: number, hour = 23) => new Date(2026, 11, day, hour).getTime();
/** The starts of ten runs that began every `pause`, the last one first. */
const every = (pause: number, last: number, runs = 10) =>
  Array.from({ length: runs }, (_, index) => last - index * pause);

/** The rules with what the API sends of an automation that began so. */
const known = (starts: number[]) => {
  const last = starts[0]!;
  const pauses = starts.slice(1).flatMap((start, index) => {
    const end = starts[index]!;
    return end - start > 12 * HOUR && end >= last - 18 * DAY
      ? [
          {
            began_at: new Date(start).toISOString(),
            seconds: (end - start) / 1000,
          },
        ]
      : [];
  });
  const facts = [pauses, starts.at(-1)] as const;
  const ten = starts.slice(0, 10);
  return {
    usual: usualPause(ten, ...facts),
    isLateAt: (now: number) => isLate(ten, now, ...facts),
  };
};

describe("an automation that has not run for longer than usual", () => {
  const nightly = every(DAY, at(15));

  it("is a nightly one that skipped last night", () => {
    expect(isLate(nightly, at(15) + 33 * HOUR)).toBe(true);
  });

  it("is not a nightly one an hour after its time", () => {
    expect(isLate(nightly, at(15) + 25 * HOUR)).toBe(false);
  });

  describe("that runs from Monday to Friday", () => {
    // 18 December 2026 is a Friday.
    const workdays = [18, 17, 16, 15, 14, 11, 10, 9, 8, 7].map((d) => at(d));

    it.each([
      ["Saturday", at(19, 23)],
      ["Sunday", at(20, 23)],
      ["Monday evening", at(21, 22)],
    ])("is not late on %s", (_day, now) => {
      expect(isLate(workdays, now)).toBe(false);
    });

    it("is late on Tuesday morning when Monday night was missed", () => {
      expect(isLate(workdays, at(22, 8))).toBe(true);
    });
  });

  describe("that runs twice from Monday to Friday", () => {
    // Its last ten runs reach back to Monday, and to no weekend.
    const workdays = [18, 17, 16, 15, 14, 11, 10, 9, 8, 7, 4];
    const starts = workdays.flatMap((day) => [at(day, 17), at(day, 9)]);
    const pauses = starts.slice(1).flatMap((start, index) => {
      const seconds = (starts[index]! - start) / 1000;
      return seconds > 12 * 3600
        ? [{ began_at: new Date(start).toISOString(), seconds }]
        : [];
    });
    const tenLast = starts.slice(0, 10);
    const first = starts.at(-1);

    it.each([
      ["Saturday", at(19, 23)],
      ["Sunday", at(20, 12)],
      ["Monday morning", at(21, 8)],
    ])("is not late on %s", (_day, now) => {
      expect(isLate(tenLast, now, pauses, first)).toBe(false);
    });

    it("is late on Tuesday morning when Monday was missed", () => {
      expect(isLate(tenLast, at(22, 8), pauses, first)).toBe(true);
    });

    it("rests from Friday to Monday", () => {
      expect(usualPause(tenLast, pauses, first)).toBe(64 * HOUR);
    });

    it("rests for one night after a Thursday", () => {
      expect(usualPause(tenLast.slice(2), pauses, first)).toBe(16 * HOUR);
    });
  });

  describe("that runs from Monday to Friday, except on some days", () => {
    /** 09:00 on a day of November 2026 or, counted on, later. */
    const nine = (day: number) => new Date(2026, 10, day, 9).getTime();
    /** The runs from one day to another, the last one first. */
    const workdays = (from: number, to: number, ...without: number[]) =>
      Array.from({ length: to - from + 1 }, (_, index) => to - index)
        .filter((day) => !without.includes(day))
        .map(nine)
        .filter((start) => ![0, 6].includes(new Date(start).getDay()));
    const TRIAL = new Date(2026, 7, 5, 9).getTime();

    // The last run is that of Friday 27 November.
    it.each([
      ["no day", workdays(2, 27)],
      ["Friday 13", workdays(2, 27, 13)],
      ["Friday 20", workdays(2, 27, 20)],
      ["the time from a trial run to the 16th", [...workdays(16, 27), TRIAL]],
      ["the time from a trial run to the 18th", [...workdays(18, 27), TRIAL]],
      ["the days before the 18th, and Friday 20", workdays(18, 27, 20)],
    ])("is not late at the weekend after it skipped %s", (_what, starts) => {
      const { usual, isLateAt } = known(starts);

      expect(usual).toBe(3 * DAY);
      for (const now of [nine(28) + HOUR, nine(29) + HOUR, nine(30) - 2 * HOUR])
        expect(isLateAt(now)).toBe(false);
      expect(isLateAt(nine(31))).toBe(true);
    });

    // 25 December is the 55th day from the start of November, 1 January the
    // 62nd. Both are Fridays.
    const CHRISTMAS = 55;
    const NEW_YEAR = 62;

    it("is not late on 9 and 10 January, after two Fridays without a run", () => {
      const { usual, isLateAt } = known(
        workdays(2, NEW_YEAR + 7, CHRISTMAS, NEW_YEAR)
      );

      // Neither week had a run on Friday. From that time on both rested until
      // Monday.
      expect(usual).toBe(3 * DAY);
      expect(isLateAt(nine(NEW_YEAR + 8) + HOUR)).toBe(false);
      expect(isLateAt(nine(NEW_YEAR + 9) + HOUR)).toBe(false);
      expect(isLateAt(nine(NEW_YEAR + 11))).toBe(true);
    });

    // The last run is that of the Friday after.
    it.each([
      ["16 to 20 November", workdays(2, 27, 16, 17, 18, 19, 20)],
      [
        "28 December to 1 January",
        workdays(2, NEW_YEAR + 7, 58, 59, 60, 61, NEW_YEAR),
      ],
    ])("rests until Monday after a week closed from %s", (_week, starts) => {
      const { usual, isLateAt } = known(starts);

      expect(usual).toBe(3 * DAY);
      expect(isLateAt(starts[0]! + 79 * HOUR)).toBe(false);
      expect(isLateAt(starts[0]! + 81 * HOUR)).toBe(true);
    });

    it("is late on 2 and 3 January: nobody told that 1 January is no workday", () => {
      const { usual, isLateAt } = known(workdays(2, NEW_YEAR - 1, CHRISTMAS));

      // The last run is that of a Thursday. A Friday followed it until a week
      // ago, and one rest over Friday can be an outage.
      expect(usual).toBe(DAY);
      expect(isLateAt(nine(NEW_YEAR + 1) + HOUR)).toBe(true);
      expect(isLateAt(nine(NEW_YEAR + 2) + HOUR)).toBe(true);
    });
  });

  describe("that ran every hour, and whose machine was off once", () => {
    // Off from Wednesday 9 December 10:00 to Saturday 10:00. It stops for good
    // on Wednesday 16 December at 12:00.
    const last = at(16, 12);
    const outage = {
      began_at: new Date(at(9, 10)).toISOString(),
      seconds: 3 * 24 * 3600,
    };

    it.each([
      ["Thursday", at(17, 13)],
      ["Friday", at(18, 12)],
    ])("is late on %s after it stopped on Wednesday", (_day, now) => {
      expect(isLate(every(HOUR, last), now, [outage], at(1))).toBe(true);
    });

    it("runs every hour, not every three days", () => {
      expect(usualPause(every(HOUR, last), [outage], at(1))).toBe(HOUR);
    });

    it("learns nothing from one outage that lasted over both weeks", () => {
      // Off from Monday 30 November to Saturday 12 December.
      const long = {
        began_at: new Date(at(0, 10)).toISOString(),
        seconds: 12 * 24 * 3600,
      };
      expect(usualPause(every(HOUR, last), [long], at(-20))).toBe(HOUR);
    });

    it.each([
      ["a day", DAY],
      ["an hour", HOUR],
    ])(
      "is late within four days when it runs once %s and was off for ten",
      (_pause, pause) => {
        // Off from the 14th day before the last run to the 4th.
        const starts = every(pause, last, (30 * DAY) / pause).filter(
          (start) => start <= last - 14 * DAY || start >= last - 4 * DAY
        );
        const { usual, isLateAt } = known(starts);

        // From the 7th day on, three days were left of that.
        expect(usual).toBe(3 * DAY);
        expect(isLateAt(last + 81 * HOUR)).toBe(true);
      }
    );

    it.each([
      ["every hour for 5 days", "10", HOUR, 5 * 24, 25],
      ["every hour for 12 hours", "13", HOUR, 12, 25],
      ["every hour for 12 hours", "14", HOUR, 12, 25],
      ["every day for 5 days", "13", DAY, 5, 27],
    ])(
      "learns nothing from the time before it ran %s, after one run %s days ago",
      (_what, days, pause, runs, hours) => {
        const { usual, isLateAt } = known([
          ...every(pause, last, runs),
          last - Number(days) * DAY,
        ]);

        expect(usual).toBe(pause);
        expect(isLateAt(last + hours * HOUR)).toBe(true);
      }
    );

    it("has a habit when it did the same a week before", () => {
      const before = {
        began_at: new Date(at(2, 10)).toISOString(),
        seconds: 2 * 24 * 3600,
      };
      // Both weeks had a rest of two days.
      expect(usualPause(every(HOUR, last), [outage, before], at(1))).toBe(
        2 * DAY
      );
    });

    it("rests as in its only week when there was no other yet", () => {
      expect(usualPause(every(HOUR, last), [outage], at(7))).toBe(3 * DAY);
    });
  });

  it("is a weekly one, one day late", () => {
    const weekly = every(7 * DAY, at(18));
    expect(isLate(weekly, at(18) + 7 * DAY + 12 * HOUR)).toBe(false);
    expect(isLate(weekly, at(18) + 8 * DAY)).toBe(true);
  });

  it("is not an hourly one that was silent for five hours", () => {
    expect(isLate(every(HOUR, at(15)), at(15) + 5 * HOUR)).toBe(false);
  });

  it("is an hourly one that was silent for more than a day", () => {
    expect(isLate(every(HOUR, at(15)), at(15) + 25 * HOUR)).toBe(true);
  });

  it("is not known from four runs", () => {
    expect(isLate(every(DAY, at(15), 4), at(15) + 9 * DAY)).toBe(false);
    expect(isLate(every(DAY, at(15), 5), at(15) + 9 * DAY)).toBe(true);
  });
});

describe("an automation that is not used any more", () => {
  const last = at(1);
  const weekly = every(7 * DAY, last);
  const biweekly = every(14 * DAY, last);

  it("has not run for more than 30 days", () => {
    expect(isUnused(last, weekly, last + 30 * DAY)).toBe(false);
    expect(isUnused(last, weekly, last + 30 * DAY + HOUR)).toBe(true);
  });

  it("has let three of its usual pauses pass", () => {
    expect(isUnused(last, biweekly, last + 42 * DAY)).toBe(false);
    expect(isUnused(last, biweekly, last + 42 * DAY + HOUR)).toBe(true);
  });

  it("is judged by the 30 days alone when it ran too seldom to tell", () => {
    expect(isUnused(last, [last], last + 31 * DAY)).toBe(true);
  });
});

it.each([
  [10 * 60_000, "every 10 minutes"],
  [HOUR, "every hour"],
  [5 * HOUR, "every 5 hours"],
  [DAY, "every day"],
  [3 * DAY, "every 3 days"],
  [7 * DAY, "every week"],
])("calls a pause of %s ms %s", (pause, text) => {
  expect(describePause(pause)).toBe(text);
});

describe("the time of a run", () => {
  const now = new Date(2026, 11, 30, 9).getTime();

  it("has a year only when it is another one", () => {
    expect(formatRunTime(new Date(2026, 11, 28, 22, 10), now)).toBe(
      "28 Dec 22:10"
    );
    expect(formatRunTime(new Date(2025, 11, 28, 22, 10), now)).toBe(
      "28 Dec 2025 22:10"
    );
  });

  it("has a date only when it is another day", () => {
    expect(formatSince(new Date(2026, 11, 30, 8, 12), now)).toBe("08:12");
    expect(formatSince(new Date(2026, 11, 28, 9, 12), now)).toBe(
      "28 Dec 09:12"
    );
  });
});

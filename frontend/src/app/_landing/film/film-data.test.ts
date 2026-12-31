import { describe, expect, it } from "vitest";

import {
  CHAPTERS,
  CLOSING_AT,
  FILM_LENGTH,
  FILM_SECONDS,
  chapterAt,
  chapterById,
  timeText,
  type ChapterId,
} from "./chapters";
import {
  FLIPS,
  NIGHT_AT,
  clockAt,
  dayAt,
  dayInMorning,
  duskAt,
  hourAtNight,
} from "./days";
import {
  COST_RANGE,
  DAILY,
  FINISH_DAY,
  FINISH_RANGE,
  LANGUAGES,
  NEW_FINISH_DAY,
  NEW_TOTAL_COST,
  NIGHT,
  PHASES,
  PROMPT,
  TOTAL_COST,
  UNDERSTOOD,
  costByDay,
  money,
} from "./project";
import { DAYS, RUN_LIST } from "./scenes/plan";

describe("the film's chapters", () => {
  it("are the customer's seven steps, in order", () => {
    expect(CHAPTERS.map(({ id }) => id)).toEqual([
      "describe",
      "context",
      "plan",
      "report",
      "build",
      "morning",
      "day14",
    ] satisfies ChapterId[]);
  });

  it("follow each other without a gap and add up to the film", () => {
    let clock = 0;
    for (const chapter of CHAPTERS) {
      expect(chapter.from).toBeCloseTo(clock, 6);
      clock += chapter.seconds;
    }
    expect(FILM_SECONDS).toBeCloseTo(clock, 6);
  });

  it("leave every line on screen long enough to read", () => {
    for (const { id, beats, seconds } of CHAPTERS) {
      expect(beats.length, id).toBeGreaterThan(0);
      beats.forEach((beat, i) => {
        const until = beat.until ?? beats[i + 1]?.at ?? seconds;
        expect(until, beat.line).toBeLessThanOrEqual(seconds);
        // Unhurried reading is about 17 characters a second; the first word needs a moment to arrive.
        expect(until - beat.at, beat.line).toBeGreaterThan(
          beat.line.length / 17 + 0.4
        );
      });
    }
  });

  it("have said everything before the closing card, which stays long enough to choose", () => {
    const last = chapterById("day14");
    const spoken = last.beats[last.beats.length - 1]?.until ?? Infinity;
    expect(last.from + spoken).toBeLessThanOrEqual(CLOSING_AT);
    expect(FILM_SECONDS - CLOSING_AT).toBeGreaterThan(2.5);
  });

  it("write a time the way the player and the button show it", () => {
    expect([timeText(0), timeText(9.9), timeText(65)]).toEqual([
      "0:00",
      "0:09",
      "1:05",
    ]);
    expect(FILM_LENGTH).toBe(timeText(FILM_SECONDS));
  });

  it("say in writing what a reader needs from each", () => {
    const written = (id: ChapterId) => chapterById(id).text;
    expect(written("context")).toMatch(/employees/);
    expect(written("report")).toMatch(/timeline.*total cost.*credit card/s);
    expect(written("build")).toMatch(/repositories.*tenant/s);
    expect(written("day14")).toMatch(
      /working application.*not finished.*timeline.*cost/s
    );
  });

  it("can be found by time: before the start, at a border, in the middle, after the end", () => {
    expect(chapterAt(-1).id).toBe("describe");
    const second = chapterById("context");
    expect(chapterAt(second.from - 0.001).id).toBe("describe");
    expect(chapterAt(second.from).id).toBe("context");
    expect(chapterAt(second.from + second.seconds / 2).id).toBe("context");
    expect(chapterAt(FILM_SECONDS + 5).id).toBe("day14");
    expect(() => chapterById("nothing" as ChapterId)).toThrow(/nothing/);
  });
});

describe("the film's clock", () => {
  it("only moves forward, from day 0 to day 14", () => {
    let before = dayAt(0);
    expect(before).toBe(0);
    for (let t = 0; t <= FILM_SECONDS; t += 0.05) {
      const day = dayAt(t);
      expect(day).toBeGreaterThanOrEqual(before);
      before = day;
    }
    expect(before).toBe(14);
  });

  it("puts each chapter on the day its button names, the last from its first moment", () => {
    for (const { day, from, seconds } of CHAPTERS)
      expect(clockAt(from + seconds / 2), day).toBe(day);
    const [turn] = FLIPS[FLIPS.length - 1] ?? [];
    expect(chapterById("morning").from + (turn ?? 0)).toBeCloseTo(
      chapterById("day14").from,
      6
    );
  });

  it("turns to exactly the days the customer's page has something for", () => {
    expect(FLIPS.map(([, day]) => day)).toEqual(DAILY.map(({ day }) => day));
    FLIPS.forEach(([at, day], i) => {
      const next = FLIPS[i + 1]?.[0] ?? at + 2;
      expect(dayInMorning(next - 0.001), `day ${day}`).toBeCloseTo(day, 1);
    });
  });

  it("shows the hours of the first night in order and ends on the last entry", () => {
    expect(NIGHT_AT).toHaveLength(NIGHT.length);
    expect(hourAtNight(0)).toBe(NIGHT[0]?.time);
    NIGHT.forEach(({ time }, i) =>
      expect(hourAtNight(NIGHT_AT[i] ?? 0), time).toBe(time)
    );
    expect(hourAtNight(60)).toBe(NIGHT[NIGHT.length - 1]?.time);
  });

  it("is dark only during the first night", () => {
    const night = chapterById("build");
    expect(duskAt(night.from - 1)).toBe(0);
    expect(duskAt(night.from + night.seconds / 2)).toBe(1);
    expect(duskAt(night.from + night.seconds)).toBe(0);
    expect(duskAt(FILM_SECONDS)).toBe(0);
  });
});

describe("the example project's figures", () => {
  it("agree with each other", () => {
    expect(Math.max(...PHASES.map(({ to }) => to))).toBe(FINISH_DAY);
    for (const { from, to, name } of [...PHASES, LANGUAGES])
      expect(from, name).toBeLessThan(to);
    const [earliest, latest] = FINISH_RANGE;
    expect(FINISH_DAY).toBeGreaterThan(earliest);
    expect(FINISH_DAY).toBeLessThan(latest);
    const [least, most] = COST_RANGE;
    expect(TOTAL_COST).toBeGreaterThan(least);
    expect(TOTAL_COST).toBeLessThan(most);
    expect(NEW_FINISH_DAY).toBeGreaterThan(FINISH_DAY);
    expect(NEW_TOTAL_COST).toBeGreaterThan(TOTAL_COST);
  });

  it("keep the whole forecast inside the planning chart", () => {
    // Every run-through ends on the chart's axis, and they gather around the day the report names.
    const ends = RUN_LIST.map(({ finish }) => finish).sort((a, b) => a - b);
    expect(ends.length).toBeGreaterThan(50);
    expect(ends[0]).toBeGreaterThan(0);
    expect(ends.at(-1)).toBeLessThan(DAYS);
    expect(FINISH_DAY).toBeLessThan(DAYS * 0.7);
    expect(
      Math.abs((ends[Math.floor(ends.length / 2)] ?? 0) - FINISH_DAY)
    ).toBeLessThan(6);
  });

  it("let the cost grow every day and end at the total", () => {
    expect(costByDay(0)).toBe(0);
    for (let day = 1; day <= FINISH_DAY; day++)
      expect(costByDay(day), `day ${day}`).toBeGreaterThan(costByDay(day - 1));
    expect(costByDay(FINISH_DAY)).toBe(TOTAL_COST);
  });

  it("tick off only what belongs to a part of the work that has begun", () => {
    const partOf = (line: string) => {
      const [, name] =
        [
          [
            /checks passed|problems found|ready for you|first screen|phones/i,
            "",
          ] as const,
          [/sign-in|access|people/i, "Sign-in and access"] as const,
          [/import|project list|search/i, "Your files, searchable"] as const,
          [/slide|chart|powerpoint|report/i, "Slides and reports"] as const,
          [/answer|conversation|source/i, "Chat with a project"] as const,
        ].find(([words]) => words.test(line)) ?? [];
      expect(name, `no part named for "${line}"`).toBeDefined();
      return PHASES.find((phase) => phase.name === name);
    };
    const lines = DAILY.flatMap(({ day, done }) =>
      done.map((line) => ({ day, line, part: partOf(line) }))
    );
    for (const { day, line, part } of lines)
      if (part) expect(part.from, `${line}, day ${day}`).toBeLessThan(day);
    // Each of the four parts under way by day 14 has something to show for it.
    expect(
      new Set(lines.map(({ part }) => part?.name).filter(Boolean)).size
    ).toBe(4);
  });

  it("count the checks upwards from day to day", () => {
    const checks = DAILY.map(({ done }) =>
      Number(/(\d+) checks/.exec(done.join(" "))?.[1])
    );
    expect(checks).toEqual([...checks].sort((a, b) => a - b));
    expect(checks).not.toContain(NaN);
  });

  it("note only what the prompt really says", () => {
    for (const { phrase } of UNDERSTOOD) expect(PROMPT).toContain(phrase);
  });

  it("are written as whole dollars", () => {
    expect([money(0), money(980.4), money(45_500)]).toEqual([
      "$0",
      "$980",
      "$45,500",
    ]);
  });
});

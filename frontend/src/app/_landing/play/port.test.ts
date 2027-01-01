// @vitest-environment node
import fs from "node:fs";
import path from "node:path";

import { beforeAll, describe, expect, it } from "vitest";

import {
  COST_RANGE,
  DAILY,
  LANGUAGES,
  NEW_FINISH_DAY,
  NEW_HIGHEST_COST,
  PARTS_WITH_LANGUAGES,
  PHASES,
  TOTAL_COST,
  halvornOn,
} from "../film/project";
import { PARTS, VERSION, figures } from "./figures";
import { replay } from "./game";
import { decisionsOf, keyOf } from "./fixtures/every-game";
import {
  inFull,
  numbersOf,
  type FourNumbers,
  type GamesRecord,
} from "./fixtures/record";
import { TYPICAL } from "./fixtures/typical";

/**
 * The calculation against `games.json`, which was first written by the model that the game was
 * designed with. After a change on purpose `fixtures/write-games.ts` writes it again, and the diff
 * shows what the change does.
 */
const recorded = JSON.parse(
  fs.readFileSync(path.resolve(__dirname, "fixtures", "games.json"), "utf8")
) as GamesRecord;
const LONG = 180_000;

describe("every game with one answer at a stop", () => {
  const played = new Map<string, FourNumbers>();
  beforeAll(() => {
    const f = figures();
    for (const key of Object.keys(recorded.games)) {
      played.set(key, numbersOf(replay(decisionsOf(key), f)));
    }
  }, LONG);
  /** The games in which one number is another one than recorded. */
  const different = (pick: (game: FourNumbers) => number, at: 0 | 1 | 2 | 3) =>
    Object.entries(recorded.games).flatMap(([key, game]) => {
      const now = played.get(key);
      return now && pick(now) === game[at]
        ? []
        : [`${key}: ${now && pick(now)}, recorded ${game[at]}`];
    });

  it("is one of 1,099, written for these figures", () => {
    expect(Object.keys(recorded.games)).toHaveLength(1_099);
    expect(recorded.version).toBe(VERSION);
  });
  it("ends on the recorded day", () => {
    expect(different(({ day }) => day, 0)).toEqual([]);
  });
  it("has the recorded bill, to the cent", () => {
    expect(different(({ bill }) => bill, 1)).toEqual([]);
  });
  it("pays others the recorded amount, to the cent", () => {
    expect(different(({ out }) => out, 2)).toEqual([]);
  });
  it("takes the recorded days of the own people", () => {
    expect(different(({ days }) => days, 3)).toEqual([]);
  });
});

describe("five games in full", () => {
  it("are the ones that the tests and the pictures use", () => {
    expect(Object.keys(recorded.inFull)).toEqual(
      Object.values(TYPICAL).map(keyOf)
    );
  });
  it.each(Object.entries(TYPICAL))(
    "%s: every line of the bill, and all four numbers at every stop",
    (_, decisions) => {
      const game = inFull(decisions);
      expect(game.at.length).toBeGreaterThan(0);
      expect(game).toEqual(recorded.inFull[keyOf(decisions)]);
    }
  );
});

describe("Halvorn's side", () => {
  it("has the recorded bill, and the one the stops name", () => {
    for (const [day, bill] of Object.entries(recorded.halvorn)) {
      expect(halvornOn(Number(day)).bill, `day ${day}`).toBe(bill);
    }
    expect(
      [14, 42, 70, 98, 126, 148].map((day) => halvornOn(day).bill)
    ).toEqual([4_090, 12_430, 20_990, 30_340, 40_960, 45_500]);
    expect(halvornOn(700).bill).toBe(45_500);
  });
  it("costs at most $50,500 with both languages", () => {
    expect(NEW_HIGHEST_COST).toBe(50_500);
    expect(NEW_HIGHEST_COST - COST_RANGE[1]).toBe(
      halvornOn(NEW_FINISH_DAY).bill - TOTAL_COST
    );
  });
  it("has the film's parts, the last one later by what the languages take", () => {
    expect(PARTS_WITH_LANGUAGES.map(({ from, to }) => [from, to])).toEqual([
      [0, 12],
      [1, 40],
      [4, 76],
      [8, 104],
      [64, 122],
      [88, 128],
      [126, 148],
    ]);
    expect(PARTS_WITH_LANGUAGES.slice(0, 5)).toEqual(PHASES.slice(0, 5));
    expect(PARTS_WITH_LANGUAGES[5]).toBe(LANGUAGES);
  });
  it("builds the same seven parts as the player", () => {
    expect(PARTS.map(({ name }) => name)).toEqual(
      halvornOn(0).parts.map(({ name }) => name)
    );
  });
  it("moves each part from nothing to done, at one desk or more in between", () => {
    for (const [i, { from, to, name }] of PARTS_WITH_LANGUAGES.entries()) {
      const on = (day: number) => halvornOn(day).parts[i];
      expect(on(from), name).toMatchObject({ done: 0, desks: [] });
      expect(on(to), name).toMatchObject({ done: 1, desks: [] });
      for (let day = from + 1; day < to; day++) {
        expect(on(day)?.desks.length, `${name}, day ${day}`).toBeGreaterThan(0);
      }
    }
    expect(halvornOn(40).parts[2]?.desks).toEqual(["build", "check", "test"]);
  });
  it("knows what the film's checks found, and when", () => {
    expect(halvornOn(2).found).toEqual([]);
    expect(halvornOn(3).found).toEqual([{ day: 3, problems: 2 }]);
    expect(halvornOn(148).found).toEqual([
      { day: 3, problems: 2 },
      { day: 11, problems: 4 },
    ]);
    expect(
      DAILY.flatMap(({ done }) => done).filter((line) => /problem/.test(line))
    ).toHaveLength(2);
  });
});

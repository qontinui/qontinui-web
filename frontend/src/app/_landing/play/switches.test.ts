// @vitest-environment node
import { describe, expect, it } from "vitest";

import { figures, totalDays, usd } from "./figures";
import { TYPICAL } from "./fixtures/typical";
import { replay } from "./game";
import { costOf } from "./rules";
import { SWITCHES, resultUnder, switchResults } from "./switches";
import { resultText } from "./words";

/**
 * The table of the plan: what each of the nine assumptions does to four finished games, as the reference
 * model gives it (`model/switches.mjs`). In this order: the typical first game, two people with nothing
 * more decided, and the cheapest games with four and with six people.
 *
 * With no other projects only what others are paid counts, and it is the sum that the bill shows: for six
 * people $22,000, rounded so that both sums add up to the whole bill, where $21,993 alone would be $21,990.
 */
const GAMES = [TYPICAL.first, TYPICAL.two, TYPICAL.four, TYPICAL.six];
const AS_PLAYED = [
  "141 $253,650",
  "306 $239,530",
  "138 $196,410",
  "101 $216,550",
];
const TABLE: Readonly<Record<string, readonly string[]>> = {
  "no-other-projects": [
    "141 $18,810",
    "306 $22,330",
    "138 $21,180",
    "101 $22,000",
  ],
  "two-without-projects": [
    "141 $153,570",
    "306 $22,330",
    "138 $98,460",
    "101 $144,860",
  ],
  small: ["31 $46,670", "61 $49,750", "26 $38,390", "24 $54,070"],
  "agent-alone": ["26 $41,510", "43 $39,430", "26 $41,510", "16 $42,450"],
  "agent-dear": [
    "141 $270,790",
    "306 $248,430",
    "138 $225,210",
    "101 $240,950",
  ],
  "agent-at-night": [
    "108 $184,190",
    "214 $169,670",
    "117 $166,920",
    "88 $186,050",
  ],
  "us-pay": ["141 $434,590", "306 $406,010", "138 $336,310", "101 $364,090"],
  hire: ["193 $266,070", "306 $239,530", "194 $222,900", "164 $243,140"],
  notice: ["148 $250,900", "492 $251,400", "162 $206,470", "101 $215,560"],
};

describe("the nine other assumptions", () => {
  it("are those of the table, in its order", () => {
    expect(SWITCHES.map(({ id }) => id)).toEqual(Object.keys(TABLE));
  });
  it("start from the games as they were played", () => {
    expect(
      GAMES.map((game) => {
        const end = replay(game);
        return `${end.finishedOn} ${usd(costOf(end))}`;
      })
    ).toEqual(AS_PLAYED);
  });
  it.each(Object.entries(TABLE))("give what the table says: %s", (id, row) => {
    expect(
      GAMES.map((game) => {
        const found = switchResults(game).find((one) => one.id === id);
        return `${found?.result.day} ${usd(found?.result.cost ?? NaN)}`;
      })
    ).toEqual(row);
  });
  it("change nothing when nothing is assumed", () => {
    const end = replay(TYPICAL.first);
    expect(resultUnder(TYPICAL.first, {})).toEqual({
      day: end.finishedOn,
      cost: costOf(end),
    });
  });
  it("name the size of the small program as the rules count it", () => {
    const small = SWITCHES.find(({ id }) => id === "small");
    expect(totalDays(figures(small?.instead))).toBeCloseTo(50);
    expect(small?.label).toContain("50 days of work");
  });
  it("are told in one form, also where the program is never done", () => {
    expect(resultText({ day: 31, cost: 46_668 })).toBe(
      "done on day 31, for $46,670"
    );
    expect(resultText({ day: null, cost: 46_668 })).toBe(
      "not done after 700 days, for $46,670"
    );
  });
});

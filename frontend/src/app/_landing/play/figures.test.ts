// @vitest-environment node
import { describe, expect, it } from "vitest";

import { FINISH_DAY, TOTAL_COST } from "../film/project";
import {
  FIGURES,
  GROUPS,
  figures,
  withOwnFigures,
  type FigureRow,
  type Figures,
} from "./figures";
import { LAST_DAY, replay, stateAt } from "./game";
import { costOf, runTo, start } from "./rules";
import { TYPICAL } from "./fixtures/typical";

/** Numbers that need no row of their own, and why. */
const WITHOUT_A_ROW: Readonly<Record<string, string>> = {
  twoPaidAnyway: "one of the other assumptions on the last screen",
  "left.plan.0": "the agent does not do it",
  "left.check.0": "the agent does not do it",
  "left.test.0": "the agent does not do it",
};
const isBased = ({ kind }: FigureRow) =>
  kind === "sourced" || kind === "derived";
const changeable = FIGURES.filter((row) => row.least !== undefined);

/** Every number and every yes or no under `value`, with its path. */
function numbersIn(
  value: unknown,
  at = ""
): Array<[path: string, value: number | boolean]> {
  if (typeof value === "number" || typeof value === "boolean") {
    return [[at, value]];
  }
  if (value === null || typeof value !== "object") return [];
  return Object.entries(value).flatMap(([key, inner]) =>
    numbersIn(inner, at ? `${at}.${key}` : key)
  );
}
const valueAt = (f: Figures, path: string): unknown =>
  path
    .split(".")
    .reduce<unknown>(
      (value, key) => (value as Record<string, unknown> | undefined)?.[key],
      { ...f, halvorn: { price: TOTAL_COST, day: FINISH_DAY } }
    );
const isNear = (a: number, b: number) =>
  Math.abs(a - b) < 1e-3 * Math.max(1, Math.abs(b));

describe("the list of figures", () => {
  it("has 71 rows, each with its own id, in a group", () => {
    expect(FIGURES).toHaveLength(71);
    expect(new Set(FIGURES.map(({ id }) => id)).size).toBe(71);
    expect(new Set(FIGURES.map(({ group }) => group))).toEqual(
      new Set(Object.keys(GROUPS))
    );
  });
  it("gives every row something to show: a number, or words", () => {
    expect(
      FIGURES.filter(({ value, shown }) => (value === null) !== Boolean(shown))
    ).toEqual([]);
    expect(FIGURES.filter(({ shown }) => shown)).toHaveLength(18);
    expect(FIGURES.filter(({ whatIf }) => whatIf)).toHaveLength(6);
  });
  it("names the source, an https link and the day for every row based on one", () => {
    const based = FIGURES.filter(isBased);
    expect(based).toHaveLength(23);
    for (const { id, source, url, read } of based) {
      expect(source, id).toBeTruthy();
      expect(url, id).toMatch(/^https:\/\/\S+$/);
      expect(read, id).toMatch(/^2026-12-(28|29)$/);
    }
  });
  it("gives a reason for every row that is not simply a source's value", () => {
    expect(
      FIGURES.filter(({ kind, basis }) => kind !== "sourced" && !basis)
    ).toEqual([]);
  });
  it("links only over https, and always with the source's name and day", () => {
    for (const { id, source, url, read } of FIGURES) {
      if (!url && !source) continue;
      expect(url, id).toMatch(/^https:\/\//);
      expect(source && read, id).toBeTruthy();
    }
  });
  it("says what is not calculated at Halvorn, and whom that helps", () => {
    expect(FIGURES.find(({ id }) => id === "halvorn-waits")).toMatchObject({
      group: "halvorn",
      shown: "not calculated",
      kind: "chosen",
      favours: "us",
    });
  });
  it("names no vendor of coding agents in any field, links included", () => {
    const vendors =
      /devin|cognition|windsurf|copilot|cursor|claude|anthropic|openai|codex|gemini|google|jules|grok|jetbrains|replit|github|lovable|kiro|\bACU/i;
    expect(
      FIGURES.flatMap((row) => JSON.stringify(row).match(vendors)?.[0] ?? [])
    ).toEqual([]);
  });
});

describe("the list and the rules", () => {
  it("agree on every number that a row sets", () => {
    const f = figures();
    for (const { id, at, value, toRule } of FIGURES) {
      if (!at) continue;
      const rule = valueAt(f, at);
      expect(rule, `${id}: ${at}`).toBeDefined();
      if (value === null) continue;
      const shown = toRule ? toRule(value) : value;
      expect(isNear(Number(rule), shown), `${id}: ${shown}, ${rule}`).toBe(
        true
      );
    }
  });

  const paths = FIGURES.flatMap(({ at }) => at ?? []);
  const hasRow = (path: string) =>
    paths.some((at) => path === at || path.startsWith(`${at}.`));
  const inGermany = new Map(numbersIn(figures()));
  const inTheUs = numbersIn(figures({ place: "us" }));

  it("leave out no number of the calculation", () => {
    expect(inGermany.size).toBeGreaterThan(60);
    expect(
      [...inGermany.keys()].filter(
        (path) => !hasRow(path) && !WITHOUT_A_ROW[path]
      )
    ).toEqual([]);
  });
  it("leave out no number of the US: the row on pay names all that differ", () => {
    const basis = FIGURES.find(({ id }) => id === "place")?.basis ?? "";
    const differ = inTheUs.filter(
      ([path, value]) => inGermany.get(path) !== value
    );
    expect(differ).toHaveLength(7);
    for (const [path, value] of differ) {
      const shown =
        Number(value) < 1
          ? `${Number((100 * Number(value)).toFixed(1))}%`
          : `$${value.toLocaleString("en-US")}`;
      expect(basis, path).toContain(shown);
    }
  });
});

describe("a figure of the visitor's own", () => {
  it("can take the place of 39 of them, within a range around ours", () => {
    expect(changeable).toHaveLength(39);
    for (const { id, value, least = NaN, most = NaN, at } of changeable) {
      expect(at, id).toBeTruthy();
      expect(least <= Number(value) && Number(value) <= most, id).toBe(true);
    }
  });
  it.each(
    changeable.flatMap(({ id, least, most }) => [
      [id, least ?? NaN] as const,
      [id, most ?? NaN] as const,
    ])
  )("%s = %d gives a finite bill", (id, value) => {
    const f = withOwnFigures({ [id]: value });
    for (const end of [runTo(start(f), LAST_DAY), replay(TYPICAL.first, f)]) {
      expect(Number.isFinite(costOf(end))).toBe(true);
      expect(costOf(end)).toBeGreaterThan(0);
    }
  });
  it("sets the number of its row and leaves every other one alone", () => {
    const before = new Map(numbersIn(figures()));
    for (const { id, at = "", most = NaN, toRule } of changeable) {
      const after = numbersIn(withOwnFigures({ [id]: most }));
      const changed = after.filter(([path, now]) => before.get(path) !== now);
      expect(changed, id).toEqual([[at, toRule ? toRule(most) : most]]);
    }
  });
  it("can be one of several, and changes the game", () => {
    const own = withOwnFigures({ talk: 0, "pay-developer": 100_000 });
    expect(own.talk).toBe(0);
    expect(own.year.developer).toBeCloseTo(106_950);
    expect(costOf(stateAt(TYPICAL.first, 14, own))).not.toBe(
      costOf(stateAt(TYPICAL.first, 14))
    );
  });
  it("is refused outside its range, and where the list cannot be changed", () => {
    expect(() => withOwnFigures({ talk: 16 })).toThrow(RangeError);
    expect(() => withOwnFigures({ talk: -1 })).toThrow(RangeError);
    expect(() => withOwnFigures({ talk: NaN })).toThrow(RangeError);
    expect(() => withOwnFigures({ "halvorn-price": 1 })).toThrow(RangeError);
    expect(() => withOwnFigures({ nothing: 1 })).toThrow(RangeError);
  });
});

it("says of an agent that also writes at night what the games show", () => {
  const atNight = FIGURES.find(({ id }) => id === "agent-rests")?.whatIf;
  for (const decisions of Object.values(TYPICAL)) {
    const ours = replay(decisions);
    const theirs = replay(decisions, figures(atNight?.instead));
    expect(theirs.finishedOn).toBeLessThan(ours.finishedOn ?? 0);
    expect(costOf(theirs)).toBeLessThan(costOf(ours));
  }
});

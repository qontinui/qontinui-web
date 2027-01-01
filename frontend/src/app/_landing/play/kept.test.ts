// @vitest-environment node
import { describe, expect, it } from "vitest";

import { everyGame } from "./fixtures/every-game";
import { TYPICAL } from "./fixtures/typical";
import { figures, withOwnFigures, type Figures } from "./figures";
import {
  CARDS,
  LAST_DAY,
  PLAYED,
  WORTH,
  cardOf,
  isWorthAStop,
  replay,
  stateAt,
} from "./game";
import { Kept } from "./kept";
import { OUTLOOKS, outlookAfter, outlookOf } from "./rules";
import { adviceText } from "./words";

const LONG = 180_000;
/** The same numbers in an object of their own, with which nothing was played yet. */
const fresh = (): Figures => figures({});

/** Every object in a value, the value itself included. */
function objectsIn(value: unknown): object[] {
  return typeof value === "object" && value !== null
    ? [value, ...Object.values(value).flatMap(objectsIn)]
    : [];
}
/** Tries to change every field of a value, however deep. */
function expectNoChange(value: unknown): void {
  const objects = objectsIn(value);
  expect(objects.length).toBeGreaterThan(0);
  for (const object of objects) {
    for (const key of Object.keys(object)) {
      expect(() => Reflect.apply(set, object, [key]), key).toThrow(TypeError);
    }
    expect(() => Reflect.apply(set, object, ["more"])).toThrow(TypeError);
  }
}
function set(this: Record<string, unknown>, key: string): void {
  this[key] = 1;
}

describe("what is kept", () => {
  const atStop = () =>
    stateAt(TYPICAL.first, 70, figures(), { beforeDeciding: true });

  it("are figures that nobody can change", () => {
    const before = structuredClone(figures());
    expect(objectsIn(figures()).length).toBeGreaterThan(15);
    expectNoChange(figures());
    expect(figures()).toEqual(before);
    expect(figures()).toEqual(fresh());
  });
  it("still lets a visitor's own figures take their place", () => {
    const own = withOwnFigures({ "speed-large": 5 });
    expect(own.build[1]?.speed).toBe(5);
    expect(figures().build[1]?.speed).toBe(3.4);
  });
  it("are outlooks that nobody can change", () => {
    for (const ask of [
      () => outlookOf(atStop()),
      () => outlookAfter(atStop(), ["take:tester"]),
    ]) {
      const before = { ...ask() };
      expectNoChange(ask());
      expect(ask()).toEqual(before);
    }
  });
  it("are cards that nobody can change", () => {
    const before = structuredClone(cardOf(atStop()));
    expect(before.offers.length).toBeGreaterThan(0);
    expectNoChange(cardOf(atStop()));
    expect(cardOf(atStop())).toEqual(before);
  });
  it("are states of which everybody gets a copy", () => {
    const before = structuredClone(atStop());
    const mine = atStop();
    mine.people.pop();
    mine.bill.pay = 0;
    mine.queue.plan[0] = -1;
    expect(atStop()).toEqual(before);
  });
});

describe("how much is kept", () => {
  it("is at most the limit, without what was not asked for the longest", () => {
    const f = fresh();
    const kept = new Kept<string>(2);
    const worked: string[] = [];
    const ask = (key: string) =>
      kept.get(f, key, () => {
        worked.push(key);
        return key.toUpperCase();
      });
    expect(["a", "b", "a", "c", "a", "b"].map(ask)).toEqual([
      "A",
      "B",
      "A",
      "C",
      "A",
      "B",
    ]);
    expect(worked).toEqual(["a", "b", "c", "b"]);
    expect(kept.size(f)).toBe(2);
    expect(kept.size(fresh())).toBe(0);
  });
  it(
    "stays at the limit after more games than that, with the same results",
    () => {
      const { stops, games } = everyGame(figures());
      const f = fresh();
      const all = games.slice(0, 3 * PLAYED.most);
      expect(all.length).toBeGreaterThan(2 * PLAYED.most);
      for (const { decisions, end } of all) {
        expect(replay(decisions, f)).toEqual(end);
      }
      expect(PLAYED.size(f)).toBe(PLAYED.most);

      const some = stops.slice(0, 3 * CARDS.most);
      expect(some.length).toBeGreaterThan(2 * CARDS.most);
      for (const { s, card } of some) {
        expect(isWorthAStop({ ...s, f })).toBe(true);
        expect(cardOf({ ...s, f })).toEqual(card);
      }
      expect(CARDS.size(f)).toBe(CARDS.most);
      expect(WORTH.size(f)).toBe(WORTH.most);
      expect(OUTLOOKS.size(f)).toBe(OUTLOOKS.most);

      // The first ones were dropped, and come out the same when they are worked out again.
      const [game] = all;
      const [stop] = some;
      if (!game || !stop) throw new Error("no game");
      expect(replay(game.decisions, f)).toEqual(game.end);
      expect(cardOf({ ...stop.s, f })).toEqual(stop.card);
      expect(PLAYED.size(f)).toBe(PLAYED.most);
      expect(CARDS.size(f)).toBe(CARDS.most);
    },
    LONG
  );
  it("has room for a whole game and its advice", () => {
    for (const decisions of Object.values(TYPICAL)) {
      const f = fresh();
      for (const [day] of decisions) {
        cardOf(stateAt(decisions, day, f, { beforeDeciding: true }));
      }
      stateAt(decisions, LAST_DAY, f);
      adviceText(decisions, f);
      for (const kept of [PLAYED, OUTLOOKS, WORTH, CARDS]) {
        expect(kept.size(f)).toBeGreaterThan(0);
        expect(kept.size(f)).toBeLessThan(kept.most);
      }
    }
  });
});

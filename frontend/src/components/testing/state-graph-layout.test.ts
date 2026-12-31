/** Where the states and arrows of the graph stand, in numbers. */

import { describe, expect, it } from "vitest";

import {
  layOutStates,
  scaleIn,
  STATE_WIDTH,
  type Point,
  type StateGraphLayout,
  type Way,
} from "./state-graph-layout";

const way = (from: string, to: string, text = "3 times"): Way => ({
  from,
  to,
  text,
});
const chain = (names: string[]) =>
  names.slice(1).map((to, index) => way(names[index]!, to));

/** The graph's place on a page of 1280 and of 2560 pixels. */
const SMALL = { width: 830, height: 608 };
const LARGE = { width: 2110, height: 608 };

/** The points of a line, close enough together to miss no state. */
const along = (points: Point[]): Point[] =>
  points.slice(1).flatMap((to, index) => {
    const from = points[index]!;
    return Array.from({ length: 51 }, (_, step) => ({
      x: from.x + ((to.x - from.x) * step) / 50,
      y: from.y + ((to.y - from.y) * step) / 50,
    }));
  });

/** Each arrow with the states it passes through. */
const crossings = ({ states, ways }: StateGraphLayout<Way>) =>
  ways.flatMap(({ from, to, points }) =>
    states
      .filter(({ x, y, height }) =>
        along(points).some(
          (point) =>
            point.x > x + 1 &&
            point.x < x + STATE_WIDTH - 1 &&
            point.y > y + 1 &&
            point.y < y + height - 1
        )
      )
      .map(({ name }) => `${from} to ${to} through ${name}`)
  );

const SIX = ["Log in", "Start page", "Orders", "Order", "Lines", "Printed"];

describe("six states in a row", () => {
  it("stand below each other in full size on a small screen", () => {
    const graph = layOutStates(SIX, chain(SIX), SMALL);

    expect(scaleIn(graph, SMALL)).toBe(1);
    expect(new Set(graph.states.map(({ x }) => x)).size).toBe(1);
  });

  it("stand beside each other where there is room", () => {
    const graph = layOutStates(SIX, chain(SIX), LARGE);

    expect(scaleIn(graph, LARGE)).toBe(1);
    expect(new Set(graph.states.map(({ y }) => y)).size).toBe(1);
    expect(graph.height).toBeLessThan(100);
  });
});

it("leads an arrow back round the state beside its way", () => {
  const names = ["Order list", "Order", "Start page"];
  const graph = layOutStates(
    names,
    [
      way("Order list", "Order list"),
      way("Order list", "Order", "3 times, 1 failed"),
      way("Order list", "Start page"),
      way("Order", "Order"),
      way("Order", "Order list"),
    ],
    SMALL
  );

  expect(crossings(graph)).toEqual([]);
  expect(scaleIn(graph, SMALL)).toBe(1);
});

it.each([
  ["beside each other", { width: 1e6, height: 1 }],
  ["below each other", { width: 1, height: 1e6 }],
])("leads no arrow through a state, %s", (_how, space) => {
  // Always the same numbers, so that a failure can be repeated.
  let seed = 7;
  const random = (below: number) =>
    (seed = (seed * 16807) % 2147483647) % below;
  let arrows = 0;

  for (let graphs = 0; graphs < 100; graphs++) {
    const names = Array.from(
      { length: 2 + random(7) },
      (_, index) => `State ${index}${random(5) ? "" : " long name".repeat(6)}`
    );
    const ways = new Map<string, Way>();
    for (let count = 0; count < names.length + 3; count++) {
      const from = names[random(names.length)]!;
      const to = names[random(names.length)]!;
      ways.set(`${from}-${to}`, way(from, to, "3 times, 1 failed"));
    }
    const graph = layOutStates(names, [...ways.values()], space);

    expect(crossings(graph)).toEqual([]);
    for (const { points, label } of graph.ways) {
      for (const { x, y } of [...points, label]) {
        expect(x).toBeGreaterThanOrEqual(0);
        expect(y).toBeGreaterThanOrEqual(0);
        expect(x).toBeLessThanOrEqual(graph.width);
        expect(y).toBeLessThanOrEqual(graph.height);
      }
      // The arrowhead needs a direction.
      const [before, end] = points.slice(-2);
      expect(
        Math.hypot(end!.x - before!.x, end!.y - before!.y)
      ).toBeGreaterThan(1);
      arrows++;
    }
  }

  expect(arrows).toBeGreaterThan(300);
});

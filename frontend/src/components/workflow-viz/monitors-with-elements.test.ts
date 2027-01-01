import { expect, it } from "vitest";
import type { State } from "@/contexts/automation-context/types";
import type { Monitor } from "@/lib/schemas/geometry";
import {
  getMonitorsWithElements,
  getMonitorsWithPlaces,
} from "./monitors-with-elements";

const MONITORS = [{ index: 0 }, { index: 1 }, { index: 2 }] as Monitor[];

function stateWithImageOn(monitors: number[], positioned = true) {
  const searchRegions = positioned ? [{ x: 1, y: 2 }] : [];
  return {
    stateImages: [{ monitors, patterns: [{ searchRegions }] }],
  } as State;
}

it.each([
  ["one monitor", [stateWithImageOn([1])], [1]],
  ["all monitors", [stateWithImageOn([0]), stateWithImageOn([-1])], [0, 1, 2]],
  ["no known place", [stateWithImageOn([-1], false)], []],
])("an image on %s", (_, states, expected) => {
  expect(getMonitorsWithElements(states, MONITORS)).toEqual(expected);
});

const size = { width: 1920, height: 1080 };
const PLACED = [
  { index: 0, x: 0, y: 0, ...size },
  { index: 1, x: 1920, y: 100, ...size },
] as Monitor[];
const at = (x: number, monitors?: number[]) => ({ x, y: 200, monitors });

it.each([
  ["a location on its display", { locations: [at(10, [1])] }, [1]],
  ["a location beside its display", { locations: [at(1930, [0])] }, [1]],
  ["a location without a display", { locations: [at(10)] }, [0]],
  [
    "a region over two displays",
    { regions: [{ ...at(1900, []), width: 50, height: 50 }] },
    [0, 1],
  ],
  ["a location off every display", { locations: [at(-50, [0])] }, []],
])("%s", (_, places, expected) => {
  expect(getMonitorsWithPlaces([places as unknown as State], PLACED)).toEqual(
    expected
  );
});

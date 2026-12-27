import { expect, it } from "vitest";
import type { State } from "@/contexts/automation-context/types";
import type { Monitor } from "@/lib/schemas/geometry";
import { getMonitorsWithElements } from "./monitors-with-elements";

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

import { describe, expect, it } from "vitest";
import { TransitionAnimationController } from "./TransitionAnimationController";

const region = { x: 100, y: 200, width: 20, height: 40 };
const states = [
  {
    id: "s",
    name: "Home",
    stateImages: [
      {
        id: "stateimage-1",
        patterns: [{ imageId: "i", searchRegions: [region] }],
      },
    ],
    locations: [{ id: "l", x: 5, y: 6 }],
  },
];
const image = { type: "image", imageIds: ["stateimage-1"] };

/** How the last of the actions is animated. */
function animated(...actions: [type: string, config: object][]) {
  const controller = new TransitionAnimationController(() => {});
  const workflow = {
    id: "w",
    name: "W",
    actions: actions.map(([type, config], index) => ({
      id: `a${index}`,
      type,
      config,
    })),
    connections: {},
  };
  const transition = {
    id: "t",
    type: "IncomingTransition",
    toState: "s",
    workflows: ["w"],
  };
  controller.loadTransition(
    transition as never,
    states as never,
    [workflow] as never
  );
  return controller.getData()!.actionSequence.at(-1)!;
}

describe("the animation of an action", () => {
  it.each([
    [{ target: { type: "coordinates", coordinates: { x: 3, y: 4 } } }, 3, 4],
    [{ target: "Coordinates", x: 3, y: 4 }, 3, 4],
    [{ x: 3, y: 4 }, 3, 4],
    [{ target: { type: "lastFindResult" } }, 110, 220],
    [{ target: "Last Find Result" }, 110, 220],
    [{ target: { type: "image", imageIds: ["i"] } }, 110, 220],
    [{ target: "StateImage", stateImageId: "stateimage-1" }, 110, 220],
    [{ target: "StateImage", stateId: "s" }, 110, 220],
    [{ target: "StateLocation", locationId: "l" }, 5, 6],
  ])("clicks and moves to %j", (config, x, y) => {
    for (const type of ["CLICK", "MOUSE_DOWN", "MOUSE_UP", "MOUSE_MOVE"]) {
      const { endPosition } = animated(
        ["FIND", { target: image }],
        [type, config]
      );
      expect(endPosition).toEqual({ x, y });
    }
  });

  it.each([region, { type: "region", region }])(
    "drags to the centre of the region in %j",
    (destination) => {
      const drag = animated(["DRAG", { source: image, destination }]);
      expect(drag.endPosition).toEqual({ x: 110, y: 220 });
    }
  );

  it("does not guess where the mouse is", () => {
    const config = { target: { type: "currentPosition" }, x: 3, y: 4 };
    expect(animated(["CLICK", config]).endPosition).toBeUndefined();
  });

  it("drags from the source to the destination", () => {
    const drag = animated([
      "DRAG",
      { source: image, destination: { x: 1, y: 2 } },
    ]);
    expect(drag.startPosition).toEqual({ x: 110, y: 220 });
    expect(drag.endPosition).toEqual({ x: 1, y: 2 });
  });

  it.each([
    [{ keys: ["a"], modifiers: ["ctrl"] }, "Ctrl + A"],
    [{ key: "{CTRL+A}" }, "Ctrl + A"],
    [{ keys: [] }, "KEY"],
  ])("labels the keys of %j", (config, label) => {
    expect(animated(["KEY_PRESS", config]).label).toBe(label);
  });
});

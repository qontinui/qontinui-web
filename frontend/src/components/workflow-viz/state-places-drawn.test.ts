/**
 * The transition preview draws a region and a location, and a click on one,
 * where their numbers say. A display change that converts them moves nothing.
 */
import { expect, it, vi } from "vitest";
import type { State, Transition } from "@/contexts/automation-context/types";
import type { Workflow } from "@/lib/action-schema/action-types";
import type { Monitor } from "@/lib/schemas/geometry";
import {
  assignPlaceMonitors,
  noPlaceChanges,
} from "@/lib/state-place-monitors";
import {
  TransitionAnimationController,
  type UseTransitionAnimationResult,
} from "./TransitionAnimationController";
import { drawStates } from "./TransitionAnimationCanvas-utils";
import type { MonitorCanvasBounds } from "./useMonitorCanvas";

const size = { width: 1920, height: 1080 };
const monitors = [
  { index: 0, x: 0, y: 0, ...size },
  { index: 1, x: 1920, y: 100, ...size },
] as Monitor[];

const place = { id: "p", name: "Menu", x: 1930, y: 120, monitors: [0] };
const before = {
  id: "s",
  name: "State",
  stateImages: [],
  regions: [{ ...place, width: 40, height: 20 }],
  locations: [{ ...place, fixed: true, anchor: false }],
} as unknown as State;
const changes = noPlaceChanges();
const after: State = {
  ...before,
  regions: before.regions.map((r) =>
    assignPlaceMonitors(r, [1], monitors, changes)
  ),
  locations: before.locations.map((l) =>
    assignPlaceMonitors(l, [1], monitors, changes)
  ),
};

function drawn(state: State) {
  const fillRect = vi.fn();
  const arc = vi.fn();
  const ctx = new Proxy({} as CanvasRenderingContext2D, {
    get: (_, key) =>
      key === "fillRect" ? fillRect : key === "arc" ? arc : vi.fn(),
    set: () => true,
  });
  drawStates(
    ctx,
    { originStates: [state], targetStates: [] } as unknown as NonNullable<
      UseTransitionAnimationResult["data"]
    >,
    { phase: "idle", progress: 0 } as Parameters<typeof drawStates>[2],
    new Map(),
    { minX: -100, minY: 0 } as MonitorCanvasBounds,
    monitors
  );
  return {
    region: fillRect.mock.calls[0]!.slice(0, 2),
    location: arc.mock.calls[0]!.slice(0, 2),
  };
}

function clicked(state: State) {
  const controller = new TransitionAnimationController(vi.fn());
  controller.loadTransition(
    {
      id: "t",
      type: "OutgoingTransition",
      fromState: "s",
      activateStates: [],
      deactivateStates: [],
      workflows: ["w"],
    } as unknown as Transition,
    [state],
    [
      {
        id: "w",
        name: "Workflow",
        actions: [
          {
            id: "a",
            type: "CLICK",
            config: { target: "StateLocation", locationId: "p" },
          },
        ],
        connections: {},
      } as unknown as Workflow,
    ],
    monitors
  );
  return controller.getData()!.actionSequence[0]!.endPosition;
}

it("draws a converted place where it was", () => {
  expect(after.regions[0]).toMatchObject({ x: 10, y: 20, monitors: [1] });
  expect(drawn(before)).toEqual({ region: [2030, 120], location: [2030, 120] });
  expect(drawn(after)).toEqual(drawn(before));
});

it("shows a click on a converted location where it was", () => {
  expect(clicked(before)).toEqual({ x: 1930, y: 120 });
  expect(clicked(after)).toEqual({ x: 1930, y: 120 });
});

it("draws a saved region that has its numbers in its bounds only", () => {
  const { x, y, width, height, ...saved } = after.regions[0]!;
  const bounds = { x, y, width, height };
  const regions = [{ ...saved, bounds }] as State["regions"];
  expect(drawn({ ...after, regions }).region).toEqual(drawn(before).region);
});

it("draws a place without a display at its numbers", () => {
  const none = {
    ...before,
    regions: [{ ...before.regions[0]!, monitors: undefined }],
  };
  expect(drawn(none).region).toEqual([2030, 120]);
});

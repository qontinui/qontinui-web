import { beforeEach, describe, expect, it, vi } from "vitest";
import type {
  StateLocation,
  StateRegion,
} from "@/contexts/automation-context/types";

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { onDesktop } from "./extraction-placement";
import {
  assignPlaceMonitors,
  describePlaceFrame,
  placesToCheck,
  noPlaceChanges,
  reportPlaceChanges,
} from "./state-place-monitors";

const size = { width: 1920, height: 1080 };
const known = [
  { index: 0, x: 0, y: 0, ...size },
  { index: 1, x: 1920, y: 100, ...size },
];

const region = (over: Partial<StateRegion> = {}): StateRegion => ({
  id: "r",
  name: "Menu",
  x: 1930,
  y: 120,
  width: 40,
  height: 20,
  ...over,
});
const location = (over: Partial<StateLocation> = {}): StateLocation => ({
  id: "l",
  name: "Button",
  x: 1930,
  y: 120,
  fixed: true,
  anchor: false,
  ...over,
});

beforeEach(() => vi.clearAllMocks());

/** Changes the display of a place and reports it, as the editor does. */
function assign<T extends StateRegion | StateLocation>(
  place: T,
  monitors: number[],
  displays = known
) {
  const changes = noPlaceChanges();
  const after = assignPlaceMonitors(place, monitors, displays, changes);
  reportPlaceChanges(changes);
  return { after, changes };
}

it("keeps the place of a region on the desktop when its first monitor changes", () => {
  const before = region({ monitors: [0] });
  const { after } = assign(before, [1]);
  expect(after).toEqual(region({ x: 10, y: 20, monitors: [1] }));
  expect(onDesktop(after, known)).toMatchObject({ x: 1930, y: 120 });
});

describe.each([
  ["region", region],
  ["location", location],
] as const)("the display of a %s", (kind, place) => {
  const make = place as (over?: object) => StateRegion | StateLocation;

  it("keeps the numbers and says nothing if the first monitor stays", () => {
    const { after } = assign(make({ monitors: [0] }), [0, 1]);
    expect(after).toEqual(make({ monitors: [0, 1] }));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("warns if the display that it is on is removed after the first", () => {
    const { after, changes } = assign(make({ monitors: [0, 1] }), [0]);
    expect(after).toEqual(make({ monitors: [0] }));
    expect(placesToCheck(changes)).toBe(1);
    expect(toast.warning).toHaveBeenCalledWith(
      `1 ${kind} was not on the new display`,
      expect.anything()
    );
  });

  it("does not warn again about a place that was on none before", () => {
    const { changes } = assign(make({ x: -50, monitors: [0, 1] }), [0]);
    expect(placesToCheck(changes)).toBe(0);
  });

  it("keeps a linked place, which is wherever its image is found", () => {
    const linked = { referenceImageId: "image", fixed: false };
    const { after } = assign(make({ ...linked, monitors: [0] }), [1]);
    expect(after).toEqual(make({ ...linked, monitors: [1] }));
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  });

  it("keeps the numbers of a place that had no display, and says so", () => {
    const { after, changes } = assign(make({ name: "Spot" }), [1]);
    expect(after).toEqual(make({ name: "Spot", monitors: [1] }));
    expect(placesToCheck(changes)).toBe(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(
      `1 ${kind} was given a display for the first time`,
      {
        description:
          "The numbers now count from Display 1, because no display was set " +
          "before. Check the place of Spot.",
      }
    );
  });

  it("says that a converted place is where it was", () => {
    const { after, changes } = assign(make({ monitors: [0] }), [1]);
    expect(after).toMatchObject({ x: 10, y: 20, monitors: [1] });
    expect(placesToCheck(changes)).toBe(0);
    expect(toast.warning).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledWith(
      `1 ${kind} was converted to the new display setting`,
      { description: "The place on the desktop is the same as before." }
    );
  });

  it("warns if a converted place is not on the new display", () => {
    const { after, changes } = assign(make({ x: 5, y: 5, monitors: [0] }), [1]);
    expect(after).toMatchObject({ x: -1915, y: -95 });
    expect(placesToCheck(changes)).toBe(1);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledWith(
      `1 ${kind} was not on the new display`,
      {
        description: expect.stringContaining(
          "Set again in Create Regions & Locations"
        ),
      }
    );
  });

  it("keeps the numbers and warns if it is not known where a display is", () => {
    const { after, changes } = assign(make({ monitors: [0] }), [1], []);
    expect(after).toEqual(make({ monitors: [1] }));
    expect(placesToCheck(changes)).toBe(1);
    expect(toast.warning).toHaveBeenCalledWith(`1 ${kind} was not converted`, {
      description: expect.stringMatching(
        /not known where the displays are.*now mean another place.*Set again in Create Regions & Locations/
      ),
    });
  });

  it("ends at the same place on a way over no display", () => {
    const { after: none } = assign(make({ monitors: [0] }), []);
    const { after } = assign(none, [1]);
    expect(after).toMatchObject({ x: 10, y: 20, monitors: [1] });
  });

  it("counts from the desktop's corner after a deselection without a runner", () => {
    const { after: none } = assign(make({ monitors: [1] }), [], []);
    expect(none).toMatchObject({ x: 1930, y: 120, monitors: [] });
    const { after } = assign(none, [1]);
    expect(after).toMatchObject({ x: 10, y: 20, monitors: [1] });
  });

  it("describes what the numbers count from", () => {
    const describeIt = (monitors?: number[], x = 10) =>
      describePlaceFrame(make({ x, y: 20, monitors }), known);
    expect(describeIt([1])).toBe("from Display 1");
    expect(describeIt([])).toBe("on the whole desktop");
    expect(describeIt([-1])).toBe("on the whole desktop");
    expect(describeIt()).toBe("no display chosen yet");
    expect(describeIt([1], -500)).toBe("from Display 1, outside this display");
    expect(describeIt([1, 0], -5000)).toBe(
      "from Display 1, outside these displays"
    );
    expect(describePlaceFrame(make({ x: -500, monitors: [1] }), [])).toBe(
      "from Display 1"
    );
  });
});

it("converts a fixed location that also names an image", () => {
  const { after } = assign(
    location({ referenceImageId: "image", monitors: [0] }),
    [1]
  );
  expect(after).toMatchObject({ x: 10, y: 20 });
});

it("converts the bounds of a region together with its numbers", () => {
  const bounds = { x: 1940, y: 130, width: 10, height: 10 };
  const { after } = assign(region({ bounds, monitors: [0] }), [1]);
  expect(after).toMatchObject({ x: 10, y: 20 });
  expect(after.bounds).toEqual({ x: 20, y: 30, width: 10, height: 10 });
});

it("makes one report for all places, and names at most three of them", () => {
  const changes = noPlaceChanges();
  for (const name of ["A", "B", "C"]) {
    assignPlaceMonitors(region({ name }), [1], known, changes);
  }
  for (const name of ["D", "E"]) {
    assignPlaceMonitors(location({ name }), [1], known, changes);
  }
  reportPlaceChanges(changes);
  expect(toast.warning).toHaveBeenCalledTimes(1);
  expect(toast.warning).toHaveBeenCalledWith(
    "5 regions and locations were given a display for the first time",
    {
      description: expect.stringContaining("the place of A, B, C, and 2 more."),
    }
  );
});

it("converts a saved region that has its numbers in its bounds only", () => {
  const changes = noPlaceChanges();
  const { x, y, width, height, ...saved } = region({});
  const bounds = { x, y, width, height };
  const after = assignPlaceMonitors(
    { ...saved, bounds, monitors: [] } as unknown as StateRegion,
    [1],
    known,
    changes
  );
  const moved = { ...bounds, x: x - 1920, y: y - 100 };
  expect(after).toMatchObject({ ...moved, bounds: moved });
  expect(changes.converted).toEqual([{ kind: "region", name: after.name }]);
});

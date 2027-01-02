import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { State } from "@/stores/automation";

const size = { width: 1920, height: 1080 };
const runner = vi.hoisted(() => ({
  monitors: [] as object[],
  isRunnerConnected: true,
}));
vi.mock("@/hooks/useRunnerMonitors", () => ({
  useRunnerMonitors: () => runner,
}));
const toast = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));

import { SearchRegionDialog } from "./SearchRegionDialog";

const region = (x: number, y: number, over = {}) => ({
  id: "r",
  name: "Region",
  x,
  y,
  width: 40,
  height: 20,
  ...over,
});

beforeEach(() => {
  vi.clearAllMocks();
  runner.isRunnerConnected = true;
  runner.monitors = [
    { index: 0, x: 0, y: 0, ...size },
    { index: 1, x: 1920, y: 100, ...size },
  ];
});

function add(
  stateRegion: object,
  monitors: number[] | undefined,
  patternIndex?: number
) {
  const updateStateImage = vi.fn();
  render(
    <SearchRegionDialog
      showAddSearchRegionDialog={{ stateImageIndex: 0, patternIndex }}
      state={
        {
          id: "s",
          regions: [stateRegion],
          stateImages: [
            { id: "i", monitors, patterns: [{ id: "p", searchRegions: [] }] },
          ],
        } as unknown as State
      }
      setShowAddSearchRegionDialog={vi.fn()}
      updateStateImage={updateStateImage}
    />
  );
  fireEvent.click(screen.getByText("Region"));
  return updateStateImage;
}

it("gives the region the coordinates of the StateImage", () => {
  const update = add(region(10, 20, { monitors: [1] }), [-1]);
  expect(update).toHaveBeenCalledWith(0, {
    searchRegions: [expect.objectContaining({ x: 1930, y: 120, width: 40 })],
  });
});

it("does the same for a pattern", () => {
  const update = add(region(1930, 120, { monitors: [-1] }), [1], 0);
  expect(update).toHaveBeenCalledWith(0, {
    patterns: [
      expect.objectContaining({
        searchRegions: [expect.objectContaining({ x: 10, y: 20 })],
      }),
    ],
  });
});

it("adds a linked region as it is", () => {
  runner.isRunnerConnected = false;
  const linked = region(1, 2, { monitors: [1], referenceImageId: "other" });
  expect(add(linked, [0])).toHaveBeenCalledWith(0, {
    searchRegions: [
      expect.objectContaining({ x: 1, y: 2, referenceImageId: "other" }),
    ],
  });
});

it("adds a region that it cannot convert as it is, and says so", () => {
  runner.isRunnerConnected = false;
  const update = add(region(10, 20, { monitors: [0] }), undefined);
  expect(update).toHaveBeenCalledWith(0, {
    searchRegions: [expect.objectContaining({ x: 10, y: 20 })],
  });
  expect(toast.warning).toHaveBeenCalledTimes(1);
});

it("does not add a region on a display that the StateImage is not on", () => {
  expect(add(region(10, 20, { monitors: [1] }), [0])).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledTimes(1);
});

it.each([
  ["no monitors", undefined, true],
  ["a monitor", [0], undefined],
])(
  "marks a region of no display on a StateImage with %s",
  (_, monitors, frameUnknown) => {
    const update = add(region(10, 20), monitors);
    const [added] = update.mock.calls[0]![1].searchRegions;
    expect(added.frameUnknown).toBe(frameUnknown);
  }
);

it.each([
  ["a display", [1], "now count from Display 1"],
  ["all displays", [-1], "are now read on the whole desktop"],
])(
  "keeps the numbers of a region of no display on a StateImage with %s",
  (_, monitors, said) => {
    // Read as desktop coordinates these would be off Display 1
    const update = add(region(100, 20), monitors);
    expect(update).toHaveBeenCalledWith(0, {
      searchRegions: [expect.objectContaining({ x: 100, y: 20 })],
    });
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      'No display was chosen for "Region"',
      { description: expect.stringContaining(said) }
    );
  }
);

import { beforeEach, expect, it, vi } from "vitest";
import type { StateImage } from "@/contexts/automation-context/types";

const toast = vi.hoisted(() => ({ success: vi.fn(), warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import {
  assignMonitors,
  noRegionChanges,
  reportRegionChanges,
} from "./state-image-monitors";

const size = { width: 1920, height: 1080 };
const KNOWN = [
  { index: 0, x: 0, y: 0, ...size },
  { index: 1, x: 1920, y: 100, ...size },
];

const region = (x: number, y: number, over = {}) => ({
  id: "r",
  name: "Region",
  x,
  y,
  width: 40,
  height: 20,
  ...over,
});

const image = (over: object) =>
  ({
    id: "image",
    name: "Image",
    shared: false,
    patterns: [{ id: "p", fixed: true, searchRegions: [region(1930, 120)] }],
    searchRegions: [region(1940, 130)],
    ...over,
  }) as unknown as StateImage;

beforeEach(() => vi.clearAllMocks());

it("converts the regions of the StateImage and of its patterns", () => {
  const changes = noRegionChanges();
  const moved = assignMonitors(image({ monitors: [-1] }), [1], KNOWN, changes);

  expect(moved.monitors).toEqual([1]);
  expect(moved.patterns[0]!.searchRegions).toEqual([region(10, 20)]);
  expect(moved.searchRegions).toEqual([region(20, 30)]);
  expect(changes).toEqual({ converted: 2, elsewhere: 0, unconverted: 0 });
});

it("changes no region when the first monitor stays", () => {
  const before = image({ monitors: [0] });
  const changes = noRegionChanges();
  expect(assignMonitors(before, [0, 1], [], changes)).toEqual({
    ...before,
    monitors: [0, 1],
  });
  expect(changes).toEqual(noRegionChanges());
});

it("leaves linked regions alone", () => {
  const linked = region(1, 2, { referenceImageId: "other" });
  const changes = noRegionChanges();
  const moved = assignMonitors(
    image({ patterns: [], searchRegions: [linked] }),
    [1],
    KNOWN,
    changes
  );
  expect(moved.searchRegions).toEqual([linked]);
  expect(changes).toEqual(noRegionChanges());
});

it("leaves the page boxes of web extraction alone, and only those", () => {
  const box = region(1, 2, { id: "box" });
  const moved = assignMonitors(
    image({
      source: "web-extraction",
      patterns: [{ id: "p", searchRegions: [box] }],
      searchRegions: [box, region(1930, 120)],
    }),
    [1],
    KNOWN,
    noRegionChanges()
  );
  expect(moved.patterns[0]!.searchRegions).toEqual([box]);
  expect(moved.searchRegions).toEqual([box, region(10, 20)]);
});

it("keeps and counts regions when a monitor is not known", () => {
  const before = image({ monitors: [0] });
  const changes = noRegionChanges();
  const moved = assignMonitors(before, [1], [], changes);
  expect(moved.searchRegions).toEqual(before.searchRegions);
  expect(changes).toEqual({ converted: 0, elsewhere: 0, unconverted: 2 });
});

it("counts regions that are not on the new monitor", () => {
  const changes = noRegionChanges();
  assignMonitors(
    image({ monitors: [0], patterns: [], searchRegions: [region(5, 6)] }),
    [1],
    KNOWN,
    changes
  );
  expect(changes).toEqual({ converted: 0, elsewhere: 1, unconverted: 0 });
});

it("tells the user each outcome, and nothing without one", () => {
  reportRegionChanges(noRegionChanges());
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.warning).not.toHaveBeenCalled();

  reportRegionChanges({ converted: 1, elsewhere: 2, unconverted: 3 });
  expect(toast.success).toHaveBeenCalledWith(
    expect.stringContaining("1 search region was converted"),
    expect.anything()
  );
  expect(toast.warning).toHaveBeenCalledWith(
    expect.stringContaining("2 search regions were set on another display"),
    expect.anything()
  );
  expect(toast.warning).toHaveBeenCalledWith(
    "3 search regions were not converted",
    { description: expect.stringContaining("Set the search regions again") }
  );
});

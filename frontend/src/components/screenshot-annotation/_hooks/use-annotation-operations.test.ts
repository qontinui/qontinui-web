/**
 * useAnnotationOperations — editing an annotation keeps the rest of the
 * state's item (plan
 * `2026-12-27-web-state-import-export-and-annotation-keep-every-field`
 * Phase 1).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type {
  State,
  StateLocation,
  StateRegion,
} from "../../../contexts/automation-context/types";
import type {
  Screenshot,
  ScreenshotLocation,
  ScreenshotRegion,
} from "../../../types/Screenshot";

const updateState = vi.fn<(state: State) => Promise<void>>();
const updateScreenshot = vi.fn<(screenshot: Screenshot) => Promise<void>>();

vi.mock("../../../contexts/automation-context", () => ({
  useAutomation: () => ({ screenshots: [], updateState, updateScreenshot }),
}));

const runner = vi.hoisted(() => ({
  monitors: [] as object[],
  isRunnerConnected: false,
}));
vi.mock("@/hooks/useRunnerMonitors", () => ({
  useRunnerMonitors: () => runner,
}));

const toast = vi.hoisted(() => ({ warning: vi.fn() }));
vi.mock("sonner", () => ({ toast }));

import { useAnnotationOperations } from "./use-annotation-operations";

const STATE = "state-1";

function annotatedRegion(
  over: Partial<ScreenshotRegion> = {}
): ScreenshotRegion {
  return {
    id: "region-1",
    screenshotId: "shot-1",
    stateId: STATE,
    name: "Region",
    type: "StateRegion",
    bounds: { x: 1, y: 2, width: 3, height: 4 },
    ...over,
  };
}

function annotatedLocation(
  over: Partial<ScreenshotLocation> = {}
): ScreenshotLocation {
  return {
    id: "location-1",
    screenshotId: "shot-1",
    stateId: STATE,
    name: "Location",
    x: 1,
    y: 2,
    ...over,
  };
}

const stateRegion: StateRegion = {
  id: "region-1",
  name: "Region",
  x: 1,
  y: 2,
  width: 3,
  height: 4,
  referenceImageId: "image-1",
  bounds: { x: 1, y: 2, width: 3, height: 4 },
  monitors: [1, 2],
};

const stateLocation: StateLocation = {
  id: "location-1",
  name: "Location",
  x: 1,
  y: 2,
  fixed: false,
  anchor: false,
  referenceImageId: "image-1",
  position: { percentW: 1, percentH: 1, positionName: "BOTTOMRIGHT" },
  anchorType: "BOTTOM_RIGHT",
  percentW: 1,
  percentH: 1,
  monitors: [1],
  metadata: { note: "kept" },
};

function stateWith(over: Partial<State>): State {
  return {
    id: STATE,
    name: "State",
    description: "",
    stateImages: [],
    regions: [],
    locations: [],
    strings: [],
    position: { x: 0, y: 0 },
    ...over,
  };
}

function render(
  state: State,
  annotations: Partial<Pick<Screenshot, "regions" | "locations" | "monitors">>
) {
  const selectedScreenshot: Screenshot = {
    id: "shot-1",
    name: "Shot",
    imageData: "",
    width: 100,
    height: 100,
    uploadedAt: new Date(0),
    associatedStates: [STATE],
    regions: [],
    locations: [],
    ...annotations,
  };
  const { result } = renderHook(() =>
    useAnnotationOperations(
      [state],
      {
        selectedScreenshot,
        openRegions: [],
        openLocations: [],
        activeRegionTab: null,
        activeLocationTab: null,
      },
      {
        setScreenshots: vi.fn(),
        setSelectedScreenshot: vi.fn(),
        setSelectedRegion: vi.fn(),
        setSelectedLocation: vi.fn(),
        setOpenRegions: vi.fn(),
        setOpenLocations: vi.fn(),
        setActiveRegionTab: vi.fn(),
        setActiveLocationTab: vi.fn(),
        setShowRegionPanel: vi.fn(),
        setShowLocationPanel: vi.fn(),
      },
      vi.fn()
    )
  );
  return result.current;
}

function savedState(): State {
  expect(updateState).toHaveBeenCalledTimes(1);
  return updateState.mock.calls[0]![0];
}

async function editRegion(state: State, edited: ScreenshotRegion) {
  const operations = render(state, { regions: [annotatedRegion()] });
  await act(() => operations.handleRegionUpdate(edited));
  return savedState();
}

async function editLocation(state: State, edited: ScreenshotLocation) {
  const operations = render(state, { locations: [annotatedLocation()] });
  await act(() => operations.handleLocationUpdate(edited));
  return savedState();
}

beforeEach(() => {
  toast.warning.mockClear();
  updateState.mockReset().mockResolvedValue(undefined);
  updateScreenshot.mockReset().mockResolvedValue(undefined);
  Object.assign(runner, { monitors: [], isRunnerConnected: false });
});

describe("editing a region annotation", () => {
  const moved = annotatedRegion({
    name: "Renamed",
    bounds: { x: 10, y: 20, width: 30, height: 40 },
    linkedStateObjectId: "image-1",
  });

  it("keeps the monitors of the state's item: region", async () => {
    const saved = await editRegion(
      stateWith({ regions: [stateRegion] }),
      moved
    );
    expect(saved.regions).toHaveLength(1);
    expect(saved.regions[0]!.monitors).toEqual([1, 2]);
  });

  it("brings the changed name and rectangle, without the stale bounds", async () => {
    const saved = await editRegion(
      stateWith({ regions: [stateRegion] }),
      moved
    );
    expect(saved.regions[0]).toMatchObject({
      name: "Renamed",
      x: 10,
      y: 20,
      width: 30,
      height: 40,
      referenceImageId: "image-1",
    });
    expect(saved.regions[0]!.bounds).toBeUndefined();
  });

  it("removes the link when the annotation has none", async () => {
    const saved = await editRegion(
      stateWith({ regions: [stateRegion] }),
      annotatedRegion()
    );
    expect(saved.regions[0]!.referenceImageId).toBeUndefined();
  });

  it("drops the place on the old image when the link changes", async () => {
    const placed = {
      ...stateRegion,
      position: { percentW: 0, percentH: 1 },
      offsetX: 5,
      offsetY: 6,
    };
    const relinked = await editRegion(
      stateWith({ regions: [placed] }),
      annotatedRegion({ linkedStateObjectId: "image-2" })
    );
    expect(relinked.regions[0]).toMatchObject({
      referenceImageId: "image-2",
      monitors: [1, 2],
    });
    expect(relinked.regions[0]!.position).toBeUndefined();
    expect(relinked.regions[0]!.offsetX).toBeUndefined();
    expect(relinked.regions[0]!.offsetY).toBeUndefined();
  });

  it("leaves an item of another id untouched", async () => {
    const other = { ...stateRegion, id: "region-2", monitors: [3] };
    const saved = await editRegion(
      stateWith({ regions: [other, stateRegion] }),
      moved
    );
    expect(saved.regions.find((r) => r.id === "region-2")).toBe(other);
  });

  it("gives a new item no monitors", async () => {
    const operations = render(stateWith({}), {});
    await act(() => operations.handleRegionCreate(annotatedRegion()));
    expect(savedState().regions).toHaveLength(1);
    expect(savedState().regions[0]!.monitors).toBeUndefined();
  });

  it("keeps the position and offsets of a pattern's search region", async () => {
    const position = { percentW: 0, percentH: 1 };
    const state = stateWith({
      stateImages: [
        {
          id: "image-1",
          name: "Image",
          shared: false,
          patterns: [
            {
              id: "pattern-1",
              fixed: false,
              searchRegions: [
                {
                  id: "region-1",
                  name: "Search",
                  x: 1,
                  y: 2,
                  width: 3,
                  height: 4,
                  referenceImageId: "image-2",
                  position,
                  offsetX: 5,
                  offsetY: 6,
                },
              ],
            },
          ],
        },
      ],
    });
    const saved = await editRegion(
      state,
      annotatedRegion({
        type: "SearchRegion",
        bounds: { x: 10, y: 20, width: 30, height: 40 },
        linkedStateObjectId: "image-2",
        saveToStateImageId: "image-1",
        saveToStateImageStateId: STATE,
      })
    );
    expect(saved.stateImages[0]!.patterns[0]!.searchRegions).toEqual([
      {
        id: "region-1",
        name: "Region",
        x: 10,
        y: 20,
        width: 30,
        height: 40,
        referenceImageId: "image-2",
        position,
        offsetX: 5,
        offsetY: 6,
      },
    ]);
  });
});

describe("editing a location annotation", () => {
  const moved = annotatedLocation({
    name: "Renamed",
    x: 10,
    y: 20,
    referenceImageId: "image-1",
    percentW: 0,
    percentH: 0,
  });

  it("keeps the monitors of the state's item: location", async () => {
    const saved = await editLocation(
      stateWith({ locations: [stateLocation] }),
      moved
    );
    expect(saved.locations).toHaveLength(1);
    expect(saved.locations[0]!.monitors).toEqual([1]);
    expect(saved.locations[0]!.metadata).toEqual({ note: "kept" });
  });

  it("brings the changed name and point", async () => {
    const saved = await editLocation(
      stateWith({ locations: [stateLocation] }),
      moved
    );
    expect(saved.locations[0]).toMatchObject({
      name: "Renamed",
      x: 10,
      y: 20,
      referenceImageId: "image-1",
    });
  });

  it("does not keep the old place on the image", async () => {
    const saved = await editLocation(
      stateWith({ locations: [stateLocation] }),
      moved
    );
    const location = saved.locations[0]!;
    expect(location.position).not.toEqual(stateLocation.position);
    expect(location.anchorType).not.toBe("BOTTOM_RIGHT");
    expect(location.percentW).not.toBe(1);
    expect(location.percentH).not.toBe(1);
  });

  it("removes the link when the annotation has none", async () => {
    const saved = await editLocation(
      stateWith({ locations: [stateLocation] }),
      annotatedLocation()
    );
    expect(saved.locations[0]!.referenceImageId).toBeUndefined();
  });

  it("leaves an item of another id untouched", async () => {
    const other = { ...stateLocation, id: "location-2", monitors: [3] };
    const saved = await editLocation(
      stateWith({ locations: [other, stateLocation] }),
      moved
    );
    expect(saved.locations.find((l) => l.id === "location-2")).toBe(other);
  });

  it("gives a new item no monitors", async () => {
    const operations = render(stateWith({}), {});
    await act(() => operations.handleLocationCreate(annotatedLocation()));
    expect(savedState().locations).toHaveLength(1);
    expect(savedState().locations[0]!.monitors).toBeUndefined();
  });
});

describe("an annotation on a screenshot of one monitor", () => {
  const size = { width: 1920, height: 1080 };
  const connect = () =>
    Object.assign(runner, {
      monitors: [
        { index: 0, x: 0, y: 0, ...size },
        { index: 1, x: 1920, y: 100, ...size },
      ],
      isRunnerConnected: true,
    });
  const bounds = { x: 10, y: 20, width: 30, height: 40 };
  const searchRegion = (over: Partial<ScreenshotRegion> = {}) =>
    annotatedRegion({
      type: "SearchRegion",
      saveToStateImageId: "image-1",
      saveToStateImageStateId: STATE,
      ...over,
    });
  const stateOn = (monitors: number[] | undefined, searchRegions: object[]) =>
    stateWith({
      stateImages: [
        {
          id: "image-1",
          name: "Image",
          shared: false,
          monitors,
          patterns: [{ id: "p", fixed: true, searchRegions }],
        },
      ] as unknown as State["stateImages"],
    });
  const saved = () => savedState().stateImages[0]!.patterns[0]!.searchRegions;

  async function save(
    state: State,
    before: ScreenshotRegion,
    now: ScreenshotRegion,
    monitors: number[] | undefined = [1]
  ) {
    const operations = render(state, { regions: [before], monitors });
    await act(() => operations.handleRegionUpdate(now));
  }

  it.each([
    ["on the same monitor", [1], { x: 10, y: 20 }],
    ["on another monitor first", [0, 1], { x: 1930, y: 120 }],
    ["on all monitors", [-1], { x: 1930, y: 120 }],
    ["without monitors", undefined, { x: 1930, y: 120 }],
  ])(
    "gives a search region the coordinates of a StateImage %s",
    async (_, monitors, place) => {
      connect();
      await save(
        stateOn(monitors, []),
        searchRegion(),
        searchRegion({ bounds })
      );
      expect(saved()).toEqual([
        expect.objectContaining({ ...place, width: 30, height: 40 }),
      ]);
      expect(toast.warning).not.toHaveBeenCalled();
    }
  );

  it("keeps the pixels of a search region that it cannot convert, and says so", async () => {
    const old = { id: "region-1", name: "Old", ...bounds, x: 7 };
    await save(stateOn([0], [old]), searchRegion(), searchRegion({ bounds }));
    expect(saved()).toEqual([expect.objectContaining(bounds)]);
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      'Search region not converted: "Region" on "Image"',
      expect.anything()
    );
  });

  it("says that a search region is on a monitor that its StateImage is not on", async () => {
    connect();
    await save(stateOn([0], []), searchRegion(), searchRegion({ bounds }));
    expect(saved()).toEqual([expect.objectContaining({ x: 1930, y: 120 })]);
    expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
      'Search region on another display: "Region" on "Image"',
      expect.anything()
    );
  });

  it("leaves the monitors of a linked region as they are", async () => {
    const linked = {
      ...stateRegion,
      monitors: [0],
      referenceImageId: "image-2",
    };
    const annotation = { linkedStateObjectId: "image-2" };
    await save(
      stateWith({ regions: [linked] }),
      annotatedRegion(annotation),
      annotatedRegion({ ...annotation, name: "Renamed" })
    );
    expect(savedState().regions[0]).toMatchObject({
      name: "Renamed",
      monitors: [0],
    });
  });

  it("stores the pixels of an uploaded file as they are", async () => {
    connect();
    await save(
      stateOn([1], []),
      searchRegion(),
      searchRegion({ bounds }),
      undefined
    );
    expect(saved()).toEqual([expect.objectContaining({ x: 10, y: 20 })]);
  });

  it("keeps the place of a search region that was not moved", async () => {
    connect();
    const converted = { id: "region-1", name: "Region", ...bounds, x: -5 };
    for (const monitors of [[1], undefined]) {
      updateState.mockClear();
      await save(
        stateOn([0], [converted]),
        searchRegion({ bounds }),
        searchRegion({ bounds, name: "Renamed" }),
        monitors
      );
      expect(saved()).toEqual([
        expect.objectContaining({ name: "Renamed", x: -5, y: 20 }),
      ]);
    }
  });

  it("puts a new region on the monitor", async () => {
    await save(stateWith({}), annotatedRegion(), annotatedRegion({ bounds }));
    expect(savedState().regions[0]).toMatchObject({
      x: 10,
      y: 20,
      monitors: [1],
    });
  });

  it("puts a region that was drawn again on the monitor", async () => {
    const existing = { ...stateRegion, monitors: [0] };
    await save(
      stateWith({ regions: [existing] }),
      annotatedRegion(),
      annotatedRegion({ bounds })
    );
    expect(savedState().regions[0]).toMatchObject({
      x: 10,
      y: 20,
      monitors: [1],
    });
  });

  it("puts a new location on the monitor", async () => {
    const operations = render(stateWith({}), {
      locations: [annotatedLocation()],
      monitors: [1],
    });
    await act(() =>
      operations.handleLocationUpdate(annotatedLocation({ x: 10 }))
    );
    expect(savedState().locations[0]).toMatchObject({ x: 10, monitors: [1] });
  });
});

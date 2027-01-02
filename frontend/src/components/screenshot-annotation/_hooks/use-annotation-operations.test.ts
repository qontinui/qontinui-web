/**
 * useAnnotationOperations — editing an annotation keeps the rest of the
 * state's item (plan
 * `2026-12-27-web-state-import-export-and-annotation-keep-every-field`
 * Phase 1).
 */

import { useState } from "react";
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

import {
  assignMonitors,
  noRegionChanges,
} from "../../../lib/state-image-monitors";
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
  state: State | State[],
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
      [state].flat(),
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

/** Edits one after another, each on what the edit before it left. */
function live(
  initial: State[],
  annotations: Partial<Pick<Screenshot, "regions" | "locations" | "monitors">>
) {
  const { result } = renderHook(() => {
    const [states, setStates] = useState(initial);
    const [selectedScreenshot, setSelectedScreenshot] =
      useState<Screenshot | null>({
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
      });
    updateState.mockImplementation(async (state) => {
      setStates((all) => all.map((s) => (s.id === state.id ? state : s)));
    });
    const operations = useAnnotationOperations(
      states,
      {
        selectedScreenshot,
        openRegions: [],
        openLocations: [],
        activeRegionTab: null,
        activeLocationTab: null,
      },
      {
        setScreenshots: vi.fn(),
        setSelectedScreenshot,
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
    );
    return { states, operations };
  });
  return {
    state: (id: string) => result.current.states.find((s) => s.id === id)!,
    region: (r: ScreenshotRegion) =>
      act(() => result.current.operations.handleRegionUpdate(r)),
    location: (l: ScreenshotLocation) =>
      act(() => result.current.operations.handleLocationUpdate(l)),
    remove: (id: string) =>
      act(() => result.current.operations.handleRegionDelete(id)),
  };
}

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
    // An explicit undefined is an uploaded file, whose monitor is not known
    ...screenshot: [(number[] | undefined)?]
  ) {
    const monitors = screenshot.length > 0 ? screenshot[0] : [1];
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
  describe("of a screenshot whose display is not known", () => {
    const pixels = { x: 100, y: 20, width: 30, height: 40 };
    const drawn = () => searchRegion({ bounds: pixels });
    const upload = async (
      monitors: number[] | undefined,
      before: ScreenshotRegion = searchRegion(),
      now: ScreenshotRegion = drawn()
    ) => {
      connect();
      await save(stateOn(monitors, []), before, now, undefined);
      return saved()[0]!;
    };

    it("keeps its numbers when the StateImage gets its first display", async () => {
      await upload(undefined);
      const assigned = assignMonitors(
        savedState().stateImages[0]!,
        [1],
        runner.monitors as never,
        noRegionChanges()
      );
      expect(assigned.patterns[0]!.searchRegions[0]).toMatchObject(pixels);
    });

    it("is marked on a StateImage without monitors", async () => {
      expect(await upload(undefined)).toMatchObject({
        ...pixels,
        frameUnknown: true,
      });
    });

    it.each([[[1]], [[]], [[-1]]])(
      "is not marked on a StateImage with the list %j",
      async (monitors) => {
        const region = await upload(monitors);
        expect(region).toMatchObject(pixels);
        expect(region.frameUnknown).toBeUndefined();
      }
    );

    const flagged = {
      id: "region-1",
      name: "Region",
      ...pixels,
      frameUnknown: true,
    };

    it.each([
      ["a screenshot of a known monitor", {}, [1]],
      ["a link", { linkedStateObjectId: "image-2" }, undefined],
    ])("is unmarked by %s", async (_, over, monitors) => {
      connect();
      await save(
        stateOn(undefined, [flagged]),
        searchRegion({ bounds: pixels }),
        searchRegion({ bounds: { ...pixels, x: 200 }, ...over }),
        monitors
      );
      expect(saved()[0]!.frameUnknown).toBeUndefined();
    });

    it.each([[undefined], [[1]]])(
      "keeps its mark when it is not moved, screenshot monitors %j",
      async (monitors) => {
        connect();
        await save(
          stateOn(undefined, [flagged]),
          searchRegion({ bounds: pixels }),
          searchRegion({ bounds: pixels, name: "Renamed" }),
          monitors
        );
        expect(saved()[0]).toMatchObject({ x: 100, frameUnknown: true });
      }
    );

    const imageOf = (
      id: string,
      monitors: number[] | undefined,
      searchRegions: object[] = []
    ) =>
      ({
        id,
        name: id,
        shared: false,
        monitors,
        patterns: [{ id: `${id}-p`, fixed: true, searchRegions }],
      }) as unknown as State["stateImages"][number];

    it.each([
      [undefined, true],
      [[1], undefined],
      [[0], undefined],
      [[-1], undefined],
    ])(
      "takes its numbers as they are to a StateImage with the list %j",
      async (monitors, frameUnknown) => {
        connect();
        const app = live(
          [
            stateWith({
              stateImages: [
                imageOf("image-1", undefined, [flagged]),
                imageOf("image-2", monitors),
              ],
            }),
          ],
          { regions: [searchRegion({ bounds: pixels })] }
        );
        await app.region(
          searchRegion({ bounds: pixels, saveToStateImageId: "image-2" })
        );
        const moved =
          app.state(STATE).stateImages[1]!.patterns[0]!.searchRegions[0]!;
        expect(moved).toMatchObject(pixels);
        expect(moved.frameUnknown).toBe(frameUnknown);
      }
    );

    it("does not claim to know its display when it warns", async () => {
      connect();
      const far = { ...flagged, x: 5000 };
      const app = live(
        [
          stateWith({
            stateImages: [
              imageOf("image-1", undefined, [far]),
              imageOf("image-2", [0]),
            ],
          }),
        ],
        { regions: [searchRegion({ bounds: pixels })] }
      );
      await app.region(
        searchRegion({ bounds: pixels, saveToStateImageId: "image-2" })
      );
      expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
        'Search region outside the display: "Region" on "image-2"',
        expect.objectContaining({
          description: expect.stringContaining(
            "The display of its screenshot is not known"
          ),
        })
      );
      // Drawing it again on the same screenshot gives the same numbers
      expect(toast.warning.mock.calls[0]![1].description).toContain(
        "Draw it on a screenshot captured from a known display."
      );
    });

    it("is still marked after it was a region in between", async () => {
      const app = live(
        [
          stateWith({
            stateImages: [imageOf("image-1", undefined, [flagged])],
          }),
        ],
        { regions: [searchRegion({ bounds: pixels })] }
      );
      await app.region(searchRegion({ bounds: pixels, type: "StateRegion" }));
      expect(app.state(STATE).regions[0]).not.toHaveProperty("frameUnknown");
      await app.region(searchRegion({ bounds: pixels }));
      expect(
        app.state(STATE).stateImages[0]!.patterns[0]!.searchRegions[0]
      ).toMatchObject({ ...pixels, frameUnknown: true });
    });
  });
});

/** The state with this id as the last save left it. */
function lastSaved(id: string): State {
  const saves = updateState.mock.calls.map(([state]) => state);
  const saved = saves.filter((state) => state.id === id).at(-1);
  expect(saved, `state ${id} was not saved`).toBeDefined();
  return saved!;
}

describe("deleting an annotation", () => {
  it("removes the location from its state", async () => {
    const other = { ...stateLocation, id: "location-2" };
    const operations = render(
      stateWith({ locations: [stateLocation, other] }),
      { locations: [annotatedLocation()] }
    );
    await act(() => operations.handleLocationDelete("location-1"));
    expect(savedState().locations).toEqual([other]);
  });

  it("removes the region from its state", async () => {
    const other = { ...stateRegion, id: "region-2" };
    const operations = render(stateWith({ regions: [stateRegion, other] }), {
      regions: [annotatedRegion()],
    });
    await act(() => operations.handleRegionDelete("region-1"));
    expect(savedState().regions).toEqual([other]);
  });
});

describe("moving an annotation", () => {
  const OTHER = "state-2";
  const image = (id: string, searchRegionIds: string[] = []) => ({
    id,
    name: id,
    shared: false,
    patterns: [
      {
        id: `${id}-pattern`,
        fixed: false,
        searchRegions: searchRegionIds.map((regionId) => ({
          id: regionId,
          name: "Search",
          x: 1,
          y: 2,
          width: 3,
          height: 4,
          offsetX: 5,
        })),
      },
    ],
  });
  const searchRegion = (over: Partial<ScreenshotRegion> = {}) =>
    annotatedRegion({
      type: "SearchRegion",
      saveToStateImageStateId: STATE,
      saveToStateImageId: "image-1",
      ...over,
    });
  const searchRegions = (state: State, imageId: string) =>
    state.stateImages.find((i) => i.id === imageId)!.patterns[0]!.searchRegions;

  it("moves a location to the other state, with what only the state holds", async () => {
    const operations = render(
      [
        stateWith({ locations: [stateLocation] }),
        stateWith({ id: OTHER, locations: [] }),
      ],
      { locations: [annotatedLocation()] }
    );
    await act(() =>
      operations.handleLocationUpdate(annotatedLocation({ stateId: OTHER }))
    );
    expect(lastSaved(STATE).locations).toEqual([]);
    expect(lastSaved(OTHER).locations).toHaveLength(1);
    expect(lastSaved(OTHER).locations[0]).toMatchObject({
      id: "location-1",
      monitors: [1],
      metadata: { note: "kept" },
    });
  });

  it("takes a location out of its state when no state is chosen", async () => {
    const operations = render(stateWith({ locations: [stateLocation] }), {
      locations: [annotatedLocation()],
    });
    await act(() =>
      operations.handleLocationUpdate(annotatedLocation({ stateId: "" }))
    );
    expect(savedState().locations).toEqual([]);
  });

  it("moves a region to the other state, with its monitors", async () => {
    const operations = render(
      [stateWith({ regions: [stateRegion] }), stateWith({ id: OTHER })],
      { regions: [annotatedRegion()] }
    );
    await act(() =>
      operations.handleRegionUpdate(annotatedRegion({ stateId: OTHER }))
    );
    expect(lastSaved(STATE).regions).toEqual([]);
    expect(lastSaved(OTHER).regions).toHaveLength(1);
    expect(lastSaved(OTHER).regions[0]!.monitors).toEqual([1, 2]);
  });

  it("takes a search region out of the image when another state is chosen", async () => {
    const operations = render(
      [
        stateWith({
          stateImages: [image("image-1", ["region-1", "region-2"])],
        }),
        stateWith({ id: OTHER, stateImages: [image("image-2")] }),
      ],
      { regions: [searchRegion()] }
    );
    // The panel clears the image when the state changes
    await act(() =>
      operations.handleRegionUpdate(
        searchRegion({
          saveToStateImageStateId: OTHER,
          saveToStateImageId: undefined,
        })
      )
    );
    expect(searchRegions(lastSaved(STATE), "image-1").map((r) => r.id)).toEqual(
      ["region-2"]
    );
  });

  it("moves a search region to another image of the state in one save", async () => {
    const operations = render(
      stateWith({
        stateImages: [image("image-1", ["region-1"]), image("image-2")],
      }),
      { regions: [searchRegion()] }
    );
    await act(() =>
      operations.handleRegionUpdate(
        searchRegion({ saveToStateImageId: "image-2" })
      )
    );
    const saved = savedState();
    expect(searchRegions(saved, "image-1")).toEqual([]);
    expect(searchRegions(saved, "image-2")).toHaveLength(1);
    expect(searchRegions(saved, "image-2")[0]!.offsetX).toBe(5);
  });

  it("takes the region out of the state when it becomes a search region", async () => {
    const operations = render(stateWith({ regions: [stateRegion] }), {
      regions: [annotatedRegion()],
    });
    await act(() =>
      operations.handleRegionUpdate(annotatedRegion({ type: "SearchRegion" }))
    );
    expect(savedState().regions).toEqual([]);
  });

  describe("to a StateImage without patterns", () => {
    const bare = {
      id: "image-2",
      name: "image-2",
      shared: false,
      patterns: [],
    };
    const own = (id: string) =>
      app.state(STATE).stateImages.find((i) => i.id === id)!.searchRegions;
    let app: ReturnType<typeof live>;
    const start = (
      stateImages: State["stateImages"],
      regions = [searchRegion()]
    ) => {
      app = live([stateWith({ stateImages })], { regions });
    };
    const kept = expect.objectContaining({
      id: "region-1",
      x: 1,
      y: 2,
      offsetX: 5,
    });

    it("keeps a search region moved to a StateImage without patterns", async () => {
      start([image("image-1", ["region-1"]), bare]);
      await app.region(searchRegion({ saveToStateImageId: "image-2" }));
      expect(searchRegions(app.state(STATE), "image-1")).toEqual([]);
      expect(own("image-2")).toEqual([kept]);
    });

    it("keeps it when the panel moves it in two steps", async () => {
      app = live(
        [
          stateWith({ stateImages: [image("image-1", ["region-1"])] }),
          stateWith({ id: OTHER, stateImages: [bare] }),
        ],
        { regions: [searchRegion()] }
      );
      const chosen = searchRegion({
        saveToStateImageStateId: OTHER,
        saveToStateImageId: undefined,
      });
      await app.region(chosen);
      await app.region({ ...chosen, saveToStateImageId: "image-2" });
      expect(app.state(OTHER).stateImages[0]!.searchRegions).toEqual([kept]);
    });

    it("keeps a new drawn search region", async () => {
      const operations = render(stateWith({ stateImages: [bare] }), {});
      await act(() =>
        operations.handleRegionCreate(
          searchRegion({ saveToStateImageId: "image-2" })
        )
      );
      expect(savedState().stateImages[0]!.searchRegions).toEqual([
        expect.objectContaining({ id: "region-1", x: 1, y: 2, width: 3 }),
      ]);
    });

    it("leaves one copy when it moves on to an image with a pattern", async () => {
      start([image("image-1", ["region-1"]), bare, image("image-3")]);
      await app.region(searchRegion({ saveToStateImageId: "image-2" }));
      await app.region(searchRegion({ saveToStateImageId: "image-3" }));
      expect(own("image-2")).toEqual([]);
      expect(searchRegions(app.state(STATE), "image-3")).toEqual([kept]);
      expect(own("image-3")).toBeUndefined();
    });

    it("is removed when the annotation is deleted", async () => {
      start([image("image-1", ["region-1"]), bare]);
      await app.region(searchRegion({ saveToStateImageId: "image-2" }));
      await app.remove("region-1");
      expect(own("image-2")).toEqual([]);
    });

    it("does not hide the regions at StateImage level from the search", async () => {
      const other = {
        id: "region-2",
        name: "Other",
        x: 9,
        y: 9,
        width: 1,
        height: 1,
      };
      start([
        image("image-1", ["region-1"]),
        { ...image("image-2"), searchRegions: [other] },
      ]);
      await app.region(searchRegion({ saveToStateImageId: "image-2" }));
      expect(searchRegions(app.state(STATE), "image-2")).toEqual([]);
      expect(own("image-2")).toEqual([other, kept]);
    });

    it("writes an edit back to the StateImage's own list", async () => {
      start([image("image-1", ["region-1"]), bare]);
      await app.region(searchRegion({ saveToStateImageId: "image-2" }));
      await app.region(
        searchRegion({ saveToStateImageId: "image-2", name: "Renamed" })
      );
      expect(own("image-2")).toEqual([
        expect.objectContaining({ name: "Renamed", offsetX: 5 }),
      ]);
    });

    it("writes a copy on a later pattern back where it is", async () => {
      const later = image("image-1", ["region-1"]).patterns[0]!;
      const first = { id: "first", fixed: false, searchRegions: [] };
      start([{ ...image("image-1"), patterns: [first, later] }]);
      await app.region(searchRegion({ name: "Renamed" }));
      const saved = app.state(STATE).stateImages[0]!;
      expect(saved.patterns[0]!.searchRegions).toEqual([]);
      expect(saved.patterns[1]!.searchRegions).toEqual([
        expect.objectContaining({ name: "Renamed", offsetX: 5 }),
      ]);
      expect(saved.searchRegions).toBeUndefined();
    });

    it("is converted with the displays of the StateImage", async () => {
      start([image("image-1", ["region-1"]), bare]);
      await app.region(searchRegion({ saveToStateImageId: "image-2" }));
      const changes = noRegionChanges();
      const assigned = assignMonitors(
        { ...app.state(STATE).stateImages[1]!, monitors: [0] },
        [1],
        [
          { index: 0, x: 0, y: 0, width: 1920, height: 1080 },
          { index: 1, x: 1920, y: 100, width: 1920, height: 1080 },
        ],
        changes
      );
      expect(assigned.searchRegions).toEqual([
        expect.objectContaining({ x: -1919, y: -98 }),
      ]);
    });
  });

  it("gives a region its monitors back when the type is changed and changed back", async () => {
    const app = live([stateWith({ regions: [stateRegion] })], {
      regions: [annotatedRegion()],
    });
    await app.region(annotatedRegion({ type: "SearchRegion" }));
    expect(app.state(STATE).regions).toEqual([]);
    await app.region(annotatedRegion());
    expect(app.state(STATE).regions).toHaveLength(1);
    expect(app.state(STATE).regions[0]!.monitors).toEqual([1, 2]);
  });

  it("gives a search region its offset back when the type is changed and changed back", async () => {
    const app = live(
      [stateWith({ stateImages: [image("image-1", ["region-1"])] })],
      { regions: [searchRegion()] }
    );
    await app.region(searchRegion({ type: "StateRegion" }));
    expect(searchRegions(app.state(STATE), "image-1")).toEqual([]);
    expect(app.state(STATE).regions[0]!.offsetX).toBe(5);
    await app.region(searchRegion());
    expect(app.state(STATE).regions).toEqual([]);
    expect(searchRegions(app.state(STATE), "image-1")[0]!.offsetX).toBe(5);
  });

  it("keeps the monitors of a region that was a search region in between", async () => {
    const app = live(
      [stateWith({ regions: [stateRegion], stateImages: [image("image-1")] })],
      { regions: [annotatedRegion()] }
    );
    await app.region(searchRegion());
    const between = searchRegions(app.state(STATE), "image-1");
    expect(between).toHaveLength(1);
    expect(between[0]).not.toHaveProperty("monitors");
    await app.region(annotatedRegion());
    expect(app.state(STATE).regions[0]!.monitors).toEqual([1, 2]);
  });

  it("brings a location's monitors along when no state is chosen in between", async () => {
    const app = live([stateWith({ locations: [stateLocation] })], {
      locations: [annotatedLocation()],
    });
    await app.location(annotatedLocation({ stateId: "" }));
    expect(app.state(STATE).locations).toEqual([]);
    await app.location(annotatedLocation());
    expect(app.state(STATE).locations[0]!.monitors).toEqual([1]);
  });

  it("brings a search region's offset along to an image of another state", async () => {
    const app = live(
      [
        stateWith({ stateImages: [image("image-1", ["region-1"])] }),
        stateWith({ id: OTHER, stateImages: [image("image-2")] }),
      ],
      { regions: [searchRegion()] }
    );
    const chosen = searchRegion({
      saveToStateImageStateId: OTHER,
      saveToStateImageId: undefined,
    });
    await app.region(chosen);
    await app.region({ ...chosen, saveToStateImageId: "image-2" });
    expect(searchRegions(app.state(STATE), "image-1")).toEqual([]);
    expect(searchRegions(app.state(OTHER), "image-2")).toHaveLength(1);
    expect(searchRegions(app.state(OTHER), "image-2")[0]!.offsetX).toBe(5);
  });

  describe("on a screenshot of the second monitor", () => {
    const size = { width: 1920, height: 1080 };
    const redrawn = { x: 10, y: 20, width: 30, height: 40 };
    beforeEach(() => {
      Object.assign(runner, {
        monitors: [
          { index: 0, x: 0, y: 0, ...size },
          { index: 1, x: 1920, y: 100, ...size },
        ],
        isRunnerConnected: true,
      });
    });
    // The editor gave it other numbers than the annotation has
    const edited: StateRegion = {
      id: "region-1",
      name: "Region",
      x: -5,
      y: 2,
      width: 3,
      height: 4,
      monitors: [0],
    };

    it("keeps the own place of a region that only changes its state", async () => {
      const app = live(
        [stateWith({ regions: [edited] }), stateWith({ id: OTHER })],
        { regions: [annotatedRegion()], monitors: [1] }
      );
      await app.region(annotatedRegion({ stateId: OTHER }));
      expect(app.state(OTHER).regions[0]).toMatchObject({
        x: -5,
        monitors: [0],
      });
    });

    it("takes the new place of a region that was drawn again in between", async () => {
      const app = live([stateWith({ regions: [edited] })], {
        regions: [annotatedRegion()],
        monitors: [1],
      });
      await app.region(annotatedRegion({ stateId: "" }));
      await app.region(annotatedRegion({ stateId: "", bounds: redrawn }));
      await app.region(annotatedRegion({ bounds: redrawn }));
      expect(app.state(STATE).regions[0]).toMatchObject({
        ...redrawn,
        monitors: [1],
      });
    });

    it("takes the new place of a location that was moved in between", async () => {
      const app = live([stateWith({ locations: [stateLocation] })], {
        locations: [annotatedLocation()],
      });
      await app.location(annotatedLocation({ stateId: "" }));
      await app.location(annotatedLocation({ stateId: "", x: 50 }));
      await app.location(annotatedLocation({ x: 50 }));
      expect(app.state(STATE).locations[0]!.x).toBe(50);
    });

    it("converts a search region for the monitor of its new image", async () => {
      const app = live(
        [
          stateWith({
            stateImages: [
              { ...image("image-1", ["region-1"]), monitors: [1] },
              { ...image("image-2"), monitors: [0, 1] },
            ],
          }),
        ],
        { regions: [searchRegion()], monitors: [1] }
      );
      await app.region(searchRegion({ saveToStateImageId: "image-2" }));
      expect(searchRegions(app.state(STATE), "image-2")).toEqual([
        expect.objectContaining({ x: 1921, y: 102, offsetX: 5 }),
      ]);
    });

    it("does not take a search region's numbers for a region of the state", async () => {
      const app = live(
        [
          stateWith({
            stateImages: [
              { ...image("image-1", ["region-1"]), monitors: [0, 1] },
            ],
          }),
        ],
        {
          regions: [searchRegion({ bounds: redrawn })],
          monitors: [1],
        }
      );
      await app.region(searchRegion({ bounds: redrawn, type: "StateRegion" }));
      expect(app.state(STATE).regions[0]).toMatchObject({
        ...redrawn,
        monitors: [1],
      });
    });

    const ownPlace = (monitors: number[]) => ({
      ...image("image-1", ["region-1"]),
      monitors,
      patterns: [
        {
          ...image("image-1").patterns[0]!,
          searchRegions: [
            { id: "region-1", name: "R", x: 500, y: 2, width: 3, height: 4 },
          ],
        },
      ],
    });

    it.each([[[1]], [undefined]])(
      "gives a search region its own place back after it was a region (screenshot on %s)",
      async (monitors) => {
        const app = live([stateWith({ stateImages: [ownPlace([0, 1])] })], {
          regions: [searchRegion()],
          monitors,
        });
        await app.region(searchRegion({ type: "StateRegion" }));
        expect(app.state(STATE).regions).toHaveLength(1);
        await app.region(searchRegion());
        expect(searchRegions(app.state(STATE), "image-1")[0]!.x).toBe(500);
      }
    );

    it("gives a region its own place back after it was a search region", async () => {
      const app = live(
        [
          stateWith({
            regions: [{ ...edited, x: 500 }],
            stateImages: [{ ...image("image-1"), monitors: [1] }],
          }),
        ],
        { regions: [annotatedRegion()], monitors: [1] }
      );
      await app.region(searchRegion());
      expect(searchRegions(app.state(STATE), "image-1")).toHaveLength(1);
      await app.region(annotatedRegion());
      expect(app.state(STATE).regions[0]).toMatchObject({
        x: 500,
        monitors: [0],
      });
    });

    it.each([
      ["the same monitor", [1], 500, 2, undefined],
      ["another monitor", [0], 2420, 102, "another display"],
    ])(
      "takes a search region's own place along to an image on %s",
      async (_, monitors, x, y, warning) => {
        const app = live(
          [
            stateWith({
              stateImages: [ownPlace([1]), { ...image("image-2"), monitors }],
            }),
          ],
          { regions: [searchRegion()], monitors: [1] }
        );
        await app.region(searchRegion({ saveToStateImageId: "image-2" }));
        expect(searchRegions(app.state(STATE), "image-1")).toEqual([]);
        expect(searchRegions(app.state(STATE), "image-2")[0]).toMatchObject({
          x,
          y,
        });
        expect(toast.warning.mock.calls.map(([title]) => title)).toEqual(
          warning ? [`Search region on ${warning}: "Region" on "image-2"`] : []
        );
      }
    );

    /** Moved to an image on monitor 0 while no runner says where that is. */
    async function movedWithoutRunner() {
      Object.assign(runner, { monitors: [], isRunnerConnected: false });
      const app = live(
        [
          stateWith({
            stateImages: [
              ownPlace([1]),
              { ...image("image-2"), monitors: [0] },
              { ...image("image-3"), monitors: [0] },
            ],
          }),
        ],
        { regions: [searchRegion()], monitors: [1] }
      );
      await app.region(searchRegion({ saveToStateImageId: "image-2" }));
      expect(toast.warning).toHaveBeenCalledExactlyOnceWith(
        'Search region not converted: "Region" on "image-2"',
        expect.anything()
      );
      return app;
    }

    it("goes back to its own place after images it could not be converted to", async () => {
      const app = await movedWithoutRunner();
      await app.region(searchRegion({ saveToStateImageId: "image-3" }));
      await app.region(searchRegion());
      expect(searchRegions(app.state(STATE), "image-1")[0]!.x).toBe(500);
    });

    it("keeps the place it was given on an image it could not be converted to", async () => {
      const app = await movedWithoutRunner();
      const state = app.state(STATE);
      const region = searchRegions(state, "image-2")[0]!;
      const placed = {
        ...image("image-2"),
        monitors: [0],
        patterns: [
          {
            ...image("image-2").patterns[0]!,
            searchRegions: [{ ...region, x: 7 }],
          },
        ],
      };
      await act(() =>
        updateState({
          ...state,
          stateImages: state.stateImages.map((i) =>
            i.id === "image-2" ? placed : i
          ),
        })
      );
      await app.region(searchRegion({ saveToStateImageId: "image-3" }));
      expect(searchRegions(app.state(STATE), "image-3")[0]!.x).toBe(7);
    });

    it("replaces copies that an earlier move left in the target state", async () => {
      const current = { ...edited, x: 10, monitors: [1] };
      // No place on an image, so its own numbers count
      const spot = {
        ...stateLocation,
        x: 10,
        referenceImageId: undefined,
        position: undefined,
        anchorType: undefined,
        percentW: undefined,
        percentH: undefined,
      };
      const app = live(
        [
          stateWith({ regions: [edited], locations: [stateLocation] }),
          stateWith({ id: OTHER, regions: [current], locations: [spot] }),
        ],
        {
          regions: [annotatedRegion({ stateId: OTHER })],
          locations: [annotatedLocation({ stateId: OTHER })],
          monitors: [1],
        }
      );
      await app.region(annotatedRegion());
      await app.location(annotatedLocation());
      expect(app.state(STATE).regions).toEqual([
        expect.objectContaining({ x: 10, monitors: [1] }),
      ]);
      expect(app.state(STATE).locations).toEqual([
        expect.objectContaining({ x: 10 }),
      ]);
      expect(app.state(OTHER).regions).toEqual([]);
      expect(app.state(OTHER).locations).toEqual([]);
    });
  });
});

/**
 * A monitor change in the state editor converts the search regions of the
 * StateImage, or the region or location itself, or says that it did not.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { State, StateImage } from "@/contexts/automation-context/types";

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

import { useStateElementCrud } from "./hooks/use-state-element-crud";
import { useStateMachineHandlers } from "./_hooks/useStateMachineHandlers";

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
const stateOf = (id: string, ...stateImages: StateImage[]) =>
  ({ id, name: id, stateImages, regions: [] }) as unknown as State;

beforeEach(() => {
  vi.clearAllMocks();
  runner.isRunnerConnected = true;
  runner.monitors = [
    { index: 0, x: 0, y: 0, ...size },
    { index: 1, x: 1920, y: 100, ...size },
  ];
});

function editMonitors(before: StateImage, updates: Partial<StateImage>) {
  const updateSelectedState = vi.fn();
  const { result } = renderHook(() =>
    useStateElementCrud({
      selectedNode: "s",
      states: [stateOf("s", before)],
      updateSelectedState,
      updateState: vi.fn(),
    })
  );
  act(() => result.current.updateStateImage(0, updates));
  return updateSelectedState.mock.calls[0]![0].stateImages[0] as StateImage;
}

it("updateStateImage converts the regions", () => {
  // No monitors is absolute, although the selector shows display 0 for it
  const after = editMonitors(image({}), { monitors: [1] });

  expect(after.monitors).toEqual([1]);
  expect(after.patterns[0]!.searchRegions).toEqual([region(10, 20)]);
  expect(after.searchRegions).toEqual([region(20, 30)]);
  expect(toast.success).toHaveBeenCalledTimes(1);
  expect(toast.warning).not.toHaveBeenCalled();
});

it("updateStateImage says so when it cannot convert, also between displays", () => {
  // What useRunnerMonitors gives without a runner is not a known monitor
  runner.isRunnerConnected = false;
  const after = editMonitors(image({ monitors: [0] }), { monitors: [1] });

  expect(after.searchRegions).toEqual([region(1940, 130)]);
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.warning).toHaveBeenCalledWith(
    "2 search regions were not converted",
    expect.anything()
  );
});

it("updateStateImage leaves other changes alone", () => {
  const after = editMonitors(image({ monitors: [0] }), { name: "New" });
  expect(after).toEqual(image({ monitors: [0], name: "New" }));
  expect(toast.success).not.toHaveBeenCalled();
});

function editPlace(
  kind: "regions" | "locations",
  before: object,
  field: string,
  value: unknown
) {
  const updateSelectedState = vi.fn();
  const { result } = renderHook(() =>
    useStateElementCrud({
      selectedNode: "s",
      states: [{ ...stateOf("s"), [kind]: [before] } as State],
      updateSelectedState,
      updateState: vi.fn(),
    })
  );
  act(() =>
    kind === "regions"
      ? result.current.updateRegion(0, field as "name", value)
      : result.current.updateLocation(0, field as "name", value)
  );
  return updateSelectedState.mock.calls[0]![0][kind][0];
}

it.each(["regions", "locations"] as const)(
  "a display change converts one of the %s, or says that it did not",
  (kind) => {
    const place = region(1930, 120, { monitors: [0] });
    expect(editPlace(kind, place, "monitors", [1])).toEqual(
      region(10, 20, { monitors: [1] })
    );
    expect(toast.success).toHaveBeenCalledTimes(1);

    runner.isRunnerConnected = false;
    expect(editPlace(kind, place, "monitors", [1])).toEqual(
      region(1930, 120, { monitors: [1] })
    );
    expect(toast.warning).toHaveBeenCalledWith(
      expect.stringContaining("was not converted"),
      expect.anything()
    );
  }
);

it.each(["regions", "locations"] as const)(
  "another field of one of the %s is set as it is",
  (kind) => {
    const place = region(1930, 120, { monitors: [0] });
    expect(editPlace(kind, place, "name", "New")).toEqual({
      ...place,
      name: "New",
    });
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.warning).not.toHaveBeenCalled();
  }
);

it("handleApplyMonitors converts all states and reports once", async () => {
  const updateState = vi.fn();
  const none = vi.fn();
  const states = [
    stateOf("a", image({ monitors: [-1] })),
    stateOf("b", image({ monitors: [-1] }), image({ monitors: [1] })),
  ];
  const { result } = renderHook(() =>
    useStateMachineHandlers({
      states,
      transitions: [],
      nodes: [],
      edges: [],
      selectedNode: null,
      isDraggingRef: { current: false },
      prevCountsRef: { current: { stateCount: 2, transitionCount: 0 } },
      onNodesChange: none,
      setSelectedNode: none,
      setPreselectedOriginState: none,
      setOutgoingTransitionDialogOpen: none,
      addState: none,
      updateState,
      deleteState: none,
      addTransition: none,
      updateTransition: none,
    })
  );
  await act(() => result.current.handleApplyMonitors(["a", "b"], [1]));

  const images = updateState.mock.calls.flatMap(
    ([state]) => (state as State).stateImages
  );
  expect(images.map((si) => si.searchRegions![0]!.x)).toEqual([20, 20, 1940]);
  expect(toast.success).toHaveBeenCalledTimes(1);
  expect(toast.success).toHaveBeenCalledWith(
    expect.stringContaining("4 search regions"),
    expect.anything()
  );
});

/**
 * Giving a StateImage, a region or a location a monitor before an export
 * converts its coordinates.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { State } from "@/contexts/automation-context/types";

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
  dismiss: vi.fn(),
  error: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));
const automation = vi.hoisted(() => ({
  updateState: vi.fn(),
  states: [] as unknown[],
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({
    projectName: "Project",
    images: [],
    workflows: [],
    transitions: [],
    categories: [],
    screenshots: [],
    settings: {},
    ...automation,
  }),
}));
vi.mock("@/services/rag-setup-service", () => ({
  useRAGSetupService: () => ({}),
}));
vi.mock("@/lib/runner-client", () => ({ useRunnerClient: () => ({}) }));
vi.mock("@/lib/runner", () => ({
  useRunnerPoll: vi.fn(),
  useRunnerTarget: () => null,
}));
vi.mock("@/contexts/active-runner-context", () => ({
  useNewWorkRefusal: () => null,
}));
vi.mock("@/lib/project-validator", () => ({
  validateProject: () => ({ monitorErrors: [{}] }),
}));

import { useProjectExport } from "./useProjectExport";

const region = (x: number, y: number) => ({
  id: "r",
  name: "Region",
  x,
  y,
  width: 40,
  height: 20,
});

beforeEach(() => {
  vi.clearAllMocks();
  runner.isRunnerConnected = true;
  runner.monitors = [
    { index: 0, x: 0, y: 0, ...size },
    { index: 1, x: 1920, y: 100, ...size },
  ];
  automation.states = [
    {
      id: "s",
      stateImages: [
        {
          id: "image",
          patterns: [{ id: "p", searchRegions: [region(1930, 120)] }],
        },
      ],
    },
  ];
});

function applyToImage(): State {
  const { result } = renderHook(() => useProjectExport(true));
  act(() =>
    result.current.handleApplyMonitorUpdates([
      {
        stateId: "s",
        elementType: "image",
        elementId: "image",
        monitors: [1],
      },
    ])
  );
  return automation.updateState.mock.calls[0]![0] as State;
}

it("converts the regions of a StateImage that gets a monitor", () => {
  const [image] = applyToImage().stateImages;
  expect(image!.monitors).toEqual([1]);
  expect(image!.patterns[0]!.searchRegions).toEqual([region(10, 20)]);
  expect(toast.success).toHaveBeenCalledWith(
    expect.stringContaining("1 search region was converted"),
    expect.anything()
  );
});

it("says so when it cannot convert them", () => {
  runner.isRunnerConnected = false;
  const [image] = applyToImage().stateImages;
  expect(image!.patterns[0]!.searchRegions).toEqual([region(1930, 120)]);
  expect(toast.warning).toHaveBeenCalledWith(
    "1 search region was not converted",
    expect.anything()
  );
});

it("converts regions and locations, and makes one report for all", () => {
  automation.states = ["a", "b"].map((id) => ({
    id,
    regions: [{ ...region(1930, 120), monitors: [] }],
    locations: [{ ...region(1940, 130), monitors: [-1] }],
  }));
  const { result } = renderHook(() => useProjectExport(true));
  act(() =>
    result.current.handleApplyMonitorUpdates(
      ["a", "b"].flatMap((stateId) =>
        (["region", "location"] as const).map((elementType) => ({
          stateId,
          elementType,
          elementId: "r",
          monitors: [1],
        }))
      )
    )
  );
  const written = automation.updateState.mock.calls.map(([s]) => s as State);
  expect(written.map((s) => s.regions[0])).toEqual([
    { ...region(10, 20), monitors: [1] },
    { ...region(10, 20), monitors: [1] },
  ]);
  expect(written.map((s) => s.locations[0])).toEqual([
    { ...region(20, 30), monitors: [1] },
    { ...region(20, 30), monitors: [1] },
  ]);
  expect(toast.success).toHaveBeenCalledTimes(1);
});

it("keeps the numbers of a region that never had a display", () => {
  automation.states = [{ id: "s", regions: [region(100, 100)] }];
  const { result } = renderHook(() => useProjectExport(true));
  act(() =>
    result.current.handleApplyMonitorUpdates([
      { stateId: "s", elementType: "region", elementId: "r", monitors: [1] },
    ])
  );
  expect(automation.updateState.mock.calls[0]![0].regions).toEqual([
    { ...region(100, 100), monitors: [1] },
  ]);
  expect(toast.warning).toHaveBeenCalledWith(
    "1 region was given a display for the first time",
    expect.anything()
  );
});

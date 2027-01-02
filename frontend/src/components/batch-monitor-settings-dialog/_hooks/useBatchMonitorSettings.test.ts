import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { State } from "@/contexts/automation-context/types";
import { useBatchMonitorSettings } from "./useBatchMonitorSettings";

const toast = vi.hoisted(() => ({
  success: vi.fn(),
  warning: vi.fn(),
  error: vi.fn(),
  info: vi.fn(),
}));
vi.mock("sonner", () => ({ toast }));
beforeEach(() => vi.clearAllMocks());

vi.mock("@/hooks/useRunnerMonitors", () => ({
  useRunnerMonitors: () => ({ monitors: [], isRunnerConnected: false }),
}));

it("does not add a monitor to a state on all monitors", () => {
  const states = [{ id: "s", stateImages: [{ monitors: [-1] }] }] as State[];
  const { result } = renderHook(() =>
    useBatchMonitorSettings(true, states, vi.fn(), vi.fn())
  );
  act(() => result.current.handleToggleState("s"));
  act(() => result.current.handleAddMonitorToSelected(0));

  expect(result.current.stateMonitors.s).toEqual([-1]);
});

it("applies the same monitors to all their states in one call", async () => {
  const states = ["a", "b", "c"].map((id) => ({
    id,
    stateImages: [{ monitors: [0] }],
  })) as State[];
  const onApply = vi.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() =>
    useBatchMonitorSettings(true, states, onApply, vi.fn())
  );
  act(() => {
    result.current.handleStateMonitorsChange("a", [1]);
    result.current.handleStateMonitorsChange("b", [0, 1]);
    result.current.handleStateMonitorsChange("c", [1]);
  });
  await act(() => result.current.handleApply());

  expect(onApply.mock.calls).toEqual([
    [["a", "c"], [1]],
    [["b"], [0, 1]],
  ]);
});

const unchosen = ["a", "b"].map((id) => ({
  id,
  stateImages: [{}],
})) as unknown as State[];

it("selects no display where none was chosen", () => {
  const { result } = renderHook(() =>
    useBatchMonitorSettings(true, unchosen, vi.fn(), vi.fn())
  );
  expect(result.current.stateMonitors).toEqual({ a: [], b: [] });
  expect(result.current.bulkMonitors).toEqual([]);
  expect(result.current.monitorDistribution).toEqual({});

  act(() => result.current.handleToggleState("a"));
  act(() => result.current.handleAddMonitorToSelected(1));
  expect(result.current.stateMonitors.a).toEqual([1]);
});

it("does not set all states to no display", () => {
  const { result } = renderHook(() =>
    useBatchMonitorSettings(true, unchosen, vi.fn(), vi.fn())
  );
  act(() => result.current.handleApplyToAll());
  expect(result.current.modifiedStates.size).toBe(0);
  expect(toast.error).toHaveBeenCalledWith(
    "Please select at least one monitor"
  );
  expect(toast.success).not.toHaveBeenCalled();
});

it("stays open and says so when no change names a display", async () => {
  const onApply = vi.fn().mockResolvedValue(undefined);
  const onOpenChange = vi.fn();
  const { result } = renderHook(() =>
    useBatchMonitorSettings(true, unchosen, onApply, onOpenChange)
  );
  act(() => result.current.handleStateMonitorsChange("a", []));
  await act(() => result.current.handleApply());

  expect(onApply).not.toHaveBeenCalled();
  expect(onOpenChange).not.toHaveBeenCalled();
  expect(toast.success).not.toHaveBeenCalled();
  expect(toast.error).toHaveBeenCalledWith(
    "Please select at least one monitor"
  );
});

it("counts only the states that it changed, and names the others", async () => {
  const onApply = vi.fn().mockResolvedValue(undefined);
  const { result } = renderHook(() =>
    useBatchMonitorSettings(true, unchosen, onApply, vi.fn())
  );
  act(() => {
    result.current.handleStateMonitorsChange("a", [1]);
    result.current.handleStateMonitorsChange("b", []);
  });
  await act(() => result.current.handleApply());

  expect(onApply.mock.calls).toEqual([[["a"], [1]]]);
  expect(toast.success).toHaveBeenCalledWith(
    "Updated monitor settings for 1 state(s)"
  );
  expect(toast.warning).toHaveBeenCalledWith(
    "1 state(s) not changed, because no display is selected"
  );
});

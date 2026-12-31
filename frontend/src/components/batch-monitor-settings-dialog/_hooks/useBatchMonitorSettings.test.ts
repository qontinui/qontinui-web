import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { State } from "@/contexts/automation-context/types";
import { useBatchMonitorSettings } from "./useBatchMonitorSettings";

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

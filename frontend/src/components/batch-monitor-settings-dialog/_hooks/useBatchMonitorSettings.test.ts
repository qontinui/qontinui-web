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

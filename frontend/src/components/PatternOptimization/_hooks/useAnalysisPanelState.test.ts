import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import type { State } from "@/contexts/automation-context/types";
import type { StateImageConfig } from "../StateImageCreationDialog";

const region = { x: 10, y: 20, width: 40, height: 20 };
const optimization = vi.hoisted(() => ({
  analysis: { extractedPatterns: [] as object[] },
  evaluations: [],
  selectedStrategy: { type: "consensus", parameters: {} },
}));
vi.mock("@/contexts/pattern-optimization-context", () => ({
  usePatternOptimization: () => optimization,
}));
const updateState = vi.hoisted(() => vi.fn());
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ states: [{ id: "s" }], updateState }),
}));

import { useAnalysisPanelState } from "./useAnalysisPanelState";

it("puts a StateImage with a region of a screenshot on a monitor", async () => {
  optimization.analysis.extractedPatterns = [{ id: "p", region }];
  const { result } = renderHook(() => useAnalysisPanelState());
  await act(() =>
    result.current.handleStateImageCreation({
      stateId: "s",
      imageNames: ["Image"],
      includeSearchRegions: true,
    } as unknown as StateImageConfig)
  );

  const [image] = (updateState.mock.calls[0]![0] as State).stateImages;
  expect(image!.searchRegions).toEqual([expect.objectContaining(region)]);
  expect(image!.monitors).toEqual([0]);
});

/**
 * The monitor of a project screenshot reaches the StateImage that is made from
 * it, because the search region is in the pixels of that screenshot.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";
import type { State } from "@/contexts/automation-context/types";
import type {
  ExtractedPattern,
  PatternSession,
} from "@/types/pattern-optimization";

vi.mock("@/lib/pattern-optimization-storage", () => ({
  patternOptimizationStorage: { storeImage: vi.fn(), deleteImage: vi.fn() },
}));
vi.mock("../pattern-optimization-utils", () => ({
  urlToFile: async (_: string, name: string) => new File(["x"], name),
}));

import { usePatternSession } from "@/contexts/pattern-optimization/use-pattern-session";
import { useScreenshotManagement } from "./useScreenshotManagement";
import { useStateImageCreation } from "./useStateImageCreation";

beforeEach(() => localStorage.clear());

it("keeps the monitor of a project screenshot in the session", async () => {
  const { result } = renderHook(() => {
    const session = usePatternSession();
    const management = useScreenshotManagement({
      ...session,
      selectedScreenshotId: "none",
      projectScreenshots: [
        { id: "a", url: "", name: "a.png" },
        { id: "b", url: "", name: "b.png", monitors: [1] },
      ],
      setSelectedScreenshotId: vi.fn(),
    });
    return { session, management };
  });
  await act(() =>
    result.current.management.handleProjectScreenshotSelect(["a", "b"])
  );

  expect(
    result.current.session.session!.screenshots.map((s) => s.monitors)
  ).toEqual([undefined, [1]]);
});

it.each([
  ["its monitor", [1], [1]],
  ["the primary one when it is not known", undefined, [0]],
])("puts the StateImage on %s", async (_, monitors, expected) => {
  const region = { x: 10, y: 20, width: 40, height: 20 };
  const updateState = vi.fn();
  const none = vi.fn();
  const { result } = renderHook(() =>
    useStateImageCreation({
      extractedPattern: { patternImage: "data:," } as ExtractedPattern,
      editedPattern: null,
      stateImageName: "Image",
      selectedStateId: "s",
      newStateName: "",
      fixedLocation: true,
      session: {
        screenshots: [{ id: "a", region, monitors }],
      } as unknown as PatternSession,
      states: [{ id: "s", stateImages: [] } as unknown as State],
      images: [],
      addImage: none,
      addState: none,
      updateState,
      setShowStateImageDialog: none,
      setStateImageName: none,
      setSelectedStateId: none,
      setNewStateName: none,
    })
  );
  await act(() => result.current.handleCreateStateImage());

  const [image] = (updateState.mock.calls[0]![0] as State).stateImages;
  expect(image!.monitors).toEqual(expected);
  expect(image!.patterns[0]!.searchRegions).toEqual([
    expect.objectContaining(region),
  ]);
});

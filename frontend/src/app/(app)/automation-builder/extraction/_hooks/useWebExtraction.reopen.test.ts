/**
 * Opening the annotations tab again keeps the edits made there: the page's own
 * copy of the annotations is older than the editor's.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, expect, it, vi } from "vitest";

vi.mock("@/services/service-factory", () => ({
  authService: {},
  extractionService: {},
}));
vi.mock("@/hooks/use-extractions", () => ({
  useExtractions: () => ({ data: undefined, isLoading: false, error: null }),
  useCreateExtraction: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/runner-client", () => ({ useRunnerClient: () => ({}) }));
vi.mock("@/contexts/active-runner-context", () => ({
  useNewWorkRefusal: () => null,
}));

import { useExtractionAnnotationStore } from "@/stores/extraction-annotation-store";
import type { ExtractionState } from "./useExtractionState";
import { useWebExtraction } from "./useWebExtraction";

const fetched = (label: string) => [
  {
    screenshot_id: "s-1",
    source_url: "https://example.com",
    elements: [
      { id: "el-1", name: label, bbox: { x: 0, y: 0, width: 1, height: 1 } },
    ],
  },
];

const labels = () =>
  useExtractionAnnotationStore.getState().elements.map((e) => e.label);

beforeEach(() => useExtractionAnnotationStore.getState().reset());

it("keeps edits when the tab is reopened, and loads a new result", () => {
  const state = {
    autoLoadedRef: { current: true },
    pollingRef: { current: null },
    webExtractionProgress: { status: "idle", extractionId: "e-1" },
    selectedHistoryExtractionId: null,
    extractionDetail: null,
    annotations: fetched("fetched"),
  };
  const { result, rerender } = renderHook(() =>
    useWebExtraction({
      projectId: "p-1",
      state: state as unknown as ExtractionState,
      configMethod: "web",
      webConfig: {
        urls: [],
        captureHover: false,
        captureFocus: false,
        maxDepth: 1,
        maxPages: 1,
      },
      isLoaded: true,
    })
  );
  const open = () =>
    act(() => result.current.loadWebElementsToAnnotationStore());

  open();
  expect(labels()).toEqual(["fetched"]);
  act(() =>
    useExtractionAnnotationStore
      .getState()
      .updateElement("el-1", { label: "edited" })
  );
  open();
  expect(labels()).toEqual(["edited"]);

  state.annotations = fetched("fetched again");
  rerender();
  open();
  expect(labels()).toEqual(["fetched again"]);
});

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";
import { toast } from "sonner";
import type { State, StateImage } from "@/contexts/automation-context/types";
import { useImageExtractionStoreV2 } from "@/stores/page-state/image-extraction-store-v2";
import { ImageExtractionPage } from "./ImageExtractionPage";

const automation = vi.hoisted(() => ({
  states: [] as unknown[],
  images: [],
  projectId: null,
  addState: vi.fn(),
  updateState: vi.fn(),
  addImage: vi.fn(),
}));

vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => automation,
}));
vi.mock("@/stores/automation", () => ({ useAutomationStore: vi.fn() }));
vi.mock("@/services/service-factory", () => ({ projectService: {} }));
vi.mock("sonner", () => ({ toast: { success: vi.fn(), error: vi.fn() } }));
vi.mock("@/components/mask-editor", () => ({ MaskEditor: () => null }));
vi.mock("./ScreenshotPanel", () => ({ ScreenshotPanel: () => null }));
vi.mock("./EditorPanel", () => ({ EditorPanel: () => null }));
vi.mock("./ResultsPanel", () => ({ ResultsPanel: () => null }));
vi.mock("./ExtractionSettingsPanel", () => ({
  ExtractionSettingsPanel: (props: { onExtract: () => void }) => (
    <button onClick={props.onExtract}>Extract</button>
  ),
}));
vi.mock("./SaveImageDialog", () => ({
  SaveImageDialog: (props: { onSave: () => void }) => (
    <button onClick={props.onSave}>Save</button>
  ),
}));
vi.mock("@/services/image-extraction", async (original) => {
  const actual = await original<typeof import("@/services/image-extraction")>();
  return {
    ...actual,
    createCompositeImage: async (
      input: Parameters<typeof actual.createCompositeImage>[0]
    ) => ({ dataUrl: "", bounds: actual.calculateCompositeBounds(input) }),
    extractFromScreenshot: async (_url: string, bounds: unknown) => ({
      croppedImage: "data:image/png;base64,AAAA",
      bounds,
    }),
  };
});

const size = { width: 1920, height: 1080 };
const PRIMARY = { index: 0, x: 0, y: 0, ...size, is_primary: true };
const LEFT = { index: 1, x: -1920, y: -200, ...size, is_primary: false };

/** Extract at a place in the composite of both monitors, and save it. */
async function extractAndSave(
  at: { x: number; y: number },
  saveDialog: Record<string, unknown>,
  composite = true
) {
  const store = useImageExtractionStoreV2;
  store.setState({
    _isHydrated: true,
    isCompositeMode: composite,
    currentScreenshot: composite
      ? null
      : ({ id: "s", name: "s", dataUrl: "" } as never),
    compositeScreenshots: composite
      ? ([PRIMARY, LEFT].map((monitor) => ({
          id: String(monitor.index),
          name: "",
          dataUrl: "",
          monitor,
        })) as never)
      : [],
    selectedRegion: { ...at, width: 40, height: 20 },
  });
  render(<ImageExtractionPage />);
  fireEvent.click(screen.getByText("Extract"));
  await waitFor(() => expect(store.getState().extractedResult).not.toBeNull());
  act(() =>
    store.getState().updateSaveDialog({
      imageName: "ok",
      fixedLocation: true,
      ...saveDialog,
    })
  );
  fireEvent.click(await screen.findByText("Save"));
  await waitFor(() => expect(store.getState().extractedResult).toBeNull());
}

const ON_LEFT = { x: 10, y: 20 };
const ON_PRIMARY = { x: 1925, y: 206 };
const ACROSS = { x: 1900, y: 206 };

beforeEach(() => {
  vi.clearAllMocks();
  automation.states = [];
  useImageExtractionStoreV2.getState().reset();
});

describe("saving as a new StateImage", () => {
  it.each([
    ["the left monitor", ON_LEFT, true, [1], { x: 10, y: 20 }],
    ["the primary monitor", ON_PRIMARY, true, [0], { x: 5, y: 6 }],
    ["both monitors", ACROSS, true, [-1], { x: -20, y: 6 }],
    ["an uploaded screenshot", ON_LEFT, false, [0], { x: 10, y: 20 }],
  ])("from %s", async (_, at, composite, monitors, region) => {
    await extractAndSave(
      at,
      { mode: "createStateImage", selectedStateId: "new" },
      composite
    );

    const state = automation.addState.mock.calls[0]![0] as State;
    const [stateImage] = state.stateImages as StateImage[];
    expect(stateImage!.monitors).toEqual(monitors);
    expect(stateImage!.patterns[0]!.searchRegions).toEqual([
      expect.objectContaining({ ...region, width: 40, height: 20 }),
    ]);
  });
});

describe("saving as a pattern of an existing StateImage", () => {
  it.each([
    ["on the same monitor", [1], { x: 10, y: 20 }],
    ["on all monitors", [-1], { x: -1910, y: -180 }],
    ["on another monitor", [0], null],
  ])("%s", async (_, monitors, region) => {
    const target = { id: "si", name: "OK button", patterns: [], monitors };
    automation.states = [{ id: "s", name: "S", stateImages: [target] }];

    await extractAndSave(ON_LEFT, {
      mode: "addPattern",
      selectedStateImageId: "si",
    });

    const state = automation.updateState.mock.calls[0]![0] as State;
    expect(state.stateImages![0]!.patterns[0]!.searchRegions).toEqual(
      region ? [expect.objectContaining(region)] : []
    );
    expect(toast.success).toHaveBeenLastCalledWith(
      expect.stringContaining("Added pattern to OK button"),
      region
        ? undefined
        : { description: expect.stringContaining("No search region") }
    );
  });
});

describe("a pattern from a single screenshot, whose display is not known", () => {
  it.each([
    ["without monitors", undefined, true],
    ["with a monitor", [1], undefined],
    ["with an empty list", [], undefined],
  ])("on a StateImage %s", async (_, monitors, frameUnknown) => {
    const target = { id: "si", name: "OK button", patterns: [], monitors };
    automation.states = [{ id: "s", name: "S", stateImages: [target] }];

    await extractAndSave(
      ON_LEFT,
      { mode: "addPattern", selectedStateImageId: "si" },
      false
    );

    const state = automation.updateState.mock.calls[0]![0] as State;
    const [region] = state.stateImages![0]!.patterns[0]!.searchRegions;
    expect(region).toMatchObject(ON_LEFT);
    expect(region!.frameUnknown).toBe(frameUnknown);
  });
});

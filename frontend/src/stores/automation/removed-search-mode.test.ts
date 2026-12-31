import { beforeEach, describe, expect, it, vi } from "vitest";
import { ConfigExporter } from "@/lib/config-exporter";

const { info, hydrateFromIndexedDB } = vi.hoisted(() => ({
  info: vi.fn(),
  hydrateFromIndexedDB: vi.fn(),
}));

vi.mock("sonner", () => ({ toast: { info } }));
vi.mock("./middleware/persistence", async (importOriginal) => ({
  ...(await importOriginal<typeof import("./middleware/persistence")>()),
  hydrateFromIndexedDB,
}));

import { hydrateStore, resetStore, useAutomationStore } from "./index";
import type { State } from "./types";

const stateImage = (name: string, searchMode?: string) => ({
  id: `si-${name}`,
  name,
  patterns: [],
  shared: false,
  ...(searchMode ? { searchMode } : {}),
});

/** One state per test, with images saved under the given search modes. */
const savedStates = (images: ReturnType<typeof stateImage>[]) =>
  [
    {
      id: "state-1",
      name: "Login",
      description: "",
      stateImages: images,
      regions: [],
      locations: [],
      strings: [],
      position: { x: 0, y: 0 },
      initial: true,
      isFinal: false,
    },
  ] as unknown as State[];

const mixed = () =>
  savedStates([
    {
      ...stateImage("Submit", "accessibility"),
      accessibilitySelector: { ref: "@e1" },
    } as ReturnType<typeof stateImage>,
    stateImage("Logo", "rag"),
    stateImage("Banner"),
  ]);

const loadedImages = () => useAutomationStore.getState().states[0]!.stateImages;

const expectOnlySubmitChanged = () => {
  const [submit, logo, banner] = loadedImages();
  expect(submit).not.toHaveProperty("searchMode");
  expect(submit).toHaveProperty("accessibilitySelector", { ref: "@e1" });
  expect(logo).toEqual(stateImage("Logo", "rag"));
  expect(banner).toEqual(stateImage("Banner"));
};

const expectOneToastSaying = (description: string) => {
  expect(info).toHaveBeenCalledTimes(1);
  expect(info).toHaveBeenCalledWith("Accessibility search mode was removed", {
    id: "removed-accessibility-search-mode",
    description,
  });
};

describe("projects saved with the removed accessibility search mode", () => {
  beforeEach(() => {
    resetStore();
    vi.clearAllMocks();
  });

  it.each([
    ["with images", { images: [] }],
    ["without images", {}],
  ])("loads them on the default search, %s", async (_label, extra) => {
    await useAutomationStore
      .getState()
      .loadConfiguration({ states: mixed(), ...extra });

    expectOnlySubmitChanged();
    expectOneToastSaying(
      "1 state image now uses the default image search: Submit. The removed mode was never supported when an automation runs."
    );
  });

  it("corrects states hydrated from IndexedDB", async () => {
    hydrateFromIndexedDB.mockResolvedValue({ states: mixed() });

    await hydrateStore("Saved Project");

    expectOnlySubmitChanged();
    expectOneToastSaying(
      "1 state image now uses the default image search: Submit. The removed mode was never supported when an automation runs."
    );
  });

  it("exports no accessibility search mode after loading", async () => {
    await useAutomationStore.getState().loadConfiguration({ states: mixed() });

    const config = await new ConfigExporter().exportConfiguration(
      [],
      [],
      useAutomationStore.getState().states,
      [],
      []
    );

    const modes = config.states.flatMap((state) =>
      state.stateImages.map((image) => image.searchMode)
    );
    expect(modes).toEqual([undefined, "rag", undefined]);
  });

  it("names the first three images and counts the rest", async () => {
    await useAutomationStore.getState().loadConfiguration({
      states: savedStates(
        ["A1", "B2", "C3", "D4", "E5"].map((name) =>
          stateImage(name, "accessibility")
        )
      ),
    });

    expectOneToastSaying(
      "5 state images now use the default image search: A1, B2, C3, and 2 more. The removed mode was never supported when an automation runs."
    );
  });

  it("says nothing when no image held the removed mode", async () => {
    const states = savedStates([
      stateImage("Logo", "rag"),
      stateImage("Banner"),
    ]);
    hydrateFromIndexedDB.mockResolvedValue({ states });

    await useAutomationStore.getState().loadConfiguration({ states });
    await hydrateStore("Saved Project");

    expect(info).not.toHaveBeenCalled();
  });
});

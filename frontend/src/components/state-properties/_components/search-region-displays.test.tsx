/**
 * The display selector and the search regions of a StateImage say which display
 * the numbers of a search region count from.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import type { State, StateImage } from "@/stores/automation";

const size = { width: 1920, height: 1080 };
const MONITORS = [
  { index: 0, x: 0, y: 0, ...size },
  { index: 1, x: 1920, y: 100, ...size },
];
vi.mock("@/hooks/useRunnerMonitors", () => ({
  useRunnerMonitors: () => ({ monitors: MONITORS, isRunnerConnected: true }),
}));

vi.mock("@/components/image-selector", () => ({ ImageSelector: () => null }));
vi.mock("@/components/image-stats-display", () => ({
  ImageStatsDisplay: () => null,
}));

import { assignMonitors, noRegionChanges } from "@/lib/state-image-monitors";
import { AdvancedSettingsSection } from "./AdvancedSettingsSection";
import { PatternItem } from "./PatternItem";

const region = (over = {}) => ({
  id: "r",
  name: "Menu",
  x: 100,
  y: 20,
  width: 40,
  height: 20,
  ...over,
});
const update = vi.fn();
beforeEach(() => vi.clearAllMocks());

const imageWith = (over: object) =>
  ({
    id: "i",
    name: "OK",
    shared: false,
    patterns: [],
    ...over,
  }) as unknown as StateImage;
const state = { id: "s", name: "State", stateImages: [] } as unknown as State;

function showSection(stateImage: StateImage) {
  render(
    <AdvancedSettingsSection
      stateImage={stateImage}
      stateImageIndex={0}
      state={state}
      isAdvancedExpanded
      setExpandedAdvancedSections={vi.fn()}
      setShowAddSearchRegionDialog={vi.fn()}
      updateStateImage={update}
    />
  );
}

function showPattern(stateImage: StateImage) {
  render(
    <PatternItem
      pattern={stateImage.patterns[0]!}
      patternIndex={0}
      stateImage={stateImage}
      stateImageIndex={0}
      allStates={[state]}
      openImageSelectorId={null}
      setOpenImageSelectorId={vi.fn()}
      setShowAddSearchRegionDialog={vi.fn()}
      images={[]}
      updateStateImage={update}
      resolvePatternImage={() => null}
    />
  );
}

describe("the display selector of a StateImage without monitors", () => {
  it("selects no display, and the first one chosen is the only one", () => {
    const stateImage = imageWith({
      searchRegions: [region({ frameUnknown: true })],
    });
    showSection(stateImage);
    expect(screen.getByText("NO HARDWARE SELECTED")).toBeVisible();

    fireEvent.click(screen.getByRole("button", { name: /Display 1/ }));
    expect(update).toHaveBeenCalledWith(0, { monitors: [1] });
    const assigned = assignMonitors(
      stateImage,
      update.mock.calls[0]![1].monitors,
      MONITORS,
      noRegionChanges()
    );
    expect(assigned.searchRegions![0]!.x).toBe(100);
  });
});

describe.each([
  [
    "the StateImage list",
    showSection,
    (regions: object[], over: object) =>
      imageWith({ searchRegions: regions, ...over }),
  ],
  [
    "a pattern",
    showPattern,
    (regions: object[], over: object) =>
      imageWith({
        patterns: [{ id: "p", fixed: true, searchRegions: regions }],
        ...over,
      }),
  ],
] as const)("the caption of a search region on %s", (_, show, image) => {
  it.each([
    ["no display chosen yet", { frameUnknown: true }, {}],
    ["no display chosen yet", { frameUnknown: true }, { monitors: [] }],
    ["from Display 1", {}, { monitors: [1] }],
    ["on the whole desktop", {}, { monitors: [-1] }],
    ["on the whole desktop", {}, {}],
    ["on the web page", {}, { source: "web-extraction", monitors: [1] }],
  ])("%s, region %j, StateImage %j", (caption, mark, over) => {
    const box = region(mark);
    const webBox =
      caption === "on the web page" ? { searchRegions: [box] } : {};
    const stateImage = image([box], over);
    show({
      ...stateImage,
      ...webBox,
      ...(webBox.searchRegions && {
        patterns: [{ id: "p", fixed: true, searchRegions: [box] }],
      }),
    } as StateImage);
    expect(screen.getByText(caption)).toBeInTheDocument();
  });

  it("is not given to a linked region", () => {
    show(image([region({ referenceImageId: "other" })], { monitors: [1] }));
    expect(screen.queryByText("from Display 1")).toBeNull();
  });
});

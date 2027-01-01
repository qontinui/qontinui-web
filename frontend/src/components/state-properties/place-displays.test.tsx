/**
 * The Regions and Locations tabs say what the numbers of a place count from.
 */
import { fireEvent, render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { Tabs } from "@/components/ui/tabs";
import type { State } from "@/stores/automation";

const size = { width: 1920, height: 1080 };
vi.mock("@/hooks/useRunnerMonitors", () => ({
  useRunnerMonitors: () => ({
    monitors: [
      { index: 0, x: 0, y: 0, ...size },
      { index: 1, x: 1920, y: 100, ...size },
    ],
    isRunnerConnected: true,
  }),
}));

import { LocationsTab } from "./LocationsTab";
import { RegionsTab } from "./RegionsTab";

const update = vi.fn();
beforeEach(() => vi.clearAllMocks());

describe.each(["regions", "locations"] as const)("the %s tab", (kind) => {
  function show(over: object) {
    const place = {
      id: "p",
      name: "Menu",
      x: 10,
      y: 20,
      ...(kind === "regions"
        ? { width: 40, height: 20 }
        : { fixed: true, anchor: false }),
      ...over,
    };
    const state = {
      id: "s",
      name: "State",
      stateImages: [],
      [kind]: [place],
    } as unknown as State;
    const common = { state, allStates: [state] };
    render(
      <Tabs value={kind}>
        {kind === "regions" ? (
          <RegionsTab
            {...common}
            updateRegion={update}
            removeRegion={vi.fn()}
          />
        ) : (
          <LocationsTab
            {...common}
            updateLocation={update}
            removeLocation={vi.fn()}
          />
        )}
      </Tabs>
    );
  }

  it("shows that no display was ever chosen", () => {
    show({});
    expect(screen.getByText(/10,20/)).toBeVisible();
    expect(screen.getByText("no display chosen yet")).toBeVisible();
    expect(screen.getByText("NO HARDWARE SELECTED")).toBeVisible();
    // The first display that is chosen is the only one
    fireEvent.click(screen.getByRole("button", { name: /Display 1/ }));
    expect(update).toHaveBeenCalledWith(0, "monitors", [1]);
  });

  it("shows that the numbers of an empty list count from the desktop", () => {
    show({ monitors: [] });
    expect(
      screen.getByText("from the desktop's top-left corner")
    ).toBeVisible();
  });

  it("shows the display, and that a place is outside it", () => {
    show({ monitors: [1] });
    expect(screen.getByText("from Display 1")).toBeVisible();
    show({ monitors: [1], x: -500 });
    expect(
      screen.getByText("from Display 1, outside this display")
    ).toBeVisible();
  });

  it("shows no numbers and no caption for a linked place", () => {
    show({ referenceImageId: "image", fixed: false, monitors: [0] });
    expect(screen.queryByText(/10,20/)).toBeNull();
    expect(screen.queryByText("from Display 0")).toBeNull();
  });
});

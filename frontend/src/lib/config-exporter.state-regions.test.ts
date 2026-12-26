import { describe, expect, it } from "vitest";
import type { State, StateRegion } from "../contexts/automation-context/types";
import type { Screenshot } from "../types/Screenshot";
import { ConfigExporter } from "./config-exporter";

function stateWith(regions: StateRegion[]): State {
  return {
    id: "state-1",
    name: "Login",
    description: "",
    stateImages: [],
    regions,
    locations: [],
    strings: [],
    position: { x: 0, y: 0 },
  };
}

/** What the app's region editor stores: a rectangle in the top-level fields. */
const drawnRegion: StateRegion = {
  id: "region-1",
  name: "Form",
  x: 10,
  y: 20,
  width: 300,
  height: 40,
};

async function exportRegions(state: State, screenshots?: Screenshot[]) {
  const config = await new ConfigExporter().exportConfiguration(
    [],
    [],
    [state],
    [],
    [],
    undefined,
    undefined,
    screenshots
  );
  return config.states[0]!.regions;
}

describe("ConfigExporter state region bounds", () => {
  it("builds bounds from the top-level fields when the region has none", async () => {
    const regions = await exportRegions(stateWith([drawnRegion]));

    expect(regions).toHaveLength(1);
    expect(regions[0]!.bounds).toEqual({
      x: 10,
      y: 20,
      width: 300,
      height: 40,
    });
  });

  it("keeps the region's own bounds when it has them", async () => {
    const bounds = { x: 1, y: 2, width: 3, height: 4 };
    const regions = await exportRegions(
      stateWith([{ ...drawnRegion, bounds }])
    );

    expect(regions).toHaveLength(1);
    expect(regions[0]!.bounds).toEqual(bounds);
  });

  it("exports a region in both the state and a screenshot once, with the state's rectangle", async () => {
    const screenshot: Screenshot = {
      id: "shot-1",
      name: "Login screen",
      imageData: "",
      width: 1920,
      height: 1080,
      uploadedAt: new Date(0),
      associatedStates: ["state-1"],
      regions: [
        {
          id: drawnRegion.id,
          screenshotId: "shot-1",
          stateId: "state-1",
          name: "Form",
          type: "StateRegion",
          bounds: { x: 900, y: 901, width: 902, height: 903 },
        },
      ],
      locations: [],
    };
    const regions = await exportRegions(stateWith([drawnRegion]), [screenshot]);

    expect(regions).toHaveLength(1);
    expect(regions[0]!.bounds).toEqual({
      x: 10,
      y: 20,
      width: 300,
      height: 40,
    });
  });
});

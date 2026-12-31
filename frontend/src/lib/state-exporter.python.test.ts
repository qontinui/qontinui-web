/**
 * The Python export: positions on an image, and a file that loads (plan
 * `2026-12-27-web-state-import-export-and-annotation-keep-every-field`
 * Phase 2). The library is not available here, so these tests pin the
 * generated text; the forms were run against qontinui itself.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import type {
  State,
  StateLocation,
} from "../contexts/automation-context/types";
import type { Screenshot, ScreenshotLocation } from "../types/Screenshot";
import {
  downloadPythonStateCode,
  exportStatesToQontinui,
  generatePythonStateCode,
} from "./state-exporter";

const STATE = "state-1";

function stateWith(over: Partial<State> = {}): State {
  return {
    id: STATE,
    name: "State",
    description: "",
    stateImages: [],
    regions: [],
    locations: [],
    strings: [],
    position: { x: 0, y: 0 },
    ...over,
  };
}

function location(over: Partial<StateLocation> = {}): StateLocation {
  return {
    id: "location-1",
    name: "Corner",
    x: 1,
    y: 2,
    fixed: false,
    anchor: false,
    referenceImageId: "image-1",
    ...over,
  };
}

function annotation(over: Partial<ScreenshotLocation> = {}) {
  return {
    id: "location-1",
    screenshotId: "shot-1",
    stateId: STATE,
    name: "Corner",
    x: 1,
    y: 2,
    referenceImageId: "image-1",
    ...over,
  };
}

function screenshot(
  locations: ScreenshotLocation[],
  associatedStates = [STATE]
): Screenshot {
  return {
    id: "shot-1",
    name: "Shot",
    imageData: "",
    width: 100,
    height: 100,
    uploadedAt: new Date(0),
    associatedStates,
    regions: [],
    locations,
  };
}

function exported(state: State, screenshots: Screenshot[] = []) {
  return exportStatesToQontinui([state], screenshots).states[0]!;
}

function python(state: State, screenshots: Screenshot[] = []): string {
  return generatePythonStateCode(exported(state, screenshots));
}

function textOf(blob: Blob): Promise<string> {
  return new Promise((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result as string);
    reader.onerror = () => reject(reader.error);
    reader.readAsText(blob);
  });
}

function lineWith(code: string, text: string): string {
  const lines = code.split("\n").filter((line) => line.includes(text));
  expect(lines).toHaveLength(1);
  return lines[0]!;
}

const locationLine = (code: string) => lineWith(code, "location = Location(");

describe("writes the position of a linked location", () => {
  it.each([
    [0, 0],
    [1, 0],
    [0, 1],
    [1, 1],
  ])("at the corner (%d, %d)", (percentW, percentH) => {
    const code = python(
      stateWith({ locations: [location({ position: { percentW, percentH } })] })
    );
    expect(locationLine(code)).toBe(
      `location = Location(x=1, y=2, name="Corner", fixed=False, reference_image_id="image-1", position=Position(percent_w=${percentW}, percent_h=${percentH}))`
    );
  });

  it("from its own percentages, with the centre for a missing one", () => {
    const state = stateWith({ locations: [location({ percentW: 0 })] });
    expect(exported(state).stateLocations[0]!.position).toEqual({
      percentW: 0,
      percentH: 0.5,
    });
    expect(locationLine(python(state))).toContain(
      "position=Position(percent_w=0, percent_h=0.5)"
    );
  });

  it("prefers its position over its percentages", () => {
    const code = python(
      stateWith({
        locations: [
          location({
            position: { percentW: 1, percentH: 1 },
            percentW: 0,
            percentH: 0,
          }),
        ],
      })
    );
    expect(locationLine(code)).toContain("Position(percent_w=1, percent_h=1)");
  });

  it("at the centre when nothing says where", () => {
    const state = stateWith({ locations: [location()] });
    expect(exported(state).stateLocations[0]!.position).toBeUndefined();
    expect(locationLine(python(state))).toContain(
      "position=Position(percent_w=0.5, percent_h=0.5)"
    );
  });

  it("with its offsets", () => {
    const code = python(
      stateWith({
        locations: [
          location({
            position: { percentW: 0, percentH: 1 },
            offsetX: 3,
            offsetY: -4,
          }),
        ],
      })
    );
    expect(locationLine(code)).toContain(
      "position=Position(percent_w=0, percent_h=1), offset_x=3, offset_y=-4)"
    );
  });

  it("not for a location without an image", () => {
    const state = stateWith({
      locations: [
        location({ referenceImageId: undefined, percentW: 1, percentH: 1 }),
      ],
    });
    expect(exported(state).stateLocations[0]!.position).toBeUndefined();
    expect(locationLine(python(state))).toBe(
      'location = Location(x=1, y=2, name="Corner", fixed=False)'
    );
  });

  it("of a location that is only on a screenshot", () => {
    const shots = [screenshot([annotation({ percentW: 1, percentH: 0 })])];
    expect(exported(stateWith(), shots).stateLocations[0]!.position).toEqual({
      percentW: 1,
      percentH: 0,
    });
    expect(locationLine(python(stateWith(), shots))).toContain(
      "position=Position(percent_w=1, percent_h=0)"
    );
  });

  it("of a state's location, from the annotation of the same id", () => {
    // The screenshot is not one of the state's own
    const shots = [
      screenshot([annotation({ percentW: 0, percentH: 1 })], ["other"]),
    ];
    const state = stateWith({ locations: [location()] });
    expect(locationLine(python(state, shots))).toContain(
      "position=Position(percent_w=0, percent_h=1)"
    );
  });
});

describe("does not write a place that is not there", () => {
  it("ignores an annotation that is linked to another image", () => {
    const shots = [
      screenshot([
        annotation({ referenceImageId: "image-2", percentW: 1, percentH: 1 }),
      ]),
    ];
    const state = stateWith({ locations: [location()] });
    expect(exported(state, shots).stateLocations[0]!.position).toBeUndefined();
  });

  it("writes the centre for a cleared field, which holds NaN", () => {
    const code = python(
      stateWith({ locations: [location({ percentW: NaN, percentH: 1 })] })
    );
    expect(locationLine(code)).toContain(
      "position=Position(percent_w=0.5, percent_h=1)"
    );
    const cleared = stateWith({
      locations: [location({ position: { percentW: NaN, percentH: NaN } })],
    });
    expect(python(cleared)).not.toContain("NaN");
  });
});

describe("the exported state", () => {
  it("has the percentages of the annotation of the same id", () => {
    const { states } = exportStatesToQontinui(
      [stateWith({ locations: [location()] })],
      [screenshot([annotation({ percentW: 0, percentH: 1 })], ["other"])]
    );
    expect(states[0]!.stateLocations[0]!.position).toEqual({
      percentW: 0,
      percentH: 1,
    });
  });
});

describe("writes a file that loads", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("imports every name from the module that has it", async () => {
    let blob: Blob | undefined;
    vi.stubGlobal("URL", {
      createObjectURL: (created: Blob) => {
        blob = created;
        return "blob:test";
      },
      revokeObjectURL: () => {},
    });
    vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});

    downloadPythonStateCode([stateWith()], []);

    const code = await textOf(blob!);
    expect(
      code.split("\n").filter((line) => /^(from|import) /.test(line))
    ).toEqual([
      "from qontinui.model.element import Image, Location, Position, Region",
      "from qontinui.model.search_regions import SearchRegions",
      "from qontinui.model.state import State, StateImage, StateLocation, StateRegion, StateString",
    ]);
  });

  it("writes each kind of item in the library's form", () => {
    const code = generatePythonStateCode({
      id: STATE,
      name: "State",
      description: "About",
      initial: true,
      stateImages: [
        {
          id: "image-1",
          name: "Image",
          fixed: true,
          monitors: [1],
          searchRegions: [
            { id: "s", name: "Search", x: 1, y: 2, width: 3, height: 4 },
          ],
        },
      ],
      stateRegions: [
        {
          id: "region-1",
          name: "Region",
          x: 1,
          y: 2,
          width: 3,
          height: 4,
          monitors: [0, 2],
        },
      ],
      stateLocations: [
        {
          id: "location-1",
          name: "Location",
          x: 1,
          y: 2,
          fixed: true,
          anchor: true,
          offsetX: 0,
          offsetY: 0,
          monitors: [2],
        },
      ],
      stateStrings: [
        {
          id: "string-1",
          name: "Text",
          value: "a.*",
          inputText: false,
          regexPattern: true,
        },
      ],
    });
    expect(code.split("\n")).toEqual(
      expect.arrayContaining([
        "state.is_initial = True",
        '# Image id, for reference_image_id: "image-1"',
        'state_image = StateImage(Image(name="Image"), name="Image", monitors=[1]).set_fixed(True)',
        "search_regions.add_region(Region(1, 2, 3, 4))",
        'state.add_state_region(StateRegion(Region(1, 2, 3, 4), name="Region", monitors=[0, 2]))',
        'location = Location(x=1, y=2, name="Location", fixed=True)',
        'state.add_state_location(StateLocation(location, name="Location", _fixed=True, _anchor=True, monitors=[2]))',
        'state.add_state_string(StateString("a.*", name="Text", _identifier=False, _input_text=False, _expected_text=False, _regex=True))',
      ])
    );
    expect(code).toContain("load each one");
  });

  it("types a string that does not say otherwise", () => {
    const code = python(
      stateWith({ strings: [{ id: "s", name: "Text", value: "v" }] })
    );
    expect(lineWith(code, "StateString(")).toContain("_input_text=True");
  });

  it("writes no monitors when none are chosen", () => {
    const code = python(
      stateWith({
        regions: [{ id: "r", name: "Region", x: 1, y: 2, width: 3, height: 4 }],
        locations: [location()],
      })
    );
    expect(code).not.toContain("monitors");
  });

  it("writes a string's monitors as a comment, not as an argument", () => {
    const code = generatePythonStateCode({
      ...exported(stateWith()),
      stateStrings: [{ id: "s", name: "Text", value: "v", monitors: [1, 2] }],
    });
    expect(lineWith(code, "1, 2")).toBe("# Monitors of the next string: 1, 2");
    expect(code).not.toContain("monitors=");
  });

  it("keeps a quote and a line break in a name inside its text", () => {
    const name = 'a "b"\nc';
    const literal = '"a \\"b\\"\\nc"';
    const lines = python(
      stateWith({
        name,
        regions: [{ id: "r", name, x: 1, y: 2, width: 3, height: 4 }],
        strings: [{ id: "s", name, value: name }],
      })
    ).split("\n");
    expect(lines[0]).toBe(`# State: ${literal}`);
    expect(lines).toContain(`state.name = ${literal}`);
    expect(lines).toContain(
      `state.add_state_region(StateRegion(Region(1, 2, 3, 4), name=${literal}))`
    );
    expect(lines.some((line) => line.startsWith("c"))).toBe(false);
  });
});

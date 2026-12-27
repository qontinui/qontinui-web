import { describe, expect, it } from "vitest";
import {
  areaInStateImage,
  placeExtraction,
  placeNewStateImage,
} from "./extraction-placement";
import { calculateCompositeBounds } from "@/services/image-extraction";

const size = { width: 1920, height: 1080 };
const PRIMARY = { index: 0, x: 0, y: 0, ...size };
const RIGHT = { index: 1, x: 1920, y: 100, ...size };
const LEFT = { index: 1, x: -1920, y: -200, ...size };

type Monitor = typeof PRIMARY;

/** Extract 40x20 pixels whose top-left is at this place on the desktop. */
function extractAt(x: number, y: number, captured: Monitor[]) {
  const origin = calculateCompositeBounds(
    captured.map((monitor) => ({
      id: String(monitor.index),
      name: "",
      dataUrl: "",
      monitor: { ...monitor, is_primary: monitor.index === 0 },
    }))
  );
  const inComposite = { x: x - origin.minX, y: y - origin.minY };
  return placeExtraction(
    { ...inComposite, width: 40, height: 20 },
    captured,
    origin
  );
}

const area = (x: number, y: number) => ({ x, y, width: 40, height: 20 });

describe("placeNewStateImage", () => {
  it.each([
    ["the primary monitor", [PRIMARY], 5, 6, [0], area(5, 6)],
    ["a monitor to the right", [PRIMARY, RIGHT], 1930, 120, [1], area(10, 20)],
    ["a monitor to the left", [PRIMARY, LEFT], -1910, -180, [1], area(10, 20)],
    ["the primary one beside it", [PRIMARY, LEFT], 5, 6, [0], area(5, 6)],
    ["the only one captured", [RIGHT], 1930, 120, [1], area(10, 20)],
    ["two monitors", [PRIMARY, LEFT], -20, 6, [-1], area(-20, 6)],
    ["no monitor", [PRIMARY, RIGHT], 1930, 10, [-1], area(1930, 10)],
  ])("on %s", (_, captured, x, y, monitors, expected) => {
    expect(placeNewStateImage(extractAt(x, y, captured))).toEqual({
      monitors,
      area: expected,
    });
  });
});

describe("areaInStateImage", () => {
  const onLeft = extractAt(-1910, -180, [PRIMARY, LEFT]);

  it.each([
    ["on the same monitor", [1], area(10, 20)],
    ["on all monitors", [-1], area(-1910, -180)],
    ["without monitors", [], area(-1910, -180)],
    ["that names none", undefined, area(-1910, -180)],
    ["on another monitor", [0], null],
  ])("for a StateImage %s", (_, monitors, expected) => {
    expect(areaInStateImage(onLeft, monitors)).toEqual(expected);
  });

  it("is none if the extraction is only partly on the StateImage's monitor", () => {
    const across = extractAt(-20, 6, [PRIMARY, LEFT]);

    expect(areaInStateImage(across, [0])).toBeNull();
    expect(areaInStateImage(across, [1])).toBeNull();
    expect(areaInStateImage(across, [-1])).toEqual(area(-20, 6));
  });
});

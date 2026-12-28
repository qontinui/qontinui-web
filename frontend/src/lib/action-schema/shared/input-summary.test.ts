import { describe, expect, it } from "vitest";
import {
  imageNameFinder,
  summarizeInputAction,
  type InputActionType,
} from "./input-summary";
import { getActionSummary as builderSummary } from "@/components/automation-builder/components/action-summary-utils";
import { getActionSummary as editorSummary } from "@/components/action-editor/action-summary-utils";

const STATES = [
  { id: "s", name: "Home", stateImages: [{ id: "i", name: "Login.png" }] },
];
const IMAGES = [{ id: "j", name: "Logo.png" }];
const image = { type: "image", imageIds: ["i"] };
const point = { type: "coordinates", coordinates: { x: 3, y: 4 } };

describe("summarizeInputAction", () => {
  it.each<[InputActionType, Record<string, unknown>, string]>([
    ["CLICK", { target: image }, "left click on Login"],
    [
      "CLICK",
      { target: { type: "image", imageIds: ["j", "i"] }, mouseButton: "RIGHT" },
      "right click on Logo +1 more",
    ],
    ["CLICK", {}, "left click at current position"],
    ["CLICK", { target: point }, "left click at (3, 4)"],
    [
      "DOUBLE_CLICK",
      { target: { type: "lastFindResult" } },
      "Double click on last find result",
    ],
    ["RIGHT_CLICK", { target: point }, "Right click at (3, 4)"],
    ["MOUSE_MOVE", { target: point }, "Move mouse to (3, 4)"],
    ["MOUSE_DOWN", { mouseButton: "RIGHT" }, "Press right button"],
    [
      "MOUSE_UP",
      { button: "left", target: point },
      "Release left button at (3, 4)",
    ],
    [
      "DRAG",
      { source: { type: "lastFindResult" }, destination: image },
      "Drag from last find result to Login",
    ],
    [
      "DRAG",
      { from: "Last Find Result", to: "j" },
      "Drag from last find result to Logo",
    ],
    [
      "DRAG",
      { source: point, destination: { x: 1, y: 2 } },
      "Drag from (3, 4) to (1, 2)",
    ],
    [
      "DRAG",
      {
        source: point,
        destination: { type: "image", imageIds: [] },
      },
      "Drag from (3, 4) to an image (none selected)",
    ],
    ["SCROLL", { direction: "up", amount: 5 }, "Scroll up 5 clicks"],
    ["VANISH", { target: image }, "Wait for Login to vanish"],
    ["KEY_PRESS", { key: "{CTRL+A}" }, "Press key: Ctrl + A"],
    ["KEY_DOWN", { keys: ["pageup"] }, "Hold key down: Page Up"],
    ["KEY_UP", { keys: [] }, "No key selected"],
  ])("describes %s %j", (type, config, text) => {
    const names = imageNameFinder(STATES, IMAGES);
    expect(summarizeInputAction(type, config, names)).toBe(text);
  });

  it("describes a drag the same way in both editors", () => {
    const action = {
      id: "a",
      type: "DRAG" as const,
      config: { source: { type: "lastFindResult" }, destination: image },
      position: [0, 0] as [number, number],
    };
    const text = "Drag from last find result to Login";
    expect(builderSummary(action as never, STATES, [], IMAGES)).toBe(text);
    expect(editorSummary(action, STATES, [], IMAGES)).toBe(text);
  });
});

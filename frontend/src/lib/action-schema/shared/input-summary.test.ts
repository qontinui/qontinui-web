import { describe, expect, it } from "vitest";
import {
  itemNameFinder,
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
    ["CLICK", { target: image, numberOfClicks: 2 }, "left click ×2 on Login"],
    [
      "CLICK",
      { target: "StateImage", stateId: "s" },
      "left click on any image of Home",
    ],
    [
      "DOUBLE_CLICK",
      { target: image, mouseButton: "RIGHT" },
      "Double click with the right button on Login",
    ],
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
    [
      "RIGHT_CLICK",
      { target: point, numberOfClicks: 2 },
      "Right click ×2 at (3, 4)",
    ],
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
    ["VANISH", { image: "j" }, "Wait for Logo to vanish"],
    ["KEY_PRESS", { key: "{CTRL+A}" }, "Press key: Ctrl + A"],
    ["KEY_DOWN", { keys: ["pageup"] }, "Hold key down: Page Up"],
    ["KEY_UP", { keys: [] }, "No key selected"],
  ])("describes %s %j", (type, config, text) => {
    const names = itemNameFinder(STATES, IMAGES);
    expect(summarizeInputAction(type, config, names)).toBe(text);
  });

  it.each<[InputActionType, string]>([
    ["CLICK", "left click on Login"],
    ["DOUBLE_CLICK", "Double click on Login"],
    ["RIGHT_CLICK", "Right click on Login"],
    ["MOUSE_MOVE", "Move mouse to Login"],
    ["MOUSE_DOWN", "Press left button at Login"],
    ["MOUSE_UP", "Release left button at Login"],
    ["DRAG", "Drag from Login to Login"],
    ["SCROLL", "Scroll down 3 clicks"],
    ["VANISH", "Wait for Login to vanish"],
    ["KEY_PRESS", "Press key: A"],
    ["KEY_DOWN", "Hold key down: A"],
    ["KEY_UP", "Release key: A"],
  ])("describes %s the same way in both editors", (type, text) => {
    const action = {
      id: "a",
      type,
      config: { target: image, source: image, destination: image, keys: ["a"] },
      position: [0, 0] as [number, number],
    };
    expect(builderSummary(action as never, STATES, [], IMAGES)).toBe(text);
    expect(editorSummary(action, STATES, [], IMAGES)).toBe(text);
  });
});

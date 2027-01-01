import { describe, expect, it } from "vitest";
import { keyFields, toLibraryFields, withStateImages } from "./library-fields";

describe("toLibraryFields", () => {
  it.each([
    ["MOUSE_DOWN", { button: "right" }, { mouseButton: "RIGHT" }],
    ["MOUSE_UP", { button: "left", target: null }, { mouseButton: "LEFT" }],
    ["SCROLL", { amount: 7 }, { clicks: 7 }],
    ["SCROLL", { amount: 7, clicks: 2 }, { clicks: 2 }],
    ["SCROLL", { smooth_scroll: true, scroll_duration: 5 }, { smooth: true }],
    ["CLICK", { hold_duration: 250 }, { pressDuration: 250 }],
    ["CLICK", { hold_duration: 250.5 }, { pressDuration: 251 }],
    ["MOUSE_MOVE", { moveDuration: 90.4 }, { moveDuration: 90 }],
    ["SCROLL", { amount: "2.6" }, { clicks: 3 }],
    ["CLICK", { numberOfClicks: 1.5 }, { numberOfClicks: 2 }],
    [
      "VANISH",
      { maxWaitTime: 2500.5, pollInterval: 99.6 },
      { maxWaitTime: 2501, pollInterval: 100 },
    ],
    ["RUN_WORKFLOW", { process: "w" }, { workflowId: "w" }],
    [
      "TYPE",
      { typing_delay: 50, clear_before: true, press_enter: false },
      { typeDelay: 50, clearBefore: true, pressEnter: false },
    ],
    [
      "MOUSE_MOVE",
      { target: "Coordinates", x: 3, y: 4, duration: 90 },
      {
        target: { type: "coordinates", coordinates: { x: 3, y: 4 } },
        moveDuration: 90,
      },
    ],
    [
      "CLICK",
      { target: "Last Find Result", x: 0, y: 0 },
      { target: { type: "lastFindResult" } },
    ],
    [
      "CLICK",
      { target: "StateImage", imageIds: ["i", "j"] },
      { target: { type: "image", imageIds: ["i", "j"] } },
    ],
    [
      "CLICK",
      { target: "StateImage", stateId: "s" },
      { target: { type: "stateImage", stateId: "s", imageIds: [] } },
    ],
    [
      "CLICK",
      { target: "StateImage", stateImageId: "i", stateId: "s" },
      { target: { type: "image", imageIds: ["i"] } },
    ],
    [
      "CLICK",
      { target: { type: "StateImage", stateId: "s" } },
      { target: { type: "stateImage", stateId: "s", imageIds: [] } },
    ],
    [
      "DRAG",
      {
        source: { type: "StateImage", stateImageId: "i" },
        destination: { type: "StateImage", imageIds: ["j"] },
      },
      {
        source: { type: "stateImage", imageIds: ["i"] },
        destination: { type: "stateImage", imageIds: ["j"] },
      },
    ],
    [
      "TYPE",
      {
        text: "hello",
        textSource: "stateString",
        selectedState: "s",
        selectedStateStrings: ["t"],
      },
      { textSource: { stateId: "s", stringIds: ["t"], useAll: false } },
    ],
    [
      "TYPE",
      { text: "hello", textSource: "manual", selectedState: "s" },
      { text: "hello" },
    ],
    ["VANISH", { image: "i" }, { target: { type: "image", imageIds: ["i"] } }],
    [
      "VANISH",
      { image: "old", target: { type: "image", imageIds: ["i"] } },
      { target: { type: "image", imageIds: ["i"] } },
    ],
    [
      "VANISH",
      { target: { type: "image", imageId: "i" }, maxWaitTime: 9 },
      { target: { type: "image", imageIds: ["i"] }, maxWaitTime: 9 },
    ],
    [
      "VANISH",
      { target: { type: "image", imageId: null } },
      { target: { type: "image", imageIds: [] } },
    ],
    [
      "DRAG",
      {
        from: "Last Find Result",
        to: "i",
        drag_duration: 1000,
        smooth_movement: true,
      },
      {
        source: { type: "lastFindResult" },
        destination: { type: "image", imageIds: ["i"] },
        dragDuration: 1000,
      },
    ],
    ["DRAG", { to: null }, {}],
    ["KEY_PRESS", { key: "\n" }, { keys: ["enter"] }],
    ["KEY_PRESS", { key: "{PAGE_UP}" }, { keys: ["pageup"] }],
    ["KEY_PRESS", { key: "{CTRL+A}" }, { keys: ["a"], modifiers: ["ctrl"] }],
    ["KEY_DOWN", { key: "{META}" }, { keys: ["win"] }],
    ["KEY_UP", { key: "{CTRL+A}" }, { keys: ["a", "ctrl"] }],
    ["KEY_PRESS", { key: "" }, { keys: [] }],
    ["KEY_PRESS", { keys: ["a", "{ENTER}"] }, { keys: ["a", "enter"] }],
  ])("converts %s %j", (type, stored, expected) => {
    const converted = toLibraryFields(type, stored);
    expect(converted).toEqual(expected);
    expect(toLibraryFields(type, converted)).toEqual(expected);
  });

  it("leaves another action's settings and the given config alone", () => {
    expect(toLibraryFields("SORT", { from: 1, amount: 2 })).toEqual({
      from: 1,
      amount: 2,
    });
    const stored = Object.freeze({ amount: 7 });
    toLibraryFields("SCROLL", stored);
    expect(stored).toEqual({ amount: 7 });
  });

  it("keeps the modifiers stored beside a key", () => {
    const stored = { keys: ["s"], modifiers: ["ctrl"] };
    expect(toLibraryFields("KEY_PRESS", stored)).toEqual(stored);
  });

  it("clears the modifiers when a single key is chosen", () => {
    expect(keyFields("KEY_PRESS", "{F1}")).toEqual({
      keys: ["f1"],
      modifiers: undefined,
    });
  });
});

describe("withStateImages", () => {
  const states = [
    { id: "s", stateImages: [{ id: "i" }, { id: "j" }, { id: "i" }] },
  ];
  const target = { type: "stateImage", stateId: "s", imageIds: [] };

  it("names the images of the state in each target without any", () => {
    const filled = { ...target, imageIds: ["i", "j"] };
    expect(withStateImages({ target, destination: target }, states)).toEqual({
      target: filled,
      destination: filled,
    });
  });

  it("keeps the images that a target names", () => {
    const config = { target: { ...target, imageIds: ["j"] } };
    expect(withStateImages(config, states)).toEqual(config);
  });
});

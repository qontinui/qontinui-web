import { describe, expect, it } from "vitest";
import { getDefaultConfig } from "./default-configs";

describe("getDefaultConfig", () => {
  it("starts a CODE_BLOCK as inline code without a language", () => {
    expect(getDefaultConfig("CODE_BLOCK")).toEqual({
      codeSource: "inline",
      code: "",
    });
  });

  it("starts a LOOP in the form the library reads", () => {
    expect(getDefaultConfig("LOOP")).toEqual({
      loopType: "FOR",
      iterations: 10,
      actions: [],
      maxIterations: 1000,
      breakOnError: false,
    });
  });

  it("starts the other control-flow actions with the library's branch fields", () => {
    expect(getDefaultConfig("IF")).toEqual({
      condition: {
        type: "variable",
        variableName: "",
        operator: "==",
        expectedValue: "",
      },
      thenActions: [],
    });
    expect(getDefaultConfig("SWITCH")).toEqual({ expression: "", cases: [] });
    expect(getDefaultConfig("TRY_CATCH")).toEqual({
      tryActions: [],
      catchActions: [],
    });
  });

  it("names the settings of mouse actions as the library does", () => {
    expect(getDefaultConfig("MOUSE_DOWN")).toEqual({ mouseButton: "LEFT" });
    expect(getDefaultConfig("SCROLL")).toEqual({
      direction: "down",
      clicks: 3,
    });
  });

  it("aims a new mouse action where the library can carry it out", () => {
    const here = { type: "currentPosition" };
    expect(getDefaultConfig("CLICK").target).toEqual(here);
    expect(getDefaultConfig("DOUBLE_CLICK")).toEqual({ target: here });
    expect(getDefaultConfig("RIGHT_CLICK")).toEqual({ target: here });
    expect(getDefaultConfig("MOUSE_MOVE")).toEqual({
      target: { type: "lastFindResult" },
    });
  });

  it("gives each action a config of its own", () => {
    const first = getDefaultConfig("GO_TO_STATE");
    first.stateIds.push("s");
    expect(getDefaultConfig("GO_TO_STATE")).toEqual({ stateIds: [] });
  });
});

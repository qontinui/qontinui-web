import { describe, expect, it } from "vitest";
import { ConfigExporter } from "./config-exporter";
import type { Workflow } from "@/lib/action-schema/action-types";
import type { State } from "@/contexts/automation-context/types";
import {
  getRetryCount,
  withRetryCount,
} from "@/lib/action-schema/shared/retry-count";

const PLAIN_ACTION = {
  id: "a",
  type: "CLICK",
  config: {},
  position: [0, 0],
};

async function exportedAction(
  settings: Record<string, unknown>,
  states: State[] = []
) {
  const workflow = {
    id: "w",
    name: "W",
    version: "1.0.0",
    format: "graph",
    actions: [{ ...PLAIN_ACTION, ...settings }],
    connections: {},
  } as unknown as Workflow;
  const exported = await new ConfigExporter().exportConfiguration(
    [],
    [workflow],
    states,
    [],
    []
  );
  return exported.workflows[0]!.actions[0]!;
}

describe("ConfigExporter: how an action is run", () => {
  it("exports the retry count set in the editor", async () => {
    const edited = withRetryCount({}, 2);
    expect((await exportedAction(edited)).execution).toEqual({ retryCount: 2 });
  });

  it("moves a retry count saved in the old places", async () => {
    const old = { max_retries: 3, retry_delay_ms: 500 };
    expect(await exportedAction({ expectations: old })).toEqual({
      ...PLAIN_ACTION,
      execution: { retryCount: 3 },
    });
    expect(await exportedAction({ retryCount: "1" })).toEqual({
      ...PLAIN_ACTION,
      execution: { retryCount: 1 },
    });
  });

  it("keeps the values of execution over the old places", async () => {
    expect(
      await exportedAction({
        execution: { retryCount: 0, continueOnError: false, timeout: 10.4 },
        expectations: { max_retries: 3 },
        retryCount: 2,
        continueOnError: true,
        timeout: 5,
      })
    ).toEqual({
      ...PLAIN_ACTION,
      execution: { retryCount: 0, continueOnError: false, timeout: 10 },
    });
  });

  it("exports no execution settings when none is set", async () => {
    const nothing = {
      execution: { retryCount: Number.NaN },
      expectations: { is_terminal_on_failure: true },
    };
    expect(await exportedAction(nothing)).toEqual(PLAIN_ACTION);
    expect(await exportedAction({})).not.toHaveProperty("execution");
  });
});

describe("ConfigExporter: settings stored under other names", () => {
  it.each([
    ["MOUSE_DOWN", { button: "right" }, { mouseButton: "RIGHT" }],
    ["MOUSE_UP", { button: "middle" }, { mouseButton: "MIDDLE" }],
    ["SCROLL", { amount: 7 }, { clicks: 7 }],
    ["MOUSE_MOVE", { duration: 90 }, { moveDuration: 90 }],
    ["CLICK", { hold_duration: 250 }, { pressDuration: 250 }],
    ["KEY_PRESS", { key: "{CTRL+A}" }, { keys: ["a"], modifiers: ["ctrl"] }],
    [
      "VANISH",
      { target: { type: "image", imageId: "i" } },
      { target: { type: "image", imageIds: ["i"] } },
    ],
    [
      "DRAG",
      { from: "Last Find Result", to: "i", drag_duration: 20 },
      {
        source: { type: "lastFindResult" },
        destination: { type: "image", imageIds: ["i"] },
        dragDuration: 20,
      },
    ],
    [
      "TYPE",
      {
        text: "",
        textSource: "stateString",
        selectedState: "s",
        selectedStateStrings: ["t"],
      },
      { textSource: { stateId: "s", stringIds: ["t"], useAll: false } },
    ],
    ["TYPE", { text: " " }, { text: " " }],
  ])(
    "exports %s %j as the library reads it",
    async (type, config, expected) => {
      expect((await exportedAction({ type, config })).config).toEqual(expected);
    }
  );

  it("names the images of the state that a click is aimed at", async () => {
    const state = {
      id: "s",
      name: "Home",
      stateImages: [
        { id: "i", name: "I", patterns: [] },
        { id: "j", name: "J", patterns: [] },
      ],
      position: { x: 0, y: 0 },
    } as unknown as State;
    const config = { target: "StateImage", stateId: "s" };
    expect((await exportedAction({ config }, [state])).config).toEqual({
      target: { type: "stateImage", stateId: "s", imageIds: ["i", "j"] },
    });
  });

  it("reports an image that a target names and the project lacks", async () => {
    const exporter = new ConfigExporter();
    const action = {
      ...PLAIN_ACTION,
      type: "VANISH",
      config: { target: { type: "image", imageIds: ["gone"] } },
    };
    const workflow = {
      id: "w",
      name: "W",
      version: "1.0.0",
      format: "graph",
      actions: [action],
      connections: {},
    } as unknown as Workflow;
    const config = await exporter.exportConfiguration(
      [],
      [workflow],
      [],
      [],
      []
    );
    expect(exporter.validateConfiguration(config).errors).toContain(
      "Workflow W: Action VANISH references non-existent image ID: gone"
    );
  });
});

describe("withRetryCount", () => {
  const saved = {
    execution: { timeout: 10, retryCount: 1 },
    expectations: {
      max_retries: 3,
      retry_delay_ms: 500,
      is_terminal_on_failure: true,
    },
    retryCount: 4,
  };

  it("clears the count in every place, and keeps the other settings", () => {
    const cleared = withRetryCount(saved, undefined);
    expect(getRetryCount(cleared)).toBeUndefined();
    expect(cleared).toEqual({
      execution: { timeout: 10 },
      expectations: { is_terminal_on_failure: true },
    });
  });

  it("moves a count from the old place", () => {
    const { expectations } = saved;
    expect(getRetryCount({ expectations })).toBe(3);
    expect(withRetryCount({ expectations }, 5)).toEqual({
      execution: { retryCount: 5 },
      expectations: { is_terminal_on_failure: true },
    });
  });
});

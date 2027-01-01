import { describe, it, expect } from "vitest";
import { ConfigExporter } from "./config-exporter";
import type { Workflow } from "@/lib/action-schema/action-types";

type Config = Record<string, unknown>;

async function exportedAction(action: Config): Promise<Config> {
  const workflow = {
    id: "w",
    name: "W",
    version: "1.0.0",
    format: "graph",
    actions: [{ id: "a", position: [0, 0], ...action }],
    connections: {},
  } as unknown as Workflow;
  const exported = await new ConfigExporter().exportConfiguration(
    [],
    [workflow],
    [],
    [],
    []
  );
  return exported.workflows[0]!.actions[0]! as unknown as Config;
}

async function exportedConfig(type: string, config: Config): Promise<Config> {
  return (await exportedAction({ type, config })).config as Config;
}

const target = { type: "image", imageIds: ["i"] };

describe("ConfigExporter: a find's own search options", () => {
  it("exports the duration and similarity where the library reads them", async () => {
    const searchOptions = { timeout: 4500, similarity: 0.9 };
    expect(await exportedConfig("FIND", { target, searchOptions })).toEqual({
      target,
      searchOptions,
    });
  });

  it("moves the flat fields of an old FIND, and does not change the project", async () => {
    const saved = Object.freeze({ target, timeout: 2000, similarity: 0.8 });
    expect(await exportedConfig("FIND", saved)).toEqual({
      target,
      searchOptions: { timeout: 2000, similarity: 0.8 },
    });
    expect(saved).toEqual({ target, timeout: 2000, similarity: 0.8 });
  });

  it("keeps an option that is already set over the old flat field", async () => {
    expect(
      await exportedConfig("FIND", {
        target,
        timeout: 2000,
        searchOptions: { timeout: 0, polling: { interval: 100 } },
      })
    ).toEqual({
      target,
      searchOptions: { timeout: 0, polling: { interval: 100 } },
    });
  });

  it("reads a flat number saved as text, and keeps a text option as it is", async () => {
    expect(await exportedConfig("FIND", { target, timeout: "3000" })).toEqual({
      target,
      searchOptions: { timeout: 3000 },
    });
    const searchOptions = { timeout: "3000" };
    expect(
      await exportedConfig("FIND", { target, timeout: 2000, searchOptions })
    ).toEqual({ target, searchOptions });
  });

  it("moves only a duration the library accepts", async () => {
    for (const [flat, moved] of [
      [2000.5, 2001],
      [-5, 0],
    ]) {
      expect(await exportedConfig("FIND", { target, timeout: flat })).toEqual({
        target,
        searchOptions: { timeout: moved },
      });
    }
  });

  it("drops an empty flat field without adding searchOptions", async () => {
    const config = await exportedConfig("FIND", { target, timeout: null });
    expect(config).toEqual({ target });
    expect(config).not.toHaveProperty("searchOptions");
  });

  it("moves the similarity of a FIND_STATE", async () => {
    expect(
      await exportedConfig("FIND_STATE", { stateIds: ["s"], similarity: 0.7 })
    ).toEqual({ stateIds: ["s"], searchOptions: { similarity: 0.7 } });
  });

  it("leaves the timeout of an action that is not a find", async () => {
    const config = { command: "ls", timeout: 30 };
    expect(await exportedConfig("SHELL", config)).toEqual(config);
  });
});

describe("ConfigExporter: an action's pauses and retries", () => {
  const click = { type: "CLICK", config: {} };

  it("exports the pauses and the other base settings", async () => {
    const base = {
      pauseBeforeBegin: 500,
      pauseAfterEnd: 0,
      illustrate: "NO",
      loggingOptions: { successMessage: "clicked" },
    };
    expect((await exportedAction({ ...click, base })).base).toEqual(base);
  });

  it("exports everything that execution holds", async () => {
    const execution = {
      timeout: 4000,
      retryCount: 2,
      continueOnError: false,
      repetition: { count: 3, pauseBetween: 100, stopOnSuccess: true },
    };
    const action = await exportedAction({ ...click, execution });
    expect(action.execution).toEqual(execution);
  });

  it("exports flat settings in execution only", async () => {
    const flat = { timeout: 1000, retryCount: 3, continueOnError: true };
    const action = await exportedAction({ ...click, ...flat });
    expect(action).toEqual({
      id: "a",
      position: [0, 0],
      ...click,
      execution: flat,
    });
  });

  it("lets a value in execution win over a flat one", async () => {
    const action = await exportedAction({
      ...click,
      timeout: 1000,
      retryCount: 3,
      continueOnError: true,
      execution: { timeout: null, retryCount: 0, continueOnError: false },
    });
    expect(action.execution).toEqual({
      timeout: 1000,
      retryCount: 0,
      continueOnError: false,
    });
  });

  it("exports the retry count an older project holds in expectations", async () => {
    const expectations = { max_retries: 3, retry_delay_ms: 500 };
    const action = await exportedAction({ ...click, expectations });
    expect(action.execution).toEqual({ retryCount: 3 });
  });

  it("writes only whole numbers, which the library accepts", async () => {
    const action = await exportedAction({
      ...click,
      base: { pauseBeforeBegin: 10.5, pauseAfterEnd: Number.NaN },
      execution: {
        timeout: Number.POSITIVE_INFINITY,
        retryCount: "2",
        repetition: { count: 1.4, pauseBetween: -5 },
      },
    });
    expect(action.base).toEqual({ pauseBeforeBegin: 11 });
    expect(action.base).not.toHaveProperty("pauseAfterEnd");
    expect(action.execution).toEqual({
      retryCount: 2,
      repetition: { count: 1, pauseBetween: 0 },
    });
    expect(action.execution).not.toHaveProperty("timeout");
  });

  it("writes neither field for an action without a value for it", async () => {
    for (const settings of [
      {},
      { base: {}, execution: {} },
      { base: null, execution: null, retryCount: null },
      {
        base: { pauseBeforeBegin: Number.NaN },
        execution: { retryCount: "", repetition: { count: null } },
      },
    ]) {
      const action = await exportedAction({ ...click, ...settings });
      expect(Object.keys(action).sort()).toEqual([
        "config",
        "id",
        "position",
        "type",
      ]);
    }
  });

  it("does not change the project", async () => {
    const saved = Object.freeze({
      ...click,
      retryCount: 1,
      base: Object.freeze({ pauseBeforeBegin: 1.5 }),
      execution: Object.freeze({ repetition: Object.freeze({ count: 2.5 }) }),
    });
    await exportedAction(saved);
    expect(saved.base.pauseBeforeBegin).toBe(1.5);
    expect(saved.execution.repetition.count).toBe(2.5);
  });
});

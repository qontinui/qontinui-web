import { describe, it, expect } from "vitest";
import { ConfigExporter } from "./config-exporter";
import type { Workflow } from "@/lib/action-schema/action-types";

type Config = Record<string, unknown>;

async function exportedConfig(type: string, config: Config): Promise<Config> {
  const workflow = {
    id: "w",
    name: "W",
    version: "1.0.0",
    format: "graph",
    actions: [{ id: "a", type, config, position: [0, 0] }],
    connections: {},
  } as unknown as Workflow;
  const exported = await new ConfigExporter().exportConfiguration(
    [],
    [workflow],
    [],
    [],
    []
  );
  return exported.workflows[0]!.actions[0]!.config as Config;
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

describe("ConfigExporter: how often a called workflow repeats", () => {
  const repetition = { enabled: true, maxRepeats: 3, delay: 500 };
  const both = { repetition, workflowRepetition: repetition };

  it("exports the form's fields under the format's name and the old one", async () => {
    expect(
      await exportedConfig("RUN_WORKFLOW", {
        workflowId: "w2",
        enableRepeat: true,
        maxRepeats: 3,
        repeatDelay: 500,
      })
    ).toEqual({ workflowId: "w2", ...both });
  });

  it.each(["repetition", "workflowRepetition"])(
    "exports a stored %s under both names",
    async (name) => {
      expect(
        await exportedConfig("RUN_WORKFLOW", {
          workflowId: "w2",
          [name]: repetition,
        })
      ).toEqual({ workflowId: "w2", ...both });
    }
  );

  it("completes a stored setting with the library's defaults", async () => {
    const complete = { enabled: true, maxRepeats: 10 };
    expect(
      await exportedConfig("RUN_WORKFLOW", {
        workflowId: "w2",
        workflowRepetition: { enabled: true },
      })
    ).toEqual({
      workflowId: "w2",
      repetition: complete,
      workflowRepetition: complete,
    });
  });

  it("lets the form's fields win over a stored setting", async () => {
    const exported = await exportedConfig("RUN_WORKFLOW", {
      workflowId: "w2",
      enableRepeat: true,
      maxRepeats: 3,
      repeatDelay: 500,
      workflowRepetition: { enabled: true, maxRepeats: 9 },
    });
    expect(exported).toEqual({ workflowId: "w2", ...both });
  });

  it("adds neither name to a call that does not repeat", async () => {
    expect(
      await exportedConfig("RUN_WORKFLOW", {
        workflowId: "w2",
        enableRepeat: false,
      })
    ).toEqual({ workflowId: "w2" });
  });
});

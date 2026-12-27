import { describe, expect, it } from "vitest";
import { isLinearWorkflow } from "@/components/automation-builder/types";
import { cleanWorkflowConnections } from "@/services/project-optimization/reference-cleaner";
import { workflowFileManager } from "@/services/workflow-file-manager";
import type { Workflow } from "./action-schema";
import { validateWorkflow } from "./action-schema/workflow-validation";
import { ConfigExporter } from "./config-exporter";
import type { QontinuiConfig } from "./export-schema";

const to = (action: string) => [{ action, type: "main" as const, index: 0 }];

const IF = { type: "IF" };
const SWITCH = { type: "SWITCH", config: { cases: [{}, {}] } };
const WAIT = { type: "WAIT" };

function workflowWith(
  first: { type: string; config?: unknown },
  connections: unknown,
  metadata: Record<string, unknown> = { viewMode: "sequential" }
): Workflow {
  const actions = [first, WAIT, WAIT].map((action, i) => ({
    config: {},
    position: [0, i],
    ...action,
    id: `a${i}`,
  }));
  return {
    id: "w1",
    name: "W",
    version: "1.0.0",
    format: "graph",
    actions,
    connections,
    metadata,
  } as unknown as Workflow;
}

function exported(workflow: Workflow): Promise<QontinuiConfig> {
  return new ConfigExporter().exportConfiguration([], [workflow], [], [], []);
}

async function exportedConnections(workflow: Workflow) {
  return (await exported(workflow)).workflows[0]!.connections;
}

describe("the branches of an exported workflow", () => {
  it.each([
    ["the True branch", IF, [to("a1")], [to("a1"), []]],
    ["the False branch", IF, [[], to("a2")], [[], to("a2")]],
    ["the first case", SWITCH, [to("a1")], [to("a1"), [], []]],
    ["the default", SWITCH, [[], [], to("a2")], [[], [], to("a2")]],
    ["a SWITCH without cases", { type: "SWITCH" }, [to("a1")], [to("a1"), []]],
  ])(
    "has a list for each when only %s is connected",
    async (_, first, main, expected) => {
      const connections = await exportedConnections(
        workflowWith(first, { a0: { main } })
      );
      expect(connections.a0).toEqual({ main: expected });
      expect(connections.a1).toEqual({ main: [] });
    }
  );

  it("has them too when the workflow does not say how it was drawn", async () => {
    const connections = await exportedConnections(
      workflowWith(IF, { a0: { main: [to("a1")], error: [to("a2")] } }, {})
    );
    expect(connections.a0).toEqual({
      main: [to("a1"), []],
      error: [to("a2")],
    });
  });

  it("leaves the single list of an action that does not branch", async () => {
    const connections = await exportedConnections(
      workflowWith(WAIT, { a0: { main: [to("a2")] } })
    );
    expect(connections.a0).toEqual({ main: [to("a2")] });
  });

  it("writes a list of actions as a chain that no branch owns", async () => {
    const connections = await exportedConnections(workflowWith(IF, {}));
    expect(connections.a0).toEqual({ main: [to("a1")] });
  });

  it("does not change the workflow it exports", async () => {
    const workflow = workflowWith(IF, { a0: { main: [to("a1")] } });
    await exported(workflow);
    expect(workflow.connections).toEqual({ a0: { main: [to("a1")] } });
  });
});

describe("a list of actions with an IF", () => {
  it.each(["IF", "LOOP", "WAIT"])(
    "stays a list when an old sequential file with %s is loaded",
    async (type) => {
      const result = await workflowFileManager.loadWorkflowFromString(
        JSON.stringify({
          id: "w1",
          name: "Old",
          version: "0.9.0",
          format: "sequential",
          actions: [type, "WAIT", "WAIT"].map((type, i) => ({
            id: `a${i}`,
            type,
            config: {},
          })),
        })
      );
      expect(result.errors).toEqual([]);
      expect(result.success).toBe(true);
      expect(isLinearWorkflow(result.workflow!)).toBe(true);
      expect(await exportedConnections(result.workflow!)).toEqual({
        a0: { main: [to("a1")] },
        a1: { main: [to("a2")] },
        a2: { main: [] },
      });
    }
  );

  it("cannot leave an action of a graph unconnected", () => {
    const { errors } = validateWorkflow(
      workflowWith(IF, {}, { viewMode: "graph" })
    );
    expect(errors.map((error) => error.type)).toContain("orphaned_action");
  });
});

describe("cleaning up references", () => {
  it("does not move the False branch to True", () => {
    const { workflow } = cleanWorkflowConnections(
      workflowWith(IF, { a0: { main: [to("gone"), to("a2")] } })
    );
    expect(workflow.connections.a0).toEqual({ main: [[], to("a2")] });
  });

  it("does not move it when a loaded file is repaired", async () => {
    const result = await workflowFileManager.loadWorkflowFromString(
      JSON.stringify(
        workflowWith(IF, {
          a0: { main: [[], to("a1")] },
          a1: { main: [to("a2")] },
          gone: { main: [to("a1")] },
        })
      )
    );
    expect(result.workflow!.connections.a0).toEqual({ main: [[], to("a1")] });
    expect(result.workflow!.connections).not.toHaveProperty("gone");
  });
});

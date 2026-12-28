import { beforeEach, describe, expect, it } from "vitest";
import type { Workflow } from "../lib/action-schema/action-types";
import { workflowSnapshots } from "./workflow-snapshots";

const workflow = {
  id: "w",
  name: "Login",
  version: "1.0.0",
  format: "graph",
  actions: [
    {
      id: "loop",
      type: "LOOP",
      config: { loopType: "FOR", iterations: 2, actions: ["click"] },
      position: [0, 0],
    },
    { id: "click", type: "CLICK", config: {}, position: [0, 100] },
  ],
  connections: { loop: { main: [[]] } },
} as unknown as Workflow;

describe("workflow snapshots", () => {
  beforeEach(() => localStorage.clear());

  it("keeps the IDs of the workflow and its actions", () => {
    const snapshot = workflowSnapshots.createSnapshot(workflow, "before");

    expect(snapshot.workflow).toEqual(workflow);
    expect(workflowSnapshots.restoreSnapshot(snapshot.id)).toEqual(workflow);
  });

  it("is not changed by an edit of the restored workflow", () => {
    const { id } = workflowSnapshots.createSnapshot(workflow, "before");
    workflowSnapshots.restoreSnapshot(id)!.actions.pop();

    expect(workflowSnapshots.restoreSnapshot(id)).toEqual(workflow);
  });

  it("makes another workflow with actions of its own", () => {
    const { id } = workflowSnapshots.createSnapshot(workflow, "before");
    const copy = workflowSnapshots.createWorkflowFromSnapshot(id, "Copy")!;

    expect(copy.name).toBe("Copy");
    expect(copy.id).not.toBe("w");
    expect(copy.actions[0]!.config).toMatchObject({
      actions: [copy.actions[1]!.id],
    });
    expect(copy.actions[1]!.id).not.toBe("click");
  });
});

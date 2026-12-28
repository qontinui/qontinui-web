import { describe, expect, it } from "vitest";
import { validateProject } from "./project-validator";
import { validateWorkflow } from "@/stores/canvas-validation";
import type { Workflow } from "./action-schema/action-types";

function drag(config: Record<string, unknown>) {
  return {
    id: "w",
    name: "W",
    version: "1.0.0",
    format: "graph",
    actions: [{ id: "a", type: "DRAG", config, position: [0, 0] }],
    connections: {},
  } as unknown as Workflow;
}

function messages(workflow: Workflow) {
  const project = validateProject({
    workflows: [workflow],
    states: [],
    images: [{ id: "i", name: "Logo.png" }],
  } as unknown as Parameters<typeof validateProject>[0]);
  return [
    ...project.issues.filter((issue) => issue.severity === "error"),
    ...validateWorkflow(workflow).errors,
  ].map((issue) => issue.message);
}

describe("the check of a drag", () => {
  it("accepts one saved under old names", () => {
    expect(messages(drag({ from: "Last Find Result", to: "i" }))).toEqual([]);
  });

  it("reports one without an end in both checks", () => {
    const found = messages(drag({ from: "Last Find Result", to: null }));
    expect(found).toHaveLength(2);
    expect(found.join()).toMatch(/destination location.*destination location/);
  });
});

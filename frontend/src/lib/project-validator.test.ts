import { describe, expect, it } from "vitest";
import { validateProject } from "./project-validator";
import { validateWorkflow } from "@/stores/canvas-validation";
import type { Workflow } from "./action-schema/action-types";

function drag(config: Record<string, unknown>) {
  return workflowWith("DRAG", config);
}

function workflowWith(type: string, config: Record<string, unknown>) {
  return {
    id: "w",
    name: "W",
    version: "1.0.0",
    format: "graph",
    actions: [{ id: "a", type, config, position: [0, 0] }],
    connections: {},
  } as unknown as Workflow;
}

function messages(workflow: Workflow, states: object[] = []) {
  const project = validateProject({
    workflows: [workflow],
    states,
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

describe("the check of an action on any image of a state", () => {
  const click = workflowWith("CLICK", { target: "StateImage", stateId: "s" });

  it("accepts a state with images", () => {
    const state = { id: "s", name: "S", stateImages: [{ id: "si" }] };
    const target = { type: "stateImage", stateId: "s", imageIds: [] };
    const both = drag({ source: target, destination: target });
    const about = (workflow: Workflow) =>
      messages(workflow, [state]).filter((text) => !text.includes("monitors"));
    expect(about(click)).toEqual([]);
    expect(about(both)).toEqual([]);
  });

  it("reports a state that was deleted", () => {
    expect(messages(click)).toEqual([
      'Action "Click" looks for any image of a state that no longer exists',
    ]);
  });

  it("reports an image target without images that also names a state", () => {
    const target = { type: "image", stateId: "s", imageIds: [] };
    const found = [
      validateWorkflow(workflowWith("CLICK", { target })),
      validateWorkflow(drag({ source: target, destination: target })),
    ].map((result) => result.errors.length);
    expect(found).toEqual([1, 2]);
  });

  it("reports a state without images", () => {
    expect(messages(click, [{ id: "s", name: "S", stateImages: [] }])).toEqual([
      'Action "Click" looks for any image of a state that has no images',
    ]);
  });
});

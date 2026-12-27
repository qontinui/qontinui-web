/** The caps a new workflow and stage start with, and turning stages off. */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type { ReactNode } from "react";
import type { UnifiedWorkflow } from "@/types/unified-workflow";
import {
  useWorkflowBuilder,
  WorkflowBuilderProvider,
} from "./WorkflowBuilderContext";

vi.mock("@/services/service-factory", () => ({
  httpClient: { fetch: vi.fn() },
}));

const WORKFLOW: Partial<UnifiedWorkflow> = {
  id: "w",
  name: "w",
  setupSteps: [],
  verificationSteps: [],
  agenticSteps: [],
  completionSteps: [],
};

function renderBuilder(initialWorkflow?: Partial<UnifiedWorkflow>) {
  return renderHook(() => useWorkflowBuilder(), {
    wrapper: ({ children }: { children: ReactNode }) => (
      <WorkflowBuilderProvider
        initialWorkflow={initialWorkflow as UnifiedWorkflow | undefined}
      >
        {children}
      </WorkflowBuilderProvider>
    ),
  }).result;
}

describe("WorkflowBuilderProvider", () => {
  beforeEach(() => localStorage.clear());

  it("caps a new workflow at 10 iterations", () => {
    expect(renderBuilder().current.state.workflow.maxIterations).toBe(10);
  });

  it("leaves a stage uncapped when the workflow has no cap", () => {
    const builder = renderBuilder(WORKFLOW);
    act(() => builder.current.addStage("s"));
    const stages = builder.current.state.workflow.stages ?? [];
    expect(stages.map((stage) => stage.maxIterations)).toEqual([undefined]);
  });

  it.each([7, null])("gives a stage the workflow's cap of %s", (cap) => {
    const builder = renderBuilder({ ...WORKFLOW, maxIterations: cap });
    act(() => builder.current.addStage("s"));
    const stages = builder.current.state.workflow.stages ?? [];
    expect(stages.map((stage) => stage.maxIterations)).toEqual([cap]);
  });

  it("sends an empty list of stages after they are turned off", () => {
    const builder = renderBuilder(WORKFLOW);
    act(() => builder.current.addStage("s"));
    act(() => builder.current.disableStages());
    const sent = JSON.parse(JSON.stringify(builder.current.state.workflow));
    expect(sent.stages).toEqual([]);
  });
});

import { describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useBuilderState } from "./useBuilderState";
import type { Workflow } from "@/lib/action-schema/action-types";

const automation = vi.hoisted(() => ({
  addWorkflow: vi.fn(),
  updateWorkflow: vi.fn(),
  states: [],
  workflows: [],
  transitions: [],
  images: [],
  projectId: null,
}));

vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => automation,
}));
vi.mock("next/navigation", () => ({
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/contexts/active-runner-context", () => ({
  useDispatchRunnerTarget: () => ({ target: null, refusal: null }),
}));
vi.mock("@/lib/runner-client", () => ({ createRunnerClient: () => ({}) }));
vi.mock("./useProjectSharing", () => ({ useProjectSharing: () => ({}) }));
vi.mock("../index", () => ({
  isLinearWorkflow: () => true,
  useItemManagement: () => ({}),
  useModeDetection: () => ({ handleItemSelection: () => true }),
  useFormatConversion: () => ({}),
}));

describe("useBuilderState", () => {
  it("duplicates a workflow with actions of its own", () => {
    const original = {
      id: "w",
      name: "Login",
      version: "1.0.0",
      format: "graph",
      actions: [
        { id: "if", type: "IF", config: { thenActions: ["b"] } },
        { id: "b", type: "TYPE", config: { text: "x" } },
      ],
      connections: {
        if: { main: [[{ action: "b", type: "main", index: 0 }]] },
      },
      metadata: { viewMode: "sequential", created: "2020-01-01T00:00:00Z" },
    } as unknown as Workflow;
    const { result } = renderHook(() => useBuilderState());

    act(() => result.current.handleSelectItem(original));
    act(() => result.current.handleDuplicateItem());

    const copy = automation.addWorkflow.mock.calls[0]![0] as Workflow;
    const [first, second] = copy.actions.map((action) => action.id);
    expect(new Set(["w", "if", "b", copy.id, first, second]).size).toBe(6);
    expect(copy.name).toBe("Login (Copy)");
    expect(copy.metadata?.viewMode).toBe("sequential");
    expect(copy.metadata?.created).not.toBe("2020-01-01T00:00:00Z");
    expect(copy.actions[0]!.config).toEqual({ thenActions: [second] });
    expect(copy.connections).toEqual({
      [first!]: { main: [[{ action: second, type: "main", index: 0 }]] },
    });
  });
});

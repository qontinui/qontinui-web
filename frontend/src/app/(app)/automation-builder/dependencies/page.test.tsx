import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";
import { createAction, type Workflow } from "@/lib/action-schema/action-types";
import { workflowDependencyAnalyzer } from "@/services/workflow-dependency-analyzer";
import { useDependenciesStore } from "@/stores/page-state/dependencies-store";
import DependenciesPage from "./page";

const { getPageState, automation } = vi.hoisted(() => ({
  getPageState: vi.fn(),
  automation: { projectName: "project", workflows: [] as unknown[] },
}));

vi.mock("@/stores/page-state/page-state-db", () => ({
  makePageKey: (...parts: string[]) => parts.join("/"),
  pageStateDB: { getPageState, savePageState: vi.fn(async () => {}) },
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { id: "user" } }),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => automation,
}));
vi.mock("@/components/require-project", () => ({
  RequireProject: ({ children }: { children: React.ReactNode }) => children,
}));
// The graph needs a layout, which jsdom does not have.
vi.mock("./_components/DependencyGraph", () => ({
  DependencyGraph: () => null,
}));

function workflow(id: string, runs: string[] = []): Workflow {
  return {
    id,
    name: `Workflow ${id}`,
    version: "1.0.0",
    format: "graph",
    actions: runs.map((workflowId, i) =>
      createAction("RUN_WORKFLOW", { workflowId }, [0, i * 100], {
        id: `${id}-${i}`,
      })
    ),
    connections: {},
  };
}

async function openPage(storedTab?: string) {
  getPageState.mockResolvedValue(
    storedTab ? { state: { activeTab: storedTab } } : null
  );
  render(<DependenciesPage />);
  // Until then a press is undone by the stored tab.
  await waitFor(() =>
    expect(useDependenciesStore.getState().isHydrated).toBe(true)
  );
}

describe("DependenciesPage", () => {
  beforeEach(() => {
    useDependenciesStore.getState().reset();
    workflowDependencyAnalyzer.invalidateCache();
    // Two workflows run "shared", which makes it the critical one.
    automation.workflows = [
      workflow("shared"),
      workflow("first", ["shared"]),
      workflow("second", ["shared"]),
    ];
  });

  it("opens with its overview", async () => {
    await openPage();
    expect(await screen.findByText("Total Workflows")).toBeInTheDocument();
  });

  it("opens with its overview when the browser has stored a tab that does not exist", async () => {
    await openPage("workflows");
    expect(await screen.findByText("Total Workflows")).toBeInTheDocument();
  });

  it("shows the critical workflows on a press on Critical", async () => {
    await openPage("unused");
    fireEvent.mouseDown(await screen.findByRole("tab", { name: "Critical" }));
    expect(await screen.findByText("1 critical workflow")).toBeInTheDocument();
    expect(screen.getByText("Workflow shared")).toBeInTheDocument();
  });
});

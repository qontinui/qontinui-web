import { expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { GraphEditor } from "./GraphEditor";
import type { Workflow } from "@/lib/action-schema/action-types";

vi.mock("@/components/workflow-canvas", () => ({
  WorkflowCanvas: () => <p>the canvas</p>,
}));
vi.mock("@/components/workflow-canvas/NodePalette", () => ({
  NodePalette: ({ onNodeAdd }: { onNodeAdd: (type: string) => void }) => (
    <button onClick={() => onNodeAdd("CLICK")}>Click</button>
  ),
}));

it("keeps the palette out of the canvas's way on a narrow screen", async () => {
  const user = userEvent.setup();
  const onAddNode = vi.fn();
  render(
    <GraphEditor
      workflow={
        { id: "w", actions: [], connections: {} } as unknown as Workflow
      }
      selectedNode={null}
      onSelectNode={() => {}}
      onUpdateWorkflow={() => {}}
      onAddNode={onAddNode}
    />
  );
  const palette = screen.getByTestId("graph-node-palette");
  expect(palette).toHaveClass("hidden", "lg:block", "lg:static");

  const toggle = screen.getByRole("button", { name: "Add action" });
  expect(toggle.parentElement).toHaveClass("lg:hidden");
  await user.click(toggle);
  expect(palette).not.toHaveClass("hidden");

  await user.click(screen.getByRole("button", { name: "Click" }));
  expect(onAddNode).toHaveBeenCalledWith("CLICK");
  expect(palette).toHaveClass("hidden");
});

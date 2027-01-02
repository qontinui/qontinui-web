/**
 * A canvas edit keeps the whole workflow: the canvas only says where the nodes
 * are and which lines join them. Everything else is the open workflow's own.
 */

import { act, fireEvent, render } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Workflow } from "@/lib/action-schema/action-types";
import { canvasNode, moveNode, settle, stubCanvasLayout } from "@/test/canvas";
import { fullConnection, fullWorkflow } from "./full-workflow.fixture";
import { WorkflowCanvas } from "./WorkflowCanvas";

beforeEach(stubCanvasLayout);
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function open(workflow: Workflow) {
  const onWorkflowChange = vi.fn<(workflow: Workflow) => void>();
  const { container } = render(
    <WorkflowCanvas workflow={workflow} onWorkflowChange={onWorkflowChange} />
  );
  return { container, saved: () => onWorkflowChange.mock.lastCall?.[0] };
}

async function deleteLine(edgeId: string) {
  act(() => {
    window.dispatchEvent(
      new CustomEvent("delete-edge", { detail: { edgeId } })
    );
  });
  await settle();
}

describe("a canvas edit", () => {
  it("keeps every member of the workflow when a node is moved", async () => {
    const { container, saved } = open(fullWorkflow);

    await moveNode(container, "b");

    const { actions, connections: _connections, ...rest } = saved()!;
    const { actions: before, connections: _own, ...expected } = fullWorkflow;
    expect(rest).toEqual(expected);
    expect(actions.map((a) => a.position)).toEqual([
      [100, 100],
      [420, 100],
      [700, 100],
    ]);
    expect(actions.map((a) => ({ ...a, position: null }))).toEqual(
      before.map((a) => ({ ...a, position: null }))
    );
  });

  it("keeps every member of every connection when a node is moved", async () => {
    const { container, saved } = open(fullWorkflow);

    await moveNode(container, "b");

    expect(saved()?.connections).toEqual(fullWorkflow.connections);
  });

  it("drops only the deleted line", async () => {
    const { saved } = open(fullWorkflow);

    await deleteLine("b-main-0-c-0");

    expect(saved()).toEqual({
      ...fullWorkflow,
      connections: { a: fullWorkflow.connections.a },
    });
  });

  it("keeps the words of the other one when one of two equal lines is deleted", async () => {
    const twice: Workflow = {
      ...fullWorkflow,
      connections: {
        a: { main: [[fullConnection("b", "one"), fullConnection("b", "two")]] },
      },
    };
    const { saved } = open(twice);

    await deleteLine("a-main-0-b-0");

    expect(saved()?.connections).toEqual({
      a: { main: [[fullConnection("b", "two")]] },
    });
  });

  it("drops a deleted node with its lines, and nothing else", async () => {
    const { container, saved } = open(fullWorkflow);

    fireEvent.click(canvasNode(container, "b")!);
    for (const type of ["keyDown", "keyUp"] as const) {
      await act(async () => {
        fireEvent[type](document.body, { key: "Delete", code: "Delete" });
      });
    }
    await settle();

    expect(saved()).toEqual({
      ...fullWorkflow,
      actions: fullWorkflow.actions.filter((a) => a.id !== "b"),
      connections: {
        a: {
          main: [[fullConnection("c", "second")]],
          error: fullWorkflow.connections.a!.error,
        },
      },
    });
  });
});

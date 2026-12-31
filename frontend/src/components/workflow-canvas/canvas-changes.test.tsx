/** The canvas shows the workflow of the project, and changes only what the user
 *  did to it. */

import { act, render } from "@testing-library/react";
import type { Edge, Node, ReactFlowProps } from "@xyflow/react";
import { expect, it, vi } from "vitest";
import type { Workflow } from "@/lib/action-schema/action-types";

let flow: ReactFlowProps;
vi.mock("@xyflow/react", async (original) => ({
  ...(await original<object>()),
  ReactFlow: (props: ReactFlowProps) => {
    flow = props;
    return null;
  },
}));

import { WorkflowCanvas } from "./WorkflowCanvas";

const action = (id: string, text = "old") =>
  ({
    id,
    type: "CLICK",
    name: id,
    config: { text },
    position: [0, 0],
  }) as never;

const base: Workflow = {
  id: "w",
  name: "w",
  version: "2.0.0",
  format: "graph",
  category: "Testing",
  description: "kept",
  actions: [action("a"), action("b"), action("c")],
  connections: {
    a: {
      main: [[{ action: "b", type: "main", index: 0, label: "kept" }]],
      error: [[{ action: "c", type: "error", index: 0 }]],
    },
  },
};

function open(workflow: Workflow) {
  const changed = vi.fn<(workflow: Workflow) => void>();
  const canvas = (shown: Workflow) => (
    <WorkflowCanvas workflow={shown} onWorkflowChange={changed} />
  );
  const { rerender } = render(canvas(workflow));
  return { changed, show: (next: Workflow) => rerender(canvas(next)) };
}
const configOf = (id: string) =>
  (
    flow.nodes!.find((node: Node) => node.id === id)!.data as {
      action: { config: unknown };
    }
  ).action.config;
const move = (id: string, x: number, dragging = false) =>
  act(() =>
    flow.onNodesChange!([
      { id, type: "position", position: { x, y: 5 }, dragging },
    ])
  );

it("shows an action's new content, and does not save the old one back", () => {
  const { changed, show } = open(base);
  show({ ...base, actions: [action("a", "new"), action("b"), action("c")] });
  expect(configOf("a")).toEqual({ text: "new" });
  move("b", 40);
  expect(changed).toHaveBeenCalledTimes(1);
  const [a, b] = changed.mock.calls[0]![0].actions;
  expect(a!.config).toEqual({ text: "new" });
  expect(b!.position).toEqual([40, 5]);
});

it("keeps every other field of the workflow", () => {
  const { changed } = open(base);
  move("a", 10);
  const { actions: _, ...rest } = changed.mock.calls[0]![0];
  const { actions: __, ...before } = base;
  expect(rest).toEqual(before);
});

it("counts a drag once, when it ends", () => {
  const { changed } = open(base);
  move("a", 10, true);
  move("a", 20, true);
  expect(changed).not.toHaveBeenCalled();
  move("a", 30);
  expect(changed).toHaveBeenCalledTimes(1);
});

it("does not move a node back that is being dragged", () => {
  const { show } = open(base);
  move("a", 10, true);
  show({ ...base, name: "renamed" });
  expect(flow.nodes!.find(({ id }) => id === "a")!.position.x).toBe(10);
});

it("removes a node with its connections, and nothing else", () => {
  const { changed } = open(base);
  act(() => flow.onNodesChange!([{ id: "c", type: "remove" }]));
  const after = changed.mock.calls[0]![0];
  expect(after.actions.map(({ id }) => id)).toEqual(["a", "b"]);
  expect(after.connections).toEqual({ a: { main: base.connections.a!.main } });
});

it("removes one connection", () => {
  const { changed } = open(base);
  const edge = flow.edges!.find(({ target }: Edge) => target === "b")!;
  act(() => flow.onEdgesChange!([{ id: edge.id, type: "remove" }]));
  expect(changed.mock.calls[0]![0].connections).toEqual({
    a: { error: base.connections.a!.error },
  });
});

it("adds a connection beside those with details", () => {
  const { changed } = open(base);
  act(() =>
    flow.onConnect!({
      source: "b",
      sourceHandle: "main-0",
      target: "c",
      targetHandle: null,
    })
  );
  expect(changed.mock.calls[0]![0].connections).toEqual({
    ...base.connections,
    b: { main: [[{ action: "c", type: "main", index: 0 }]] },
  });
});

it("keeps a connection's details when its end moves", () => {
  const { changed } = open({
    ...base,
    connections: { a: { main: base.connections.a!.main } },
  });
  const edge = flow.edges![0]!;
  act(() =>
    flow.onReconnect!(edge, {
      source: "a",
      sourceHandle: "main-0",
      target: "c",
      targetHandle: null,
    })
  );
  expect(changed.mock.calls[0]![0].connections.a!.main).toEqual([
    [{ action: "c", type: "main", index: 0, label: "kept" }],
  ]);
});

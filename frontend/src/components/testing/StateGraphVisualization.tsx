"use client";

import { useMemo } from "react";
import {
  Background,
  BaseEdge,
  Controls,
  EdgeLabelRenderer,
  getBezierPath,
  Handle,
  MarkerType,
  MiniMap,
  Position,
  ReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import dagre from "dagre";

import { cn } from "@/lib/utils";
import { isFailedStep, stepOutcome } from "@/services/test-run-steps";
import type { TransitionResult } from "@/services/testing-service";

type StateNode = Node<{ name: string }, "state">;
type WayEdge = Edge<{ text: string; hasFailed: boolean }, "way">;

/** The size of a state. A long name breaks, and makes its state higher. */
const NODE_WIDTH = 200;
const CHARACTERS_IN_A_LINE = 20;
const heightOf = (name: string) =>
  24 + 24 * Math.ceil(name.length / CHARACTERS_IN_A_LINE);

const PLAIN = "var(--color-text-secondary)";
const RED = "#f87171"; // red-400

/**
 * The states that the steps name, and an arrow for each way between two. Only
 * a step that succeeded or failed is counted, as in the list of states: one
 * that was skipped or only looked for an image led nowhere.
 */
function toGraph(steps: TransitionResult[]): {
  nodes: StateNode[];
  edges: WayEdge[];
} {
  const ids = new Map<string, string>();
  const idOf = (state: string) => {
    const id = ids.get(state) ?? `state-${ids.size + 1}`;
    ids.set(state, id);
    return id;
  };
  // By the ids of both states, so that no name can be read as two.
  const ways = new Map<
    string,
    { from: string; to: string; times: number; failed: number }
  >();
  for (const step of steps) {
    if (!["succeeded", "failed"].includes(stepOutcome(step))) continue;
    const { from_state: from, to_state: to } = step;
    const source = from && idOf(from);
    const target = to && idOf(to);
    if (!source || !target) continue;
    const id = `${source}-${target}`;
    const way = ways.get(id) ?? { from, to, times: 0, failed: 0 };
    way.times++;
    if (isFailedStep(step)) way.failed++;
    ways.set(id, way);
  }

  const layout = new dagre.graphlib.Graph();
  layout.setDefaultEdgeLabel(() => ({}));
  layout.setGraph({ rankdir: "LR", nodesep: 80, ranksep: 180 });
  for (const [name, id] of ids)
    layout.setNode(id, { width: NODE_WIDTH, height: heightOf(name) });
  for (const { from, to } of ways.values())
    if (from !== to) layout.setEdge(idOf(from), idOf(to));
  dagre.layout(layout);

  return {
    nodes: Array.from(ids, ([name, id]) => {
      const { x, y } = layout.node(id);
      const height = heightOf(name);
      return {
        id,
        type: "state",
        position: { x: x - NODE_WIDTH / 2, y: y - height / 2 },
        width: NODE_WIDTH,
        height,
        // Said here, the arrows need not wait until the page is measured.
        handles: [
          { type: "target", position: Position.Left, x: 0, y: height / 2 },
          {
            type: "source",
            position: Position.Right,
            x: NODE_WIDTH,
            y: height / 2,
          },
        ],
        data: { name },
      };
    }),
    edges: Array.from(ways, ([id, { from, to, times, failed }]) => {
      const text = `${times === 1 ? "1 time" : `${times} times`}${failed ? `, ${failed} failed` : ""}`;
      return {
        id,
        type: "way",
        source: idOf(from),
        target: idOf(to),
        ariaLabel: `From ${from} to ${to}: ${text}`,
        data: { text, hasFailed: failed > 0 },
        markerEnd: {
          type: MarkerType.ArrowClosed,
          color: failed ? RED : PLAIN,
        },
      };
    }),
  };
}

function State({ data }: { data: StateNode["data"] }) {
  return (
    <div
      data-testid="graph-state"
      className="flex h-full items-center justify-center rounded-lg border-2 border-border-default bg-surface-raised px-3 text-center text-sm font-medium text-foreground [overflow-wrap:anywhere]"
    >
      <Handle type="target" position={Position.Left} className="opacity-0" />
      {data.name}
      <Handle type="source" position={Position.Right} className="opacity-0" />
    </div>
  );
}

function Way({ source, target, data, markerEnd, ...ends }: EdgeProps<WayEdge>) {
  const { sourceX, sourceY, targetX, targetY } = ends;
  // An arrow back to its own state goes round above it, and one to a state
  // further left goes round below, clear of the arrow that led from there.
  const bend =
    source === target
      ? sourceY - 90
      : targetX < sourceX
        ? Math.max(sourceY, targetY) + 160
        : null;
  const [path, labelX, labelY] =
    bend === null
      ? getBezierPath(ends)
      : [
          `M ${sourceX} ${sourceY} C ${sourceX + 60} ${bend}, ${targetX - 60} ${bend}, ${targetX} ${targetY}`,
          (sourceX + targetX) / 2,
          (sourceY + 6 * bend + targetY) / 8,
        ];
  return (
    <>
      <BaseEdge
        path={path}
        markerEnd={markerEnd}
        style={{ stroke: data?.hasFailed ? RED : PLAIN, strokeWidth: 2 }}
      />
      <EdgeLabelRenderer>
        <span
          className={cn(
            "absolute rounded bg-surface-raised px-1.5 py-0.5 text-xs",
            data?.hasFailed ? "text-red-300" : "text-foreground"
          )}
          style={{
            transform: `translate(-50%, -50%) translate(${labelX}px, ${labelY}px)`,
          }}
        >
          {data?.text}
        </span>
      </EdgeLabelRenderer>
    </>
  );
}

const nodeTypes = { state: State };
const edgeTypes = { way: Way };

/**
 * The states that the steps of one run went through. It is not there when no
 * step recorded a state; the list of states below it says so.
 */
export function StateGraphVisualization({
  steps,
}: {
  steps: TransitionResult[];
}) {
  const { nodes, edges } = useMemo(() => toGraph(steps), [steps]);
  if (nodes.length === 0) return null;

  return (
    <section className="space-y-3">
      <h3 className="font-semibold">States this run went through</h3>
      <div className="h-[600px] w-full">
        <ReactFlow
          // A state that comes while the run is going is fitted into the view.
          key={nodes.length}
          nodes={nodes}
          edges={edges}
          nodeTypes={nodeTypes}
          edgeTypes={edgeTypes}
          nodesDraggable={false}
          nodesConnectable={false}
          fitView
          fitViewOptions={{ maxZoom: 1 }}
          attributionPosition="bottom-left"
          className="rounded-lg bg-surface-canvas"
        >
          <Background color="#333" gap={16} />
          <Controls
            showInteractive={false}
            className="bg-surface-raised border border-border-default"
          />
          <MiniMap className="bg-surface-raised border border-border-default" />
        </ReactFlow>
      </div>
    </section>
  );
}

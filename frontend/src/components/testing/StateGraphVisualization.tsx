"use client";

import { useLayoutEffect, useMemo, useState } from "react";
import {
  Background,
  BaseEdge,
  ControlButton,
  Controls,
  EdgeLabelRenderer,
  Handle,
  MarkerType,
  Position,
  ReactFlow,
  useReactFlow,
  type Edge,
  type EdgeProps,
  type Node,
  type Viewport,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { Maximize } from "lucide-react";

import { cn } from "@/lib/utils";
import { isFailedStep, stepOutcome } from "@/services/test-run-steps";
import type { TransitionResult } from "@/services/testing-service";

import {
  layOutStates,
  linePath,
  scaleIn,
  STATE_WIDTH,
  type PlacedWay,
  type Way,
} from "./state-graph-layout";

type StateNode = Node<{ name: string }, "state">;
type WayEdge = Edge<
  Pick<PlacedWay<RunWay>, "text" | "hasFailed" | "points" | "label">,
  "way"
>;

type RunWay = Way & { hasFailed: boolean };

const PLAIN = "var(--color-text-secondary)";
const RED = "#f87171"; // red-400

/** The box is as high as the graph needs, within these limits. */
const LOWEST = 120;
const HIGHEST = 640;
/** Room round the graph; beside it stand the buttons. */
const MARGIN = { x: 48, y: 16 };
/** A graph of very many states goes beyond the box rather than below this. */
const MIN_ZOOM = 0.1;

/**
 * The states that the steps name, and an arrow for each way between two. Only
 * a step that succeeded or failed is counted, as in the list of states: one
 * that was skipped or only looked for an image led nowhere.
 */
function toGraph(steps: TransitionResult[]): {
  names: string[];
  ways: RunWay[];
} {
  const names = new Set<string>();
  // By both names as JSON, so that no name can be read as two.
  const ways = new Map<
    string,
    { from: string; to: string; times: number; failed: number }
  >();
  for (const step of steps) {
    if (!["succeeded", "failed"].includes(stepOutcome(step))) continue;
    const { from_state: from, to_state: to } = step;
    if (from) names.add(from);
    if (to) names.add(to);
    if (!from || !to) continue;
    const id = JSON.stringify([from, to]);
    const way = ways.get(id) ?? { from, to, times: 0, failed: 0 };
    way.times++;
    if (isFailedStep(step)) way.failed++;
    ways.set(id, way);
  }
  return {
    names: [...names],
    ways: Array.from(ways.values(), ({ from, to, times, failed }) => ({
      from,
      to,
      text: `${times === 1 ? "1 time" : `${times} times`}${failed ? `, ${failed} failed` : ""}`,
      hasFailed: failed > 0,
    })),
  };
}

/** The graph as React Flow takes it, and how it stands in a box of this width. */
function draw(
  { names, ways }: ReturnType<typeof toGraph>,
  width: number
): {
  nodes: StateNode[];
  edges: WayEdge[];
  height: number;
  viewport: Viewport;
} {
  const space = {
    width: Math.max(1, width - 2 * MARGIN.x),
    height: HIGHEST - 2 * MARGIN.y,
  };
  const graph = layOutStates(names, ways, space);
  const zoom = Math.max(MIN_ZOOM, scaleIn(graph, space));
  const height = Math.max(LOWEST, graph.height * zoom + 2 * MARGIN.y);
  const idOf = new Map(
    names.map((name, index) => [name, `state-${index + 1}`])
  );

  return {
    height,
    viewport: {
      x: (width - graph.width * zoom) / 2,
      y: (height - graph.height * zoom) / 2,
      zoom,
    },
    nodes: graph.states.map(({ name, x, y, height }) => ({
      id: idOf.get(name)!,
      type: "state",
      position: { x, y },
      width: STATE_WIDTH,
      height,
      // React Flow draws no arrow without them. Said here, the arrows need
      // not wait until the page is measured.
      handles: [
        { type: "target", position: Position.Left, x: 0, y: height / 2 },
        {
          type: "source",
          position: Position.Right,
          x: STATE_WIDTH,
          y: height / 2,
        },
      ],
      data: { name },
    })),
    edges: graph.ways.map(({ from, to, text, hasFailed, points, label }) => ({
      id: `${idOf.get(from)}-${idOf.get(to)}`,
      type: "way",
      source: idOf.get(from)!,
      target: idOf.get(to)!,
      ariaLabel: `From ${from} to ${to}: ${text}`,
      data: { text, hasFailed, points, label },
      markerEnd: {
        type: MarkerType.ArrowClosed,
        color: hasFailed ? RED : PLAIN,
      },
    })),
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

function WayArrow({ data, markerEnd }: EdgeProps<WayEdge>) {
  if (!data) return null;
  return (
    <>
      <BaseEdge
        path={linePath(data.points)}
        markerEnd={markerEnd}
        style={{ stroke: data.hasFailed ? RED : PLAIN, strokeWidth: 2 }}
      />
      <EdgeLabelRenderer>
        <span
          className={cn(
            "absolute rounded bg-surface-raised px-1.5 py-0.5 text-xs",
            data.hasFailed ? "text-red-300" : "text-foreground"
          )}
          style={{
            transform: `translate(-50%, -50%) translate(${data.label.x}px, ${data.label.y}px)`,
          }}
        >
          {data.text}
        </span>
      </EdgeLabelRenderer>
    </>
  );
}

const nodeTypes = { state: State };
const edgeTypes = { way: WayArrow };

/** Brings back the first view, after the reader has moved or enlarged it. */
function WholeGraphButton({ viewport }: { viewport: Viewport }) {
  const { setViewport } = useReactFlow();
  return (
    <ControlButton
      title="Show the whole graph"
      aria-label="Show the whole graph"
      onClick={() => void setViewport(viewport)}
    >
      <Maximize />
    </ControlButton>
  );
}

/** How wide the box is; `null` until it stands on the page. */
function useWidth() {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => setWidth(box.clientWidth);
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(box);
    return () => observer.disconnect();
  }, [box]);
  return [setBox, width] as const;
}

/**
 * The states that the steps of one run went through. It is not there when no
 * step recorded a state; the list of states below it says so.
 */
export function StateGraphVisualization({
  steps,
}: {
  steps: TransitionResult[];
}) {
  const [boxRef, width] = useWidth();
  const graph = useMemo(() => toGraph(steps), [steps]);
  const drawn = useMemo(
    () => (width === null ? null : draw(graph, width)),
    [graph, width]
  );
  if (graph.names.length === 0) return null;

  return (
    <section className="space-y-3">
      <h3 className="font-semibold">States this run went through</h3>
      <div ref={boxRef} style={{ height: drawn?.height ?? LOWEST }}>
        {drawn && (
          <ReactFlow
            // A graph that has grown, or stands in another width, is fitted
            // into the view again.
            key={JSON.stringify(drawn.viewport)}
            nodes={drawn.nodes}
            edges={drawn.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            nodesDraggable={false}
            nodesConnectable={false}
            defaultViewport={drawn.viewport}
            minZoom={MIN_ZOOM}
            colorMode="dark"
            className="rounded-lg [--xy-background-color:var(--color-surface-canvas)]"
          >
            <Background color="#333" gap={16} />
            <Controls showInteractive={false} showFitView={false}>
              <WholeGraphButton viewport={drawn.viewport} />
            </Controls>
          </ReactFlow>
        )}
      </div>
    </section>
  );
}

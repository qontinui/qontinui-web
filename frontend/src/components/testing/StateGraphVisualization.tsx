"use client";

import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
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
  inSpace,
  layOutStates,
  linePath,
  scaleIn,
  STATE_WIDTH,
  type PlacedWay,
  type StateGraphLayout,
  type Way,
} from "./state-graph-layout";

type StateNode = Node<{ name: string }, "state">;
type WayEdge = Edge<
  Pick<PlacedWay<RunWay>, "text" | "hasFailed" | "points" | "label">,
  "way"
>;
type Layout = StateGraphLayout<RunWay>;

type RunWay = Way & { hasFailed: boolean };

const PLAIN = "var(--color-text-secondary)";
const RED = "#f87171"; // red-400

/** The box is as high as the graph needs, within these limits. */
const LOWEST = 120;
const HIGHEST = 640;
/** Room round the graph; beside it stand the buttons. */
const MARGIN = { x: 48, y: 16 };
/** The names can still be read at this size. A larger graph is cut off. */
const SMALLEST_FIRST_ZOOM = 0.8;
/**
 * The widest scrollbar of a page. One can come and go with the height of the
 * graph, so a width that differs by no more than this must not change it.
 */
const SCROLLBAR = 17;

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

const wordsOf = ({ from, to, text }: RunWay) =>
  `From ${from} to ${to}: ${text}`;

const spaceIn = (width: number) => ({
  width: Math.max(1, width - 2 * MARGIN.x),
  height: HIGHEST - 2 * MARGIN.y,
});

/** How the graph stands in a box of this width. */
function view(graph: Layout, width: number) {
  const whole = scaleIn(graph, spaceIn(width));
  const zoom = Math.max(SMALLEST_FIRST_ZOOM, whole);
  const height = Math.min(
    HIGHEST,
    Math.max(LOWEST, graph.height * zoom + 2 * MARGIN.y)
  );
  const inTheMiddle = (zoom: number): Viewport => ({
    x: (width - graph.width * zoom) / 2,
    y: (height - graph.height * zoom) / 2,
    zoom,
  });
  const first = graph.states[0]!;
  /** In the middle, or as near to the first state as the ends allow. */
  const begin = (box: number, size: number, state: number, margin: number) =>
    size + 2 * margin <= box
      ? (box - size) / 2
      : Math.min(margin, Math.max(box - margin - size, box / 2 - state));

  return {
    height,
    isLargerThanBox: whole < SMALLEST_FIRST_ZOOM,
    whole: inTheMiddle(whole),
    atFirst: {
      x: begin(
        width,
        graph.width * zoom,
        (first.x + STATE_WIDTH / 2) * zoom,
        MARGIN.x
      ),
      y: begin(
        height,
        graph.height * zoom,
        (first.y + first.height / 2) * zoom,
        MARGIN.y
      ),
      zoom,
    },
  };
}

/** The graph as React Flow takes it. */
function draw(graph: Layout): { nodes: StateNode[]; edges: WayEdge[] } {
  const idOf = new Map(
    graph.states.map(({ name }, index) => [name, `state-${index + 1}`])
  );
  return {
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
      // The list below the graph has the words.
      domAttributes: { "aria-hidden": true },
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
          aria-hidden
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

/** Shows everything, after the reader has moved or enlarged the graph. */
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

type Views = Pick<ReturnType<typeof view>, "atFirst" | "whole">;

const isSame = (a: Viewport, b: Viewport) =>
  Math.abs(a.x - b.x) < 0.5 &&
  Math.abs(a.y - b.y) < 0.5 &&
  Math.abs(a.zoom - b.zoom) < 0.001;

/**
 * Fits a graph that has grown, or stands in another width, into the view
 * again. What the reader has moved or enlarged stays where it is.
 */
function KeepInView({ atFirst, whole }: Views) {
  const { getViewport, setViewport } = useReactFlow();
  const before = useRef<Views>({ atFirst, whole });
  useEffect(() => {
    const now = getViewport();
    if (isSame(now, before.current.atFirst)) void setViewport(atFirst);
    else if (isSame(now, before.current.whole)) void setViewport(whole);
    before.current = { atFirst, whole };
  }, [atFirst, whole, getViewport, setViewport]);
  return null;
}

/**
 * How wide the box is; `null` until it stands on the page. It is measured
 * against the width in use, so that small changes add up.
 */
function useWidth() {
  const [box, setBox] = useState<HTMLDivElement | null>(null);
  const [width, setWidth] = useState<number | null>(null);
  useLayoutEffect(() => {
    if (!box) return;
    const measure = () => {
      const now = box.clientWidth;
      setWidth((inUse) =>
        inUse !== null && Math.abs(now - inUse) <= SCROLLBAR ? inUse : now
      );
    };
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
  const { names, ways } = useMemo(() => toGraph(steps), [steps]);
  const layouts = useMemo(() => layOutStates(names, ways), [names, ways]);
  const layout = width === null ? null : inSpace(layouts, spaceIn(width));
  const drawn = useMemo(() => layout && draw(layout), [layout]);
  const shown = useMemo(
    () =>
      layout && width !== null && names.length > 0 ? view(layout, width) : null,
    [layout, width, names]
  );
  if (names.length === 0) return null;

  return (
    <section className="space-y-3">
      <h3 className="font-semibold">States this run went through</h3>
      <div ref={boxRef} style={{ height: shown?.height ?? LOWEST }}>
        {drawn && shown && (
          <ReactFlow
            nodes={drawn.nodes}
            edges={drawn.edges}
            nodeTypes={nodeTypes}
            edgeTypes={edgeTypes}
            nodesDraggable={false}
            nodesConnectable={false}
            nodesFocusable={false}
            edgesFocusable={false}
            disableKeyboardA11y
            // The wheel scrolls the page.
            zoomOnScroll={false}
            preventScrolling={false}
            defaultViewport={shown.atFirst}
            minZoom={Math.min(0.5, shown.whole.zoom)}
            colorMode="dark"
            className="rounded-lg [--xy-background-color:var(--color-surface-canvas)]"
          >
            <Background color="#333" gap={16} />
            <Controls showInteractive={false} showFitView={false}>
              <WholeGraphButton viewport={shown.whole} />
            </Controls>
            <KeepInView atFirst={shown.atFirst} whole={shown.whole} />
          </ReactFlow>
        )}
      </div>
      {shown?.isLargerThanBox && (
        <p className="text-sm text-text-secondary">
          This graph is larger than its box. Drag it to see the rest.
        </p>
      )}
      {ways.length > 0 && (
        <details className="text-sm">
          <summary className="w-fit cursor-pointer text-text-secondary">
            The arrows as text
          </summary>
          <ul className="mt-2 list-inside list-disc space-y-1">
            {ways.map((way) => (
              <li key={JSON.stringify([way.from, way.to])}>{wordsOf(way)}</li>
            ))}
          </ul>
        </details>
      )}
    </section>
  );
}

/**
 * Workflow Canvas - Main React Flow canvas component
 *
 * Provides a visual graph editor for workflows with drag-and-drop,
 * connections, validation, and keyboard shortcuts.
 */

"use client";

import React, {
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  ReactFlow,
  Background,
  Controls,
  MiniMap,
  Node,
  Edge,
  Connection as ReactFlowConnection,
  applyEdgeChanges,
  applyNodeChanges,
  OnNodesChange,
  OnEdgesChange,
  OnConnect,
  OnReconnect,
  NodeChange,
  EdgeChange,
  Panel,
  useReactFlow,
  ReactFlowProvider,
} from "@xyflow/react";
import "@xyflow/react/dist/style.css";
import { toast } from "sonner";

import { Workflow, Action } from "@/lib/action-schema/action-types";
import {
  CanvasNode,
  CanvasEdge,
  CanvasSettings,
  DEFAULT_CANVAS_SETTINGS,
  ConnectionAttempt,
  EdgeInfo,
} from "./canvas-types";
import {
  buildEdge,
  findConnection,
  parseSourceHandle,
  workflowToReactFlow,
  reactFlowToWorkflow,
  validateConnection,
  autoLayout,
} from "./canvas-utils";
import { CustomEdge } from "./CustomEdge";
import { DefaultNode } from "./nodes/DefaultNode";
import { GRID_CONFIG, COLORS } from "./canvas-config";
import { ControlFlowNodes } from "./nodes/ControlFlowNodes";
import { CodeBlockNode, CustomFunctionNode } from "./nodes/CodeNodes";
import "./WorkflowCanvas.css";

// ============================================================================
// Props
// ============================================================================

export interface WorkflowCanvasProps {
  /** Workflow to display */
  workflow: Workflow;

  /** Callback when workflow changes */
  onWorkflowChange: (workflow: Workflow) => void;

  /** Read-only mode (no editing) */
  readonly?: boolean;

  /** Callback when a node is clicked */
  onNodeClick?: (action: Action) => void;

  /** Callback when an edge is clicked */
  onEdgeClick?: (edgeInfo: EdgeInfo) => void;

  /** Canvas settings */
  settings?: Partial<CanvasSettings>;

  /** Additional CSS class */
  className?: string;

  /** Container style */
  style?: React.CSSProperties;
}

// ============================================================================
// Node Type Registry
// ============================================================================

const nodeTypes = {
  // Default for most nodes - categories use DefaultNode
  default: DefaultNode,
  find: DefaultNode,
  mouse: DefaultNode,
  keyboard: DefaultNode,
  control_flow: DefaultNode,
  data: DefaultNode,
  state: DefaultNode,

  // Specific control flow nodes with custom handle IDs
  IF: ControlFlowNodes.IF,
  LOOP: ControlFlowNodes.LOOP,
  SWITCH: ControlFlowNodes.SWITCH,
  TRY_CATCH: ControlFlowNodes.TRY_CATCH,
  BREAK: ControlFlowNodes.BREAK,
  CONTINUE: ControlFlowNodes.CONTINUE,

  // Code execution nodes
  CODE_BLOCK: CodeBlockNode,
  CUSTOM_FUNCTION: CustomFunctionNode,
};

const edgeTypes = {
  custom: CustomEdge,
};

// ============================================================================
// Main Component (Inner - with React Flow context)
// ============================================================================

const DEFAULT_CANVAS_STYLE: React.CSSProperties = {};

/** An id that no line on the canvas has yet. */
const newEdgeId = ({ source, target }: ReactFlowConnection) =>
  `${source}-${target}-${Date.now()}`;

const TEXT_FIELDS =
  'input, textarea, select, [contenteditable]:not([contenteditable="false"])';

function WorkflowCanvasInner({
  workflow,
  onWorkflowChange,
  readonly = false,
  onNodeClick,
  onEdgeClick,
  settings: userSettings,
  className = "",
  style = DEFAULT_CANVAS_STYLE,
}: WorkflowCanvasProps) {
  const reactFlowInstance = useReactFlow();
  const containerRef = useRef<HTMLDivElement>(null);

  // Merge user settings with defaults
  const settings = useMemo(
    () => ({ ...DEFAULT_CANVAS_SETTINGS, ...userSettings }),
    [userSettings]
  );

  // React Flow state, first filled from the workflow that is open
  const [initial] = useState(() => workflowToReactFlow(workflow));
  const [nodes, setNodes] = useState(initial.nodes as unknown as Node[]);
  const [edges, setEdges] = useState(initial.edges as unknown as Edge[]);

  // The workflow on screen and its newest lists. They are read from refs
  // because several changes can arrive with no render in between: a deletion
  // comes in two calls, one for the edges and one for the nodes.
  const shownRef = useRef(workflow);
  const nodesRef = useRef(nodes);
  const edgesRef = useRef(edges);

  const showNodes = useCallback((newNodes: Node[]) => {
    nodesRef.current = newNodes;
    setNodes(newNodes);
  }, []);

  const showEdges = useCallback((newEdges: Edge[]) => {
    edgesRef.current = newEdges;
    setEdges(newEdges);
  }, []);

  // Draw any other workflow object than the one on screen. What was selected
  // stays selected, and a measured node keeps its size.
  useLayoutEffect(() => {
    if (workflow === shownRef.current) return;
    shownRef.current = workflow;

    const drawn = workflowToReactFlow(workflow);
    const oldNodes = new Map(nodesRef.current.map((n) => [n.id, n]));
    const oldEdges = new Map(edgesRef.current.map((e) => [e.id, e]));
    showNodes(
      (drawn.nodes as unknown as Node[]).map((node) => {
        const old = oldNodes.get(node.id);
        return old
          ? { ...node, selected: old.selected, measured: old.measured }
          : node;
      })
    );
    showEdges(
      (drawn.edges as unknown as Edge[]).map((edge) => ({
        ...edge,
        selected: oldEdges.get(edge.id)?.selected,
      }))
    );
  }, [workflow, showNodes, showEdges]);

  /** Save the places and lines on screen into the workflow they show. */
  const writeBack = useCallback(() => {
    const updated = reactFlowToWorkflow(
      shownRef.current,
      nodesRef.current as unknown as CanvasNode[],
      edgesRef.current as unknown as CanvasEdge[]
    );
    shownRef.current = updated;
    onWorkflowChange(updated);
  }, [onWorkflowChange]);

  // ============================================================================
  // Event Handlers
  // ============================================================================

  /**
   * Handle node changes (position, selection, etc.)
   */
  const handleNodesChange: OnNodesChange = useCallback(
    (changes: NodeChange[]) => {
      if (readonly) return;

      showNodes(applyNodeChanges(changes, nodesRef.current));

      // A drag is saved once, when it ends
      const isEdit = changes.some(
        (c) => c.type === "remove" || (c.type === "position" && !c.dragging)
      );
      if (isEdit) writeBack();
    },
    [readonly, showNodes, writeBack]
  );

  /**
   * Handle edge changes (selection, deletion, etc.)
   */
  const handleEdgesChange: OnEdgesChange = useCallback(
    (changes: EdgeChange[]) => {
      if (readonly) return;

      showEdges(applyEdgeChanges(changes, edgesRef.current));

      if (changes.some((c) => c.type === "remove")) writeBack();
    },
    [readonly, showEdges, writeBack]
  );

  /**
   * Handle new connection
   */
  const handleConnect: OnConnect = useCallback(
    (connection: ReactFlowConnection) => {
      if (readonly) return;

      // Validate connection
      const attempt: ConnectionAttempt = {
        source: connection.source!,
        sourceHandle: connection.sourceHandle,
        target: connection.target!,
        targetHandle: connection.targetHandle,
      };

      const validation = validateConnection(
        attempt,
        nodesRef.current as unknown as CanvasNode[],
        edgesRef.current as unknown as CanvasEdge[]
      );

      if (!validation.valid) {
        console.warn("Invalid connection:", validation.message);
        toast.error("Invalid Connection", {
          description: validation.message,
        });
        return;
      }

      const output = parseSourceHandle(connection.sourceHandle);
      const edge = buildEdge(
        {
          id: newEdgeId(connection),
          source: connection.source,
          ...output,
          connection: {
            action: connection.target,
            type: output.connectionType,
            index: 0,
          },
        },
        shownRef.current.actions
      );

      showEdges([...edgesRef.current, edge as unknown as Edge]);
      writeBack();
    },
    [readonly, showEdges, writeBack]
  );

  /**
   * Handle edge reconnection (dragging edge endpoint to different node)
   */
  const handleReconnect: OnReconnect = useCallback(
    (oldEdge: Edge, newConnection: ReactFlowConnection) => {
      if (readonly) return;

      // Validate new connection, against the other lines only: the moved one
      // may be dropped where it was
      const attempt: ConnectionAttempt = {
        source: newConnection.source!,
        sourceHandle: newConnection.sourceHandle,
        target: newConnection.target!,
        targetHandle: newConnection.targetHandle,
      };

      const validation = validateConnection(
        attempt,
        nodesRef.current as unknown as CanvasNode[],
        edgesRef.current.filter(
          (e) => e.id !== oldEdge.id
        ) as unknown as CanvasEdge[]
      );

      if (!validation.valid) {
        console.warn("Invalid reconnection:", validation.message);
        toast.error("Invalid Reconnection", {
          description: validation.message,
        });
        return;
      }

      // The same connection with new ends, in the same place of the list
      const output = parseSourceHandle(newConnection.sourceHandle);
      const own = findConnection(
        shownRef.current,
        oldEdge as unknown as CanvasEdge
      );
      const moved = buildEdge(
        {
          id: newEdgeId(newConnection),
          source: newConnection.source,
          ...output,
          connection: {
            ...own.connection,
            action: newConnection.target,
            type: output.connectionType,
          },
        },
        shownRef.current.actions
      );

      showEdges(
        edgesRef.current.map((e) =>
          e.id === oldEdge.id ? (moved as unknown as Edge) : e
        )
      );
      writeBack();
    },
    [readonly, showEdges, writeBack]
  );

  /**
   * Handle node click
   */
  const handleNodeClick = useCallback(
    (_event: React.MouseEvent, node: Node) => {
      if (onNodeClick) {
        onNodeClick((node as unknown as CanvasNode).data.action);
      }
    },
    [onNodeClick]
  );

  /**
   * Handle edge click - builds rich EdgeInfo for editing
   */
  const handleEdgeClick = useCallback(
    (_event: React.MouseEvent, edge: Edge) => {
      const canvasEdge = edge as unknown as CanvasEdge;

      if (onEdgeClick) {
        const { actions } = shownRef.current;
        const sourceAction = actions.find((a) => a.id === canvasEdge.source);
        const targetAction = actions.find((a) => a.id === canvasEdge.target);
        const own = findConnection(shownRef.current, canvasEdge);

        const edgeInfo: EdgeInfo = {
          sourceId: canvasEdge.source,
          sourceName: sourceAction?.name || sourceAction?.type || "Unknown",
          targetId: canvasEdge.target,
          targetName: targetAction?.name || targetAction?.type || "Unknown",
          connection: own.connection,
          outputType: canvasEdge.data.connectionType,
          outputIndex: canvasEdge.data.outputIndex,
          connectionIndex: own.index,
        };

        onEdgeClick(edgeInfo);
      }
    },
    [onEdgeClick]
  );

  // ============================================================================
  // Actions
  // ============================================================================

  /**
   * Fit view to show all nodes
   */
  const handleFitView = useCallback(() => {
    if (reactFlowInstance) {
      reactFlowInstance.fitView({ padding: 0.1, duration: 300 });
    }
  }, [reactFlowInstance]);

  /**
   * Auto-layout nodes
   */
  const handleAutoLayout = useCallback(() => {
    if (readonly) return;

    // Not kept as the workflow on screen, so that the canvas redraws it
    onWorkflowChange({
      ...shownRef.current,
      actions: autoLayout(shownRef.current),
    });

    // Fit view after layout
    setTimeout(() => {
      handleFitView();
    }, 100);
  }, [readonly, onWorkflowChange, handleFitView]);

  // ============================================================================
  // Keyboard Shortcuts
  // ============================================================================

  useEffect(() => {
    if (!settings.keyboardShortcuts || readonly) return;

    const handleKeyDown = (event: KeyboardEvent) => {
      // A key pressed in a text field is the field's. Delete and Backspace are
      // React Flow's own (deleteKeyCode), which leaves text fields alone too.
      if (event.target instanceof Element && event.target.closest(TEXT_FIELDS))
        return;

      // Ctrl/Cmd + A: Select all
      if ((event.ctrlKey || event.metaKey) && event.key === "a") {
        event.preventDefault();
        showNodes(nodesRef.current.map((n) => ({ ...n, selected: true })));
      }

      // Ctrl/Cmd + F: Fit view
      if ((event.ctrlKey || event.metaKey) && event.key === "f") {
        event.preventDefault();
        handleFitView();
      }

      // Ctrl/Cmd + L: Auto layout
      if ((event.ctrlKey || event.metaKey) && event.key === "l") {
        event.preventDefault();
        handleAutoLayout();
      }
    };

    window.addEventListener("keydown", handleKeyDown);
    return () => window.removeEventListener("keydown", handleKeyDown);
  }, [
    settings.keyboardShortcuts,
    readonly,
    handleFitView,
    handleAutoLayout,
    showNodes,
  ]);

  // ============================================================================
  // Custom Edge Deletion
  // ============================================================================

  useEffect(() => {
    const handleEdgeDelete = (event: Event) => {
      const customEvent = event as CustomEvent<{ edgeId: string }>;
      const edgeId = customEvent.detail.edgeId;

      if (readonly) return;

      showEdges(edgesRef.current.filter((e) => e.id !== edgeId));
      writeBack();
    };

    window.addEventListener("delete-edge", handleEdgeDelete);
    return () => window.removeEventListener("delete-edge", handleEdgeDelete);
  }, [readonly, showEdges, writeBack]);

  // ============================================================================
  // Render
  // ============================================================================

  const selectedNode = nodes.find((n) => n.selected) as CanvasNode | undefined;

  return (
    <div
      ref={containerRef}
      className={`workflow-canvas ${className}`}
      data-tutorial-id="workflow-canvas"
      style={{
        width: "100%",
        height: "100%",
        backgroundColor: COLORS.background,
        ...style,
      }}
    >
      <ReactFlow
        nodes={nodes}
        edges={edges}
        onNodesChange={handleNodesChange}
        onEdgesChange={handleEdgesChange}
        onConnect={handleConnect}
        onReconnect={handleReconnect}
        onNodeClick={handleNodeClick}
        onEdgeClick={handleEdgeClick}
        nodeTypes={nodeTypes as unknown as typeof nodeTypes}
        edgeTypes={edgeTypes}
        fitView
        fitViewOptions={{ padding: 0.1 }}
        minZoom={settings.minZoom}
        maxZoom={settings.maxZoom}
        defaultViewport={{ x: 0, y: 0, zoom: settings.defaultZoom }}
        snapToGrid={settings.snapToGrid}
        snapGrid={[settings.gridSize, settings.gridSize]}
        nodesDraggable={!readonly}
        nodesConnectable={!readonly}
        reconnectRadius={20}
        nodesFocusable={settings.nodesSelectable}
        edgesFocusable={settings.edgesSelectable}
        elementsSelectable={
          settings.nodesSelectable || settings.edgesSelectable
        }
        selectNodesOnDrag={false}
        panOnScroll={settings.panOnScroll}
        zoomOnScroll={!settings.panOnScroll}
        zoomOnDoubleClick={false}
        deleteKeyCode={readonly ? null : ["Backspace", "Delete"]}
      >
        {/* Background grid */}
        {settings.showGrid && (
          <Background
            color={GRID_CONFIG.color}
            gap={GRID_CONFIG.size}
            size={GRID_CONFIG.dotSize}
          />
        )}

        {/* Controls */}
        {settings.showControls && (
          <Controls
            showZoom={true}
            showFitView={true}
            showInteractive={false}
            position="top-left"
            data-tutorial-id="canvas-controls"
          />
        )}

        {/* Minimap */}
        {settings.showMinimap && (
          <MiniMap
            nodeColor={(node) => {
              const canvasNode = node as unknown as CanvasNode;
              if (canvasNode.style?.borderColor) {
                return canvasNode.style.borderColor as string;
              }
              return COLORS.primary;
            }}
            nodeBorderRadius={4}
            maskColor={COLORS.selectionFill}
            position="bottom-right"
            style={{
              backgroundColor: COLORS.backgroundLight,
              border: `1px solid ${COLORS.border}`,
            }}
          />
        )}

        {/* Top panel - Actions */}
        <Panel
          position="top-right"
          className="workflow-canvas-panel"
          data-tutorial-id="canvas-toolbar"
        >
          <div className="flex gap-2">
            <button
              onClick={handleFitView}
              className="px-3 py-2 bg-surface-raised hover:bg-surface-raised/80 text-white rounded text-sm"
              title="Fit view (Ctrl+F)"
              data-tutorial-id="fit-view"
            >
              Fit View
            </button>
            {!readonly && (
              <>
                <button
                  onClick={handleAutoLayout}
                  className="px-3 py-2 bg-surface-raised hover:bg-surface-raised/80 text-white rounded text-sm"
                  title="Auto layout (Ctrl+L)"
                  data-tutorial-id="auto-layout"
                >
                  Auto Layout
                </button>
              </>
            )}
          </div>
        </Panel>

        {/* Bottom panel - Info */}
        <Panel position="bottom-left" className="workflow-canvas-panel">
          <div className="text-xs text-text-muted">
            <div>Nodes: {nodes.length}</div>
            <div>Edges: {edges.length}</div>
            {selectedNode && (
              <div>Selected: {selectedNode.data.action.type}</div>
            )}
          </div>
        </Panel>
      </ReactFlow>
    </div>
  );
}

// ============================================================================
// Main Component (Outer - with Provider)
// ============================================================================

export interface WorkflowCanvasWrapperProps extends WorkflowCanvasProps {
  /** Skip provider wrapper if already inside ReactFlowProvider */
  skipProvider?: boolean;
}

export function WorkflowCanvas({
  skipProvider,
  ...props
}: WorkflowCanvasWrapperProps) {
  // If skipProvider is true, render inner component directly
  if (skipProvider) {
    return <WorkflowCanvasInner {...props} />;
  }

  // Otherwise wrap with provider
  return (
    <ReactFlowProvider>
      <WorkflowCanvasInner {...props} />
    </ReactFlowProvider>
  );
}

export default WorkflowCanvas;

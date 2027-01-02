/**
 * GraphEditor Component
 *
 * Wrapper around WorkflowCanvas providing a consistent interface for graph-based
 * workflow editing. Integrates NodePalette and handles workflow prop mapping.
 * Matches the interface style of SequentialEditor for consistency.
 */

import { useCallback, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { createLogger } from "@/lib/logger";
import { WorkflowCanvas, type EdgeInfo } from "@/components/workflow-canvas";
import { outputConnections } from "@/components/workflow-canvas/canvas-utils";
import { NodePalette } from "@/components/workflow-canvas/NodePalette";
import type {
  Workflow,
  Action,
  Connection,
  ActionType,
} from "@/lib/action-schema/action-types";
import { EdgePropertiesPanel } from "./EdgePropertiesPanel";
import type { GraphEditorProps } from "../types";

const log = createLogger("GraphEditor");

type OutputLists = Partial<Record<EdgeInfo["outputType"], Connection[][]>>;

function GraphEditorInner({
  workflow,
  onSelectNode,
  onUpdateWorkflow,
  onAddNode,
}: GraphEditorProps) {
  // Track selected edge for property editing
  const [selectedEdge, setSelectedEdge] = useState<EdgeInfo | null>(null);
  // Found by its connection and not by its place, which changes when another
  // line is deleted. A line that was deleted or moved has no panel any more.
  const openEdge =
    selectedEdge &&
    outputConnections(workflow.connections, selectedEdge.sourceId, {
      connectionType: selectedEdge.outputType,
      outputIndex: selectedEdge.outputIndex,
    }).includes(selectedEdge.connection)
      ? selectedEdge
      : null;

  /**
   * Handle workflow changes from canvas
   */
  const handleWorkflowChange = useCallback(
    (updatedWorkflow: Workflow) => {
      onUpdateWorkflow(updatedWorkflow);
    },
    [onUpdateWorkflow]
  );

  /**
   * Handle node clicks - select the action, clear edge selection
   */
  const handleNodeClick = useCallback(
    (action: Action) => {
      setSelectedEdge(null);
      onSelectNode(action);
    },
    [onSelectNode]
  );

  /**
   * Handle edge clicks - select edge for property editing
   */
  const handleEdgeClick = useCallback(
    (edgeInfo: EdgeInfo) => {
      log.debug("Edge clicked:", edgeInfo);
      setSelectedEdge(edgeInfo);
      onSelectNode(null); // Deselect any node
    },
    [onSelectNode]
  );

  /**
   * Handle edge property updates
   */
  const handleEdgeUpdate = useCallback(
    (updatedConnection: Connection) => {
      if (!openEdge) return;
      const { sourceId, outputType, outputIndex, connection } = openEdge;
      const outputs = workflow.connections[sourceId] as OutputLists;

      onUpdateWorkflow({
        ...workflow,
        connections: {
          ...workflow.connections,
          [sourceId]: {
            ...outputs,
            [outputType]: outputs[outputType]?.map((list, index) =>
              index === outputIndex
                ? list.map((c) => (c === connection ? updatedConnection : c))
                : list
            ),
          },
        },
      });
      setSelectedEdge({ ...openEdge, connection: updatedConnection });
    },
    [openEdge, workflow, onUpdateWorkflow]
  );

  /**
   * Close edge properties panel
   */
  const handleCloseEdgePanel = useCallback(() => {
    setSelectedEdge(null);
  }, []);

  /**
   * Handle adding new nodes from palette
   */
  const handleNodeAdd = useCallback(
    (nodeType: ActionType) => {
      log.debug("handleNodeAdd called with:", nodeType);
      onAddNode(nodeType);
    },
    [onAddNode]
  );

  return (
    <div className="flex h-full w-full">
      {/* Node Palette */}
      <div className="w-64 border-r border-border-subtle bg-surface-canvas">
        <NodePalette
          position="left"
          collapsible={false}
          showSearch={true}
          showRecent={true}
          showFavorites={true}
          onNodeAdd={handleNodeAdd}
        />
      </div>

      {/* Canvas */}
      <div className="flex-1 relative">
        <WorkflowCanvas
          workflow={workflow}
          onWorkflowChange={handleWorkflowChange}
          onNodeClick={handleNodeClick}
          onEdgeClick={handleEdgeClick}
          readonly={false}
          skipProvider={true}
          settings={{
            showGrid: true,
            showMinimap: true,
            showControls: true,
            snapToGrid: true,
            gridSize: 20,
            minZoom: 0.1,
            maxZoom: 2,
            defaultZoom: 1,
            panOnScroll: false,
            keyboardShortcuts: true,
            nodesSelectable: true,
            edgesSelectable: true,
          }}
        />
      </div>

      {/* Edge Properties Panel - slides in from right when edge is selected */}
      {openEdge && (
        <div className="w-80 flex-shrink-0 border-l border-border-subtle">
          <EdgePropertiesPanel
            edge={openEdge}
            onUpdate={handleEdgeUpdate}
            onClose={handleCloseEdgePanel}
          />
        </div>
      )}
    </div>
  );
}

export function GraphEditor(props: GraphEditorProps) {
  return (
    <ReactFlowProvider>
      <GraphEditorInner {...props} />
    </ReactFlowProvider>
  );
}

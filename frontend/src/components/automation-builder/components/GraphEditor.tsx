/**
 * GraphEditor Component
 *
 * Wrapper around WorkflowCanvas providing a consistent interface for graph-based
 * workflow editing. Integrates NodePalette and handles workflow prop mapping.
 * Matches the interface style of SequentialEditor for consistency.
 */

import { useCallback, useMemo, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { createLogger } from "@/lib/logger";
import { WorkflowCanvas, type EdgeInfo } from "@/components/workflow-canvas";
import { NodePalette } from "@/components/workflow-canvas/NodePalette";
import type {
  Workflow,
  Action,
  Connection,
  ActionType,
} from "@/lib/action-schema/action-types";
import { useGoneItem } from "@/hooks/automation/use-open-item";
import { EdgePropertiesPanel, edgeKey } from "./EdgePropertiesPanel";
import type { GraphEditorProps } from "../types";

const log = createLogger("GraphEditor");

/** An edge as it was clicked, read anew from the workflow; null once gone. */
function readEdge(workflow: Workflow, clicked: EdgeInfo): EdgeInfo | null {
  const { sourceId, targetId, outputType, outputIndex } = clicked;
  const outputs: Partial<Record<EdgeInfo["outputType"], Connection[][]>> =
    workflow.connections?.[sourceId] ?? {};
  const connections = outputs[outputType]?.[outputIndex] ?? [];
  // Its place in the list can have changed.
  const connectionIndex =
    connections[clicked.connectionIndex]?.action === targetId
      ? clicked.connectionIndex
      : connections.findIndex(({ action }) => action === targetId);
  const connection = connections[connectionIndex];
  if (!connection) return null;
  const nameOf = (id: string) => {
    const action = workflow.actions.find((one) => one.id === id);
    return action?.name || action?.type || "Unknown";
  };
  return {
    ...clicked,
    connection,
    connectionIndex,
    sourceName: nameOf(sourceId),
    targetName: nameOf(targetId),
  };
}

function GraphEditorInner({
  workflow,
  onSelectNode,
  onUpdateWorkflow,
  onAddNode,
}: GraphEditorProps) {
  // Track selected edge for property editing
  const [clicked, setClicked] = useState<{
    edge: EdgeInfo;
    workflowId: string;
  } | null>(null);
  const setSelectedEdge = useCallback(
    (edge: EdgeInfo | null) =>
      setClicked(edge && { edge, workflowId: workflow.id }),
    [workflow.id]
  );
  // It closes with its workflow.
  const clickedEdge = clicked?.workflowId === workflow.id ? clicked.edge : null;
  const selectedEdge = useMemo(
    () => clickedEdge && readEdge(workflow, clickedEdge),
    [workflow, clickedEdge]
  );
  const openEdge = useMemo(
    () => selectedEdge && { ...selectedEdge, id: edgeKey(selectedEdge) },
    [selectedEdge]
  );
  useGoneItem({
    id: clickedEdge && edgeKey(clickedEdge),
    item: openEdge,
    describe: ({ sourceName, targetName }) =>
      `The connection from "${sourceName}" to "${targetName}"`,
    close: () => setSelectedEdge(null),
  });

  /**
   * Handle workflow changes from canvas
   */
  const handleWorkflowChange = useCallback(
    (updatedWorkflow: Workflow) => {
      onUpdateWorkflow(updatedWorkflow);
      // Deleted here, so its panel closes without a word.
      setClicked((open) =>
        open && readEdge(updatedWorkflow, open.edge) ? open : null
      );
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
    [onSelectNode, setSelectedEdge]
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
    [onSelectNode, setSelectedEdge]
  );

  /**
   * Handle edge property updates
   */
  const handleEdgeUpdate = useCallback(
    (updatedConnection: Connection) => {
      if (!selectedEdge) return;

      // Deep clone the connections object
      const newConnections = JSON.parse(JSON.stringify(workflow.connections));

      // Navigate to the correct connection and update it
      const sourceConnections = newConnections[selectedEdge.sourceId];
      if (sourceConnections) {
        const outputArray = sourceConnections[selectedEdge.outputType];
        if (
          outputArray &&
          outputArray[selectedEdge.outputIndex] &&
          outputArray[selectedEdge.outputIndex][selectedEdge.connectionIndex]
        ) {
          outputArray[selectedEdge.outputIndex][selectedEdge.connectionIndex] =
            updatedConnection;

          const updatedWorkflow = {
            ...workflow,
            connections: newConnections,
          };
          onUpdateWorkflow(updatedWorkflow);
        }
      }
    },
    [selectedEdge, workflow, onUpdateWorkflow]
  );

  /**
   * Close edge properties panel
   */
  const handleCloseEdgePanel = useCallback(() => {
    setSelectedEdge(null);
  }, [setSelectedEdge]);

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
      {selectedEdge && (
        <div className="w-80 flex-shrink-0 border-l border-border-subtle">
          <EdgePropertiesPanel
            edge={selectedEdge}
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

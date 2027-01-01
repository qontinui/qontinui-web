/**
 * GraphEditor Component
 *
 * Wrapper around WorkflowCanvas providing a consistent interface for graph-based
 * workflow editing. Integrates NodePalette and handles workflow prop mapping.
 * Matches the interface style of SequentialEditor for consistency.
 */

import { useCallback, useState } from "react";
import { ReactFlowProvider } from "@xyflow/react";
import { Button } from "@/components/ui/button";
import { createLogger } from "@/lib/logger";
import { cn } from "@/lib/utils";
import { WorkflowCanvas, type EdgeInfo } from "@/components/workflow-canvas";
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

function GraphEditorInner({
  workflow,
  onSelectNode,
  onUpdateWorkflow,
  onAddNode,
}: GraphEditorProps) {
  // Track selected edge for property editing
  const [selectedEdge, setSelectedEdge] = useState<EdgeInfo | null>(null);
  const [paletteOpen, setPaletteOpen] = useState(false);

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

          // Update selected edge with new connection data
          setSelectedEdge({
            ...selectedEdge,
            connection: updatedConnection,
          });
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
  }, []);

  /**
   * Handle adding new nodes from palette
   */
  const handleNodeAdd = useCallback(
    (nodeType: ActionType) => {
      log.debug("handleNodeAdd called with:", nodeType);
      onAddNode(nodeType);
      setPaletteOpen(false);
    },
    [onAddNode]
  );

  return (
    <div className="flex h-full w-full flex-col">
      {/* Below `lg` the palette and the edge panel lie over the canvas */}
      <div className="border-b border-border-subtle p-2 lg:hidden">
        <Button
          size="sm"
          variant="outline"
          aria-expanded={paletteOpen}
          onClick={() => setPaletteOpen((open) => !open)}
        >
          {paletteOpen ? "Close actions" : "Add action"}
        </Button>
      </div>

      <div className="relative flex min-h-0 flex-1 overflow-hidden">
        {/* Node Palette */}
        <div
          className={cn(
            "absolute inset-y-0 left-0 z-20 w-64 border-r border-border-subtle bg-surface-canvas lg:static lg:block",
            !paletteOpen && "hidden"
          )}
          data-testid="graph-node-palette"
        >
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
          <div className="absolute inset-y-0 right-0 z-30 w-80 max-w-full flex-shrink-0 border-l border-border-subtle bg-surface-canvas lg:static">
            <EdgePropertiesPanel
              edge={selectedEdge}
              onUpdate={handleEdgeUpdate}
              onClose={handleCloseEdgePanel}
            />
          </div>
        )}
      </div>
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

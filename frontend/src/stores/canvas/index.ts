/**
 * Canvas Store - Combined store from individual slices
 *
 * This is the main entry point for the canvas store.
 * It combines all individual slices using Zustand's slice pattern.
 *
 * The store is split into the following slices:
 * - Workflow: Workflow state and validation
 * - Action: Action CRUD operations
 * - Connection: Connection management
 * - Selection: Node and edge selection
 * - Clipboard: Copy/paste operations
 * - History: Undo/redo functionality
 * - Viewport: Pan, zoom, and viewport state
 * - Preferences: UI preferences
 *
 * Each slice is independently testable and has a single responsibility.
 *
 * Performance optimizations:
 * - Immer for immutable updates
 * - Devtools integration
 * - Persisted preferences
 * - Selective re-renders through selectors
 */

import { create } from "zustand";
import { devtools, persist } from "zustand/middleware";
import { immer } from "zustand/middleware/immer";

import type { CanvasStore } from "./types";
import { createWorkflowSlice } from "./workflow-slice";
import { createActionSlice } from "./action-slice";
import { createConnectionSlice } from "./connection-slice";
import { createSelectionSlice } from "./selection-slice";
import { createClipboardSlice } from "./clipboard-slice";
import { createHistorySlice } from "./history-slice";
import { createViewportSlice } from "./viewport-slice";
import { createPreferencesSlice } from "./preferences-slice";

// ============================================================================
// Combined Store
// ============================================================================

export const useCanvasStore = create<CanvasStore>()(
  devtools(
    immer(
      persist(
        (...a) => ({
          ...createWorkflowSlice(...a),
          ...createActionSlice(...a),
          ...createConnectionSlice(...a),
          ...createSelectionSlice(...a),
          ...createClipboardSlice(...a),
          ...createHistorySlice(...a),
          ...createViewportSlice(...a),
          ...createPreferencesSlice(...a),
        }),
        {
          name: "canvas-storage",
          partialize: (state) => ({
            viewport: state.viewport,
            showMinimap: state.showMinimap,
            showGrid: state.showGrid,
            snapToGrid: state.snapToGrid,
            gridSize: state.gridSize,
          }),
        }
      )
    ),
    { name: "CanvasStore" }
  )
);

// ============================================================================
// Re-exports
// ============================================================================

export type * from "./types";

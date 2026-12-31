/**
 * Sync Module
 *
 * Unified synchronization system for local and backend data.
 *
 * ARCHITECTURE:
 * - SyncCoordinator: Main orchestrator integrating all components
 * - SyncStateMachine: Manages sync state transitions (idle, editing, saving, locked, etc.)
 * - VersionTracker: Optimistic concurrency control with version vectors
 * - ChangeTracker: Event-driven sync (debounce-based instead of timer)
 * - SyncWebSocketClient: Real-time lock notifications from backend
 *
 * - automation-edit-tracking: Turns edits of the automation store into changes
 * - local-copy: The copy of each project on this computer
 * - save-project: One save, and why it failed
 *
 * WHO DRIVES IT:
 * The project loader opens and closes the project (`openProject`,
 * `closeProject`), and the edit tracking reports the edits. Every write of a
 * project's configuration goes through `syncCoordinator.saveNow()`; any other
 * write to an open project goes through `writeAlongside()`.
 */

// Core coordinator
export { syncCoordinator } from "./sync-coordinator";
export type {
  SyncStatus,
  SyncCoordinatorConfig,
  SyncStatusListener,
  SyncedEditor,
  OpenedProject,
} from "./sync-coordinator";

// State machine
export { createSyncStateMachine } from "./sync-state-machine";
export type {
  SyncState,
  SyncContext,
  SyncEvent,
  SyncStateListener,
  SyncStateMachine,
} from "./sync-state-machine";

// Version tracking
export { createVersionTracker } from "./version-tracker";
export type {
  VersionState,
  CanSaveResult,
  VersionListener,
  VersionTracker,
} from "./version-tracker";

// Change tracking
export { createChangeTracker } from "./change-tracker";
export type {
  EntityType,
  ChangeType,
  ChangeEvent,
  ChangeTrackerConfig,
  ChangeTrackerStatus,
  StatusListener,
  ChangeTracker,
} from "./change-tracker";

// WebSocket client
export { createSyncWebSocketClient } from "./sync-websocket";
export type {
  SyncWebSocketEvent,
  SyncWebSocketEventType,
  ConnectionState,
  SyncEventHandler,
  ConnectionStateHandler,
  SyncWebSocketConfig,
  SyncWebSocketClient,
} from "./sync-websocket";

export { conflictResolver } from "./conflict-resolver";
export type {
  ConflictStrategy,
  ConflictInfo,
  ResolutionResult,
  ConflictResolverConfig,
} from "./conflict-resolver";

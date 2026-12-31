/**
 * Sync Coordinator
 *
 * Saves what the user edits to the server, and keeps it safe until it is
 * there.
 *
 * ARCHITECTURE:
 * - SyncStateMachine: Manages sync state transitions (idle, editing, saving, locked, etc.)
 * - VersionTracker: Optimistic concurrency control, and what is unsaved
 * - ChangeTracker: When to save (2s after the last edit, 30s at most)
 * - SyncWebSocketClient: Real-time lock notifications from backend
 * - local-copy: The copy on this computer
 *
 * KEY BEHAVIORS:
 * - It works for one project at a time, the one the project loader opened. With
 *   none open nothing is tracked, saved or copied.
 * - One save at a time. An edit made during a save is saved by the next one.
 * - A failed save is tried again: after growing waits, on the next edit, when
 *   the connection returns, and when the user asks.
 * - A version conflict (409) stops saving until the user chooses.
 * - When locked by backend operation: Pause local sync, discard pending changes
 * - When lock released: Auto-reload to get fresh data
 */

import { projectLogger } from "@/lib/project-logger";
import { tokenManager } from "@/services/service-factory";
import {
  createSyncStateMachine,
  type SyncStateMachine,
  type SyncState,
} from "./sync-state-machine";
import { createVersionTracker, type VersionTracker } from "./version-tracker";
import {
  createChangeTracker,
  type ChangeTracker,
  type ChangeEvent,
  type ChangeTrackerConfig,
} from "./change-tracker";
import {
  createSyncWebSocketClient,
  type SyncWebSocketClient,
  type SyncWebSocketEvent,
  type ConnectionState,
} from "./sync-websocket";
import {
  sameConfiguration,
  writeProjectCopy,
  type Configuration,
} from "./local-copy";
import {
  fetchServerProject,
  projectUrl,
  saveProject,
  type SaveFailure,
  type SaveRequest,
} from "./save-project";

/**
 * Sync status for UI display
 */
export interface SyncStatus {
  /** The project being synced; null when none is open. */
  projectId: string | null;
  /** Current sync state */
  state: SyncState;
  /** Whether there are edits the server has not confirmed */
  hasUnsavedEdits: boolean;
  /** Whether all of them are in the local copy too */
  keptLocally: boolean;
  /** When the server last confirmed the project */
  lastSavedAt: Date | null;
  /** Why the last save failed; null again once one succeeds */
  failure: SaveFailure | null;
  /** Active lock operation if locked */
  activeOperation: string | null;
  /** WebSocket connection state */
  connectionState: ConnectionState;
}

/**
 * Configuration for the sync coordinator
 */
export interface SyncCoordinatorConfig {
  /** Auth token for WebSocket */
  authToken: string | null;
  /** Change tracker settings */
  changeTracker?: Partial<ChangeTrackerConfig>;
}

/**
 * Listener for sync status changes
 */
export type SyncStatusListener = (status: SyncStatus) => void;

/** The editor whose project is synced. */
export interface SyncedEditor {
  /** The project the editor holds now. */
  getProjectId: () => string | null;
  getConfiguration: () => Configuration;
  /**
   * Load the project from the server again. Unsaved edits are kept unless
   * `discardLocalEdits`. False when that failed.
   */
  reload: (options: { discardLocalEdits: boolean }) => Promise<boolean>;
}

/** What the project loader opened. */
export interface OpenedProject {
  projectId: string;
  /** The server version the content is built on; null when unknown. */
  baseVersion: number | null;
  serverVersion: number;
  /** Whether the content still has to be saved. */
  dirty: boolean;
  /** Whether the user has to choose between it and the server's. */
  conflict: boolean;
  /** When the server last stored the project. */
  savedAt: Date | null;
}

/** Waits between tries of a failed save; the last one repeats. */
const RETRY_WAITS_MS = [5_000, 10_000, 20_000, 40_000, 60_000];

/** How long after an edit the local copy is written. */
const COPY_DELAY_MS = 500;

class SyncCoordinatorImpl {
  // Core components
  private stateMachine: SyncStateMachine;
  private versionTracker: VersionTracker;
  private changeTracker: ChangeTracker;
  private wsClient: SyncWebSocketClient;

  // Listeners
  private listeners: Set<SyncStatusListener> = new Set();

  private authToken: string | null = null;
  private editor: SyncedEditor | null = null;

  /** The open project. A new object per open, so a late answer is told apart. */
  private opened: { projectId: string } | null = null;
  private failure: SaveFailure | null = null;
  private lastSavedAt: Date | null = null;

  /** Ends when the last write to the server that was started has ended. */
  private lastWrite: Promise<unknown> = Promise.resolve();
  /** What saves sent that got no clear answer: one of them may have landed. */
  private unanswered: Configuration[] = [];
  private failedTries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  private copyTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCopy: Promise<unknown> = Promise.resolve();
  /** The edit revision the local copy holds; null when it has none. */
  private copiedRevision: number | null = null;

  private started = false;

  constructor() {
    this.stateMachine = createSyncStateMachine();
    this.versionTracker = createVersionTracker();
    this.changeTracker = createChangeTracker();
    this.wsClient = createSyncWebSocketClient();
    this.changeTracker.setFlushCallback(() => this.save());

    this.setupInternalListeners();
  }

  /**
   * Initialize the coordinator with configuration
   */
  initialize(config: Partial<SyncCoordinatorConfig>): void {
    if (config.authToken !== undefined) this.authToken = config.authToken;
    if (config.changeTracker) {
      this.changeTracker.updateConfig(config.changeTracker);
    }
    this.start();
    this.connectSocket();
  }

  /** The editor to save from and to reload. */
  setEditor(editor: SyncedEditor): void {
    this.editor = editor;
  }

  /**
   * Work for this project from now on. Call it in the same synchronous step as
   * the editor's content is replaced, so no edit falls between the two.
   */
  openProject(project: OpenedProject): void {
    const { projectId, conflict, dirty, savedAt } = project;
    const switched = this.opened?.projectId !== projectId;
    this.start();
    this.stopTimers();
    this.changeTracker.cancel();
    this.opened = { projectId };
    this.failure = null;
    this.failedTries = 0;
    this.unanswered = [];
    this.copiedRevision = null;
    this.lastSavedAt = savedAt;
    this.versionTracker.open({
      baseVersion: project.baseVersion,
      serverVersion: project.serverVersion,
      dirty,
    });
    this.stateMachine.send({
      type: "PROJECT_OPENED",
      projectId,
      version: project.serverVersion,
      pendingChanges: dirty,
      conflict,
      savedAt,
    });
    if (switched) this.connectSocket();
    void this.keepLocally();
    if (dirty && !conflict) void this.saveNow();

    projectLogger.info("SyncCoordinator", "Project opened", { ...project });
  }

  /** No project is open: nothing is tracked, saved or copied. */
  closeProject(): void {
    this.stopTimers();
    this.changeTracker.cancel();
    this.opened = null;
    this.failure = null;
    this.unanswered = [];
    this.copiedRevision = null;
    this.lastSavedAt = null;
    this.versionTracker.reset();
    this.stateMachine.send({ type: "RESET" });
    this.wsClient.disconnect();
  }

  /**
   * Track an edit. Whatever the sync is doing, the edit is kept; it is saved
   * once saving is possible again.
   */
  trackChange(event: ChangeEvent): void {
    if (!this.editorHoldsOpened()) return;

    this.versionTracker.markDirty();
    this.stateMachine.send({ type: "USER_EDIT" });
    this.changeTracker.trackChange(event);

    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = setTimeout(() => void this.keepLocally(), COPY_DELAY_MS);
  }

  /**
   * Save everything that is unsaved, edits made meanwhile included. True when
   * nothing is unsaved any more.
   */
  async saveNow(): Promise<boolean> {
    const opened = this.opened;
    if (!(await this.changeTracker.flushNow())) return false;
    while (this.versionTracker.isDirty()) {
      if (this.opened !== opened || !(await this.save())) return false;
    }
    return true;
  }

  /**
   * Write something else than the configuration, such as the name. It takes its
   * turn with the saves, and its version becomes the one they build on.
   */
  async writeAlongside<T extends { version?: number | null }>(
    projectId: string,
    write: () => Promise<T>
  ): Promise<T> {
    return this.inTurn(async () => {
      const written = await write();
      if (
        this.opened?.projectId === projectId &&
        typeof written.version === "number"
      ) {
        this.versionTracker.acceptOwnWrite(written.version);
        void this.keepLocally();
      }
      return written;
    });
  }

  /** The user's answer to a conflict: these edits replace the server's. */
  async keepLocalEdits(): Promise<boolean> {
    const opened = this.opened;
    if (!opened || this.stateMachine.getState() !== "conflict") return false;
    let version = this.versionTracker.getServerVersion();
    if (
      version === null ||
      version === this.versionTracker.getExpectedVersion()
    ) {
      // The server's version is not known: ask for it.
      version = (await fetchServerProject(opened.projectId))?.version ?? null;
      if (version === null || this.opened !== opened) return false;
    }
    this.failure = null;
    this.versionTracker.rebase(version);
    this.stateMachine.send({
      type: "CONFLICT_RESOLVED",
      resolution: "local",
      version,
    });
    void this.keepLocally();
    return this.saveNow();
  }

  /** The user's answer to a conflict: drop these edits, take the server's. */
  async loadServerVersion(): Promise<boolean> {
    return (await this.editor?.reload({ discardLocalEdits: true })) ?? false;
  }

  /**
   * A reload of the open project starts. Edits stay tracked, and saving waits
   * until `openProject` or `endReload`. A running save ends first.
   */
  async beginReload(): Promise<{ hadConflict: boolean }> {
    let write;
    do {
      write = this.lastWrite;
      await write;
    } while (write !== this.lastWrite);
    const hadConflict = this.stateMachine.getState() === "conflict";
    this.stateMachine.send({ type: "RELOAD_STARTED" });
    return { hadConflict };
  }

  /** The reload left the content as it was: go on from there. */
  endReload({ conflict }: { conflict: boolean }): void {
    const dirty = this.versionTracker.isDirty();
    this.stateMachine.send({
      type: "RELOAD_ABANDONED",
      pendingChanges: dirty,
      conflict,
    });
    if (dirty && !conflict) void this.saveNow();
  }

  /** The server holds a newer version than the unsaved edits are built on. */
  reportConflict(serverVersion: number): void {
    this.versionTracker.updateServerVersionExternal(serverVersion);
    this.stateMachine.send({
      type: "CONFLICT_DETECTED",
      localVersion: this.versionTracker.getLocalVersion(),
      serverVersion,
    });
  }

  /**
   * Write the local copy now. True when it holds every edit made so far.
   */
  async keepLocally(): Promise<boolean> {
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = null;
    const opened = this.opened;
    if (!opened || !this.editor || !this.editorHoldsOpened()) return false;
    const { localVersion, baseVersion, dirty } = this.versionTracker.getState();
    const configuration = this.editor.getConfiguration();
    // One after the other, so an older copy never replaces a newer one.
    const writing = this.lastCopy.then(() =>
      writeProjectCopy({
        projectId: opened.projectId,
        baseVersion,
        dirty,
        configuration,
        writtenAt: Date.now(),
      })
    );
    this.lastCopy = writing.catch(() => undefined);
    try {
      await writing;
    } catch (error) {
      projectLogger.warn("SyncCoordinator", "Local copy not written", {
        projectId: opened.projectId,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      return false;
    }
    if (this.opened !== opened) return false;
    this.copiedRevision = localVersion;
    this.notifyListeners();
    return this.versionTracker.getLocalVersion() === localVersion;
  }

  /** Whether edits are unsaved. */
  hasUnsavedEdits(): boolean {
    return this.opened !== null && this.versionTracker.isDirty();
  }

  /** The server version the open project is built on. */
  getBaseVersion(): number | null {
    return this.versionTracker.getExpectedVersion();
  }

  /**
   * Subscribe to sync status changes
   */
  subscribe(listener: SyncStatusListener): () => void {
    this.listeners.add(listener);
    listener(this.getStatus());
    return () => {
      this.listeners.delete(listener);
    };
  }

  /**
   * Get current sync status
   */
  getStatus(): SyncStatus {
    const context = this.stateMachine.getContext();
    const { dirty, localVersion } = this.versionTracker.getState();

    return {
      projectId: this.opened?.projectId ?? null,
      state: context.state,
      hasUnsavedEdits: this.hasUnsavedEdits(),
      keptLocally: !dirty || this.copiedRevision === localVersion,
      lastSavedAt: this.lastSavedAt,
      failure: this.failure,
      activeOperation: context.activeOperation,
      connectionState: this.wsClient.getConnectionState(),
    };
  }

  // Private methods

  /** Timers and window listeners, once for the life of the page. */
  private start(): void {
    if (this.started) return;
    this.started = true;
    this.changeTracker.start();
    if (typeof window === "undefined") return;
    // `pagehide` and not `beforeunload`: the page may still stay after the
    // latter, when the user answers the browser's prompt with "stay".
    window.addEventListener("pagehide", () => this.handlePageHide());
    window.addEventListener("online", () => {
      if (this.failure) void this.saveNow();
    });
  }

  private connectSocket(): void {
    if (!this.opened || !this.authToken) return;
    this.wsClient.setAuthToken(this.authToken);
    this.wsClient.connect(this.opened.projectId);
  }

  private stopTimers(): void {
    if (this.retryTimer) clearTimeout(this.retryTimer);
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.retryTimer = null;
    this.copyTimer = null;
  }

  private editorHoldsOpened(): boolean {
    return (
      this.opened !== null &&
      this.editor?.getProjectId() === this.opened.projectId
    );
  }

  private setupInternalListeners(): void {
    // Listen to state machine changes
    this.stateMachine.subscribe(() => {
      this.notifyListeners();
    });

    // Listen to version tracker changes
    this.versionTracker.subscribe(() => {
      this.notifyListeners();
    });

    // Listen to change tracker changes
    this.changeTracker.subscribe(() => {
      this.notifyListeners();
    });

    // Listen to WebSocket events
    this.wsClient.onEvent((event) => {
      this.handleWebSocketEvent(event);
    });

    // Listen to WebSocket connection state
    this.wsClient.onConnectionState(() => {
      this.notifyListeners();
    });
  }

  private handleWebSocketEvent(event: SyncWebSocketEvent): void {
    switch (event.type) {
      case "LOCK_ACQUIRED":
        projectLogger.info("SyncCoordinator", "Lock acquired via WebSocket", {
          lockId: event.lockId,
          operation: event.operation,
          userId: event.userId,
        });

        // Cancel pending changes - backend is authoritative
        this.changeTracker.cancel();
        this.versionTracker.markClean();

        // Transition to locked state
        this.stateMachine.send({
          type: "LOCK_ACQUIRED",
          lockId: event.lockId,
          operation: event.operation,
          userId: event.userId,
        });
        break;

      case "LOCK_RELEASED":
        projectLogger.info("SyncCoordinator", "Lock released via WebSocket", {
          lockId: event.lockId,
          newVersion: event.newVersion,
        });

        // Update server version
        this.versionTracker.updateServerVersionExternal(event.newVersion);

        // Transition to reloading (will trigger reload)
        this.stateMachine.send({
          type: "LOCK_RELEASED",
          lockId: event.lockId,
          newVersion: event.newVersion,
        });

        // Auto-reload to get new data
        void this.editor?.reload({ discardLocalEdits: false });
        break;

      case "VERSION_UPDATED":
        projectLogger.debug(
          "SyncCoordinator",
          "Version updated via WebSocket",
          {
            version: event.version,
            source: event.source,
          }
        );

        // Update server version (but don't reload automatically)
        this.versionTracker.updateServerVersionExternal(event.version);
        break;

      case "CONFLICT":
        projectLogger.warn(
          "SyncCoordinator",
          "Conflict detected via WebSocket",
          {
            localVersion: event.localVersion,
            serverVersion: event.serverVersion,
          }
        );

        this.stateMachine.send({
          type: "CONFLICT_DETECTED",
          localVersion: event.localVersion,
          serverVersion: event.serverVersion,
        });
        break;

      case "ERROR":
        projectLogger.error("SyncCoordinator", "WebSocket error", {
          message: event.message,
        });
        break;
    }
  }

  /** Run a write to the server after the ones already started. */
  private inTurn<T>(write: () => Promise<T>): Promise<T> {
    const turn = this.lastWrite.then(write);
    this.lastWrite = turn.catch(() => undefined);
    return turn;
  }

  /** One save. True when nothing was to save, or the server confirmed it. */
  private save(): Promise<boolean> {
    return this.inTurn(async () => {
      const opened = this.opened;
      if (!this.versionTracker.isDirty()) return true;
      if (
        !opened ||
        !this.editor ||
        !this.editorHoldsOpened() ||
        this.stateMachine.isSaveBlocked()
      ) {
        return false;
      }
      const { canSave, reason } = this.versionTracker.canSave();
      const expectedVersion = this.versionTracker.getExpectedVersion();
      if (!canSave || expectedVersion === null) {
        const serverVersion = this.versionTracker.getServerVersion();
        if (reason === "stale" && serverVersion !== null) {
          this.reportConflict(serverVersion);
        }
        return false;
      }

      if (this.retryTimer) clearTimeout(this.retryTimer);
      this.retryTimer = null;
      // Taken together, so the answer is matched to exactly what was sent.
      const revision = this.versionTracker.getLocalVersion();
      const request: SaveRequest = {
        projectId: opened.projectId,
        configuration: this.editor.getConfiguration(),
        expectedVersion,
      };
      this.stateMachine.send({ type: "SAVE_STARTED", version: revision });
      return this.send(opened, request, revision);
    });
  }

  private async send(
    opened: { projectId: string },
    request: SaveRequest,
    revision: number
  ): Promise<boolean> {
    const result = await saveProject(request);
    if (this.opened !== opened) return result.outcome === "saved";

    switch (result.outcome) {
      case "saved":
        this.confirmSave(result.version, revision);
        return true;

      case "conflict": {
        const server = await fetchServerProject(request.projectId);
        if (this.opened !== opened) return false;
        const holds = (configuration: Configuration) =>
          server !== null &&
          sameConfiguration(server.configuration, configuration);
        if (server && holds(request.configuration)) {
          // An earlier try landed after all, or both sides did the same.
          this.confirmSave(server.version, revision);
          return true;
        }
        if (server && this.unanswered.some(holds)) {
          // The server's newer version is this editor's own earlier save.
          this.unanswered = [];
          this.versionTracker.rebase(server.version);
          return this.send(
            opened,
            { ...request, expectedVersion: server.version },
            revision
          );
        }
        const serverVersion = server?.version ?? result.serverVersion;
        if (serverVersion !== null) {
          this.versionTracker.updateServerVersionExternal(serverVersion);
        }
        this.failure = null;
        this.stateMachine.send({ type: "SAVE_REJECTED", serverVersion });
        projectLogger.warn("SyncCoordinator", "Save rejected", {
          expectedVersion: request.expectedVersion,
          serverVersion,
        });
        return false;
      }

      case "failed": {
        const { failure } = result;
        if (["server", "unreachable", "offline"].includes(failure.kind)) {
          this.unanswered.push(request.configuration);
        }
        this.failure = failure;
        this.stateMachine.send({ type: "ERROR", error: failure.reason });
        const wait =
          RETRY_WAITS_MS[Math.min(this.failedTries, RETRY_WAITS_MS.length - 1)];
        this.failedTries++;
        this.retryTimer = setTimeout(() => void this.saveNow(), wait);
        projectLogger.error("SyncCoordinator", "Save failed", {
          ...failure,
          nextTryInMs: wait,
        });
        return false;
      }
    }
  }

  private confirmSave(version: number, revision: number): void {
    this.failure = null;
    this.failedTries = 0;
    this.unanswered = [];
    this.lastSavedAt = new Date();
    this.versionTracker.confirmSave(version, revision);
    this.stateMachine.send({
      type: "SAVE_COMPLETED",
      newVersion: version,
      pendingChanges: this.versionTracker.isDirty(),
    });
    void this.keepLocally();
    projectLogger.debug("SyncCoordinator", "Save completed", { version });
  }

  /** The page goes away with unsaved edits: keep them, and try to send them. */
  private handlePageHide(): void {
    if (!this.hasUnsavedEdits() || !this.editor || !this.editorHoldsOpened()) {
      return;
    }
    void this.keepLocally();

    const expectedVersion = this.versionTracker.getExpectedVersion();
    if (
      this.stateMachine.isSaveBlocked() ||
      !this.versionTracker.canSave().canSave ||
      expectedVersion === null
    ) {
      return;
    }
    const request: SaveRequest = {
      projectId: this.opened!.projectId,
      configuration: this.editor.getConfiguration(),
      expectedVersion,
    };
    this.unanswered.push(request.configuration);

    // Use raw fetch with keepalive for reliable delivery during page unload —
    // HttpClient uses AbortController + 60s timeout which would interfere with
    // the unload-window contract. Manually inject Authorization Bearer to
    // match HttpClient's behaviour cross-origin.
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    const accessToken = tokenManager.getAccessToken();
    if (accessToken) {
      headers["Authorization"] = `Bearer ${accessToken}`;
    }

    fetch(projectUrl(request), {
      method: "PUT",
      headers,
      body: JSON.stringify({ configuration: request.configuration }),
      keepalive: true,
      credentials: "include",
    }).catch(() => {
      // Best effort: the local copy still holds the edits
    });
  }

  private notifyListeners(): void {
    const status = this.getStatus();
    for (const listener of this.listeners) {
      try {
        listener(status);
      } catch (error) {
        console.error("[SyncCoordinator] Error in listener:", error);
      }
    }
  }
}

/** Create a new coordinator instance (for testing) */
export function createSyncCoordinator(): SyncCoordinatorImpl {
  return new SyncCoordinatorImpl();
}

// Export singleton instance
export const syncCoordinator = createSyncCoordinator();

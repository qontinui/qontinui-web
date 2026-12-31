/**
 * Version Tracker
 *
 * Implements optimistic concurrency control for project sync.
 * Tracks local, server, and base versions to detect conflicts
 * and enable conditional updates.
 *
 * Version Strategy:
 * - localVersion: The edit revision. Incremented on every local change and never
 *   lowered, so a save can tell whether an edit was made while it ran
 * - serverVersion: Last known server version (from API responses)
 * - baseVersion: Version when data was last loaded from server
 *
 * A write is considered "stale" if baseVersion !== serverVersion,
 * meaning someone else modified the data since we last loaded it.
 */

import { projectLogger } from "@/lib/project-logger";

/**
 * Version state
 */
export interface VersionState {
  /** Edit revision - incremented on every local change, never lowered */
  localVersion: number;
  /** Last known server version */
  serverVersion: number | null;
  /** Version when data was last loaded from server */
  baseVersion: number | null;
  /** Whether there are unsynced local changes */
  dirty: boolean;
  /** Timestamp of last version update */
  lastUpdatedAt: Date;
}

/**
 * Result of canSave check
 */
export interface CanSaveResult {
  canSave: boolean;
  reason?: "not_dirty" | "no_base_version" | "stale";
}

/**
 * Version tracker listener
 */
export type VersionListener = (state: VersionState) => void;

/**
 * Version Tracker implementation
 */
class VersionTrackerImpl {
  private state: VersionState = {
    localVersion: 0,
    serverVersion: null,
    baseVersion: null,
    dirty: false,
    lastUpdatedAt: new Date(),
  };

  private listeners: Set<VersionListener> = new Set();

  /**
   * Get current version state
   */
  getState(): VersionState {
    return { ...this.state };
  }

  /**
   * Mark as dirty (local change occurred)
   */
  markDirty(): void {
    this.state = {
      ...this.state,
      localVersion: this.state.localVersion + 1,
      dirty: true,
      lastUpdatedAt: new Date(),
    };
    this.notifyListeners();

    projectLogger.debug("VersionTracker", "Marked dirty", {
      localVersion: this.state.localVersion,
    });
  }

  /**
   * The server confirmed a save that carried the edits up to `revision`. An
   * edit made since then is still unsaved, so it stays dirty.
   */
  confirmSave(version: number, revision: number): void {
    this.state = {
      ...this.state,
      serverVersion: this.newest(version),
      baseVersion: version,
      dirty: this.state.localVersion !== revision,
      lastUpdatedAt: new Date(),
    };
    this.notifyListeners();

    projectLogger.debug("VersionTracker", "Save confirmed", {
      version,
      revision,
      localVersion: this.state.localVersion,
    });
  }

  /**
   * This client's own write of something other than the configuration (a
   * rename) made `version`. The edits stay as unsaved as they were.
   *
   * Such a write raises the version by one. Any other step means that somebody
   * else wrote in between, so the base stays and the next save is a conflict.
   */
  acceptOwnWrite(version: number): void {
    const own =
      this.state.baseVersion !== null && version === this.state.baseVersion + 1;
    this.state = {
      ...this.state,
      serverVersion: this.newest(version),
      baseVersion: own ? version : this.state.baseVersion,
      lastUpdatedAt: new Date(),
    };
    this.notifyListeners();
  }

  /**
   * Keep the local edits over `version`, the server's, on the next save.
   */
  rebase(version: number): void {
    this.state = {
      ...this.state,
      serverVersion: this.newest(version),
      baseVersion: version,
      lastUpdatedAt: new Date(),
    };
    this.notifyListeners();
  }

  /**
   * A project was opened, or opened again: what it is built on, and whether it
   * holds edits. A version heard of while it was fetched can be newer.
   */
  open({
    again,
    ...opened
  }: {
    again: boolean;
    baseVersion: number | null;
    serverVersion: number;
    dirty: boolean;
  }): void {
    this.state = {
      ...this.state,
      ...opened,
      serverVersion: again
        ? this.newest(opened.serverVersion)
        : opened.serverVersion,
      lastUpdatedAt: new Date(),
    };
    this.notifyListeners();
  }

  /**
   * The server has this version, or a newer one: news can come late, so a known
   * version is never lowered.
   */
  updateServerVersionExternal(version: number): void {
    const previousServerVersion = this.state.serverVersion;
    this.state = {
      ...this.state,
      serverVersion: this.newest(version),
      lastUpdatedAt: new Date(),
    };
    this.notifyListeners();

    projectLogger.debug("VersionTracker", "Server version updated (external)", {
      previousVersion: previousServerVersion,
      newVersion: version,
      isStale: this.isStale(),
    });
  }

  /**
   * Check if local changes can be saved
   * Returns detailed reason if save is not allowed
   */
  canSave(): CanSaveResult {
    // Nothing to save
    if (!this.state.dirty) {
      return { canSave: false, reason: "not_dirty" };
    }

    // Without a base version the server cannot check what a save replaces
    if (this.state.baseVersion === null) {
      return { canSave: false, reason: "no_base_version" };
    }

    // Check if our base is still current
    if (this.isStale()) return { canSave: false, reason: "stale" };

    return { canSave: true };
  }

  /**
   * Get expected version for conditional update API call
   * Returns null if no conditional update should be performed
   */
  getExpectedVersion(): number | null {
    return this.state.baseVersion;
  }

  /**
   * Whether the server's version is another one than the content is built on
   */
  isStale(): boolean {
    if (this.state.baseVersion === null || this.state.serverVersion === null) {
      return false;
    }
    return this.state.baseVersion !== this.state.serverVersion;
  }

  /**
   * Check if there are unsaved changes
   */
  isDirty(): boolean {
    return this.state.dirty;
  }

  /**
   * Get local version
   */
  getLocalVersion(): number {
    return this.state.localVersion;
  }

  /**
   * Get server version
   */
  getServerVersion(): number | null {
    return this.state.serverVersion;
  }

  /**
   * Reset to initial state
   */
  reset(): void {
    this.state = {
      localVersion: 0,
      serverVersion: null,
      baseVersion: null,
      dirty: false,
      lastUpdatedAt: new Date(),
    };
    this.notifyListeners();

    projectLogger.debug("VersionTracker", "Reset");
  }

  /**
   * Subscribe to version changes
   */
  subscribe(listener: VersionListener): () => void {
    this.listeners.add(listener);
    listener(this.getState());
    return () => {
      this.listeners.delete(listener);
    };
  }

  /** The newer of this version and the newest one known. */
  private newest(version: number): number {
    return Math.max(version, this.state.serverVersion ?? version);
  }

  /**
   * Notify all listeners
   */
  private notifyListeners(): void {
    const state = this.getState();
    for (const listener of this.listeners) {
      try {
        listener(state);
      } catch (error) {
        console.error("[VersionTracker] Error in listener:", error);
      }
    }
  }
}

/**
 * Create a new version tracker instance
 */
export function createVersionTracker(): VersionTrackerImpl {
  return new VersionTrackerImpl();
}

export type VersionTracker = VersionTrackerImpl;

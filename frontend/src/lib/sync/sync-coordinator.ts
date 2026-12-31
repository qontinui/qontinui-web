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
 * - SyncWebSocketClient: Hears of locks and of versions made elsewhere
 * - local-copy: The copy on this computer
 * - dropped-versions: What the user did not choose in a conflict
 *
 * KEY BEHAVIORS:
 * - It works for one project at a time, the one the project loader opened. With
 *   none open nothing is tracked, saved or copied.
 * - One save at a time. An edit made during a save is saved by the next one.
 * - A failed save is tried again: after growing waits, on the next edit, when
 *   the connection returns, and when the user asks. One the server refuses for
 *   what it is waits for an edit or the user.
 * - A newer version on the server is loaded when nothing here is unsaved.
 *   Otherwise it is a conflict: saving stops until the user chooses, and the
 *   version not chosen is kept on this computer.
 * - A lock pauses saving, and nothing else. When it ends, the version decides
 *   as above.
 * - News can be lost or late. So the version and the lock are compared on every
 *   connect, and asked for when a lock's time runs out. A lock that cannot be
 *   asked for still counts.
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
} from "./change-tracker";
import {
  createSyncWebSocketClient,
  type SyncWebSocketClient,
  type SyncWebSocketEvent,
  type ActiveLock,
  type ConnectionState,
} from "./sync-websocket";
import {
  countDroppedUpTo,
  deleteDroppedUpTo,
  deleteDroppedVersion,
  deleteOldestDropped,
  findNewestDropped,
  readDroppedVersion,
  writeDroppedVersion,
  type Whose,
} from "./dropped-versions";
import {
  deleteProjectCopy,
  readProjectCopies,
  sameConfiguration,
  writeProjectCopy,
  writeLastCopy,
  type Configuration,
  type ProjectCopy,
} from "./local-copy";
import { settleCopy, type CopyKey } from "./settled-copies";
import { wasStorageRefused } from "./storage-refusal";
import { announceTab, TAB_ID } from "./tabs";
import {
  fetchActiveLock,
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
  /** Whether they never can be: nothing is stored here for this project */
  storageRefused: boolean;
  /** When the server last confirmed the project */
  lastSavedAt: Date | null;
  /** Why the last save failed; null again once one succeeds */
  failure: SaveFailure | null;
  /** What holds the project, while something does. Saving waits for it. */
  lock: { operation: string; expiresAt: Date } | null;
  /** When a version made elsewhere was loaded, until the next own save */
  updatedElsewhereAt: Date | null;
  /** Whether a newer version exists that could not be loaded */
  reloadFailed: boolean;
  /**
   * Whether the choice in a conflict is about work that names no project, and
   * not about a version made elsewhere
   */
  unownedWork: boolean;
  /** Whether another tab left unsaved work here, which waits for an answer */
  leftoverWork: boolean;
  /** The version the user did not choose last, which can be restored */
  dropped: DroppedVersion | null;
  /** WebSocket connection state */
  connectionState: ConnectionState;
}

/** A version that was not chosen. */
export interface DroppedVersion {
  id: string;
  whose: Whose;
}

/**
 * What came of the user's choice. `not-kept`: the version not chosen could not
 * be stored, so nothing was done; the user can choose again without a copy.
 */
export type ChoiceResult = "done" | "not-kept" | "failed";

/**
 * Listener for sync status changes
 */
export type SyncStatusListener = (status: SyncStatus) => void;

/** The editor whose project is synced. */
export interface SyncedEditor {
  /** The project the editor holds now. */
  getProjectId: () => string | null;
  getConfiguration: () => Configuration;
  /** Take the fields that only the server knows from its configuration. */
  takeOtherFields: (configuration: Configuration) => void;
  /** The work that names no project is not the open one's. Keep it for others. */
  setAsideUnownedWork: () => Promise<void>;
  /** The work that names no project is the open one's. */
  claimUnownedWork: () => Promise<void>;
  /** Replace the whole content. It is not tracked as an edit. */
  replaceConfiguration: (configuration: Configuration) => Promise<void>;
  /**
   * Load the project from the server again. Unsaved edits are kept, except
   * those up to the revision `discardEditsUpTo`. False when that failed.
   */
  reload: (options: { discardEditsUpTo?: number }) => Promise<boolean>;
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
  /** Whether the content is work that names no project. */
  unowned?: boolean;
  /** The copy the content came from, when it is another tab's. */
  adopted?: CopyKey | null;
  /** Whether to leave this computer's copies alone, because they are damaged. */
  withoutCopies?: boolean;
  /** The other copies of tabs that are gone; as before if absent. */
  leftovers?: CopyKey[];
}

/** Waits between tries of a failed save; the last one repeats. */
const RETRY_WAITS_MS = [5_000, 10_000, 20_000, 40_000, 60_000];

/** The wait while another user holds the project's edit lock (423). */
const RETRY_LOCKED_MS = 30_000;

/** How long past its end a lock is waited for before it is asked about. */
const LOCK_GRACE_MS = 5_000;

/** The wait between two questions about the same lock. */
const LOCK_REREAD_MS = 10_000;

/** The shortest time between the local copies of two edits. */
const COPY_PAUSE_MS = 500;

class SyncCoordinatorImpl {
  // Core components
  private stateMachine: SyncStateMachine;
  private versionTracker: VersionTracker;
  private changeTracker: ChangeTracker;
  private wsClient: SyncWebSocketClient;

  // Listeners
  private listeners: Set<SyncStatusListener> = new Set();

  /** Whose session the socket uses; null when nobody is signed in. */
  private userId: string | null = null;
  private editor: SyncedEditor | null = null;

  /** The open project. A new object per open, so a late answer is told apart. */
  private opened: { projectId: string } | null = null;
  private failure: SaveFailure | null = null;
  private lastSavedAt: Date | null = null;

  /** Ends when the last write to the server that was started has ended. */
  private lastWrite: Promise<unknown> = Promise.resolve();
  /** What saves sent that got no clear answer: one of them may have landed. */
  private unanswered: Configuration[] = [];
  /** A write to the server is running. What it answers decides, not the news. */
  private writing = false;
  /** The write is a save. */
  private saving = false;
  /** What that save sent. */
  private sending: Configuration | null = null;
  /** The loader is fetching the open project again. */
  private reloading = false;
  /** That was started here, for a newer version. */
  private takingVersion = false;
  private reloadFailed = false;
  private updatedElsewhereAt: Date | null = null;
  private unowned = false;
  /** Copies whose content this tab holds: settled once its own is written. */
  private adopted: CopyKey[] = [];
  /** Copies the user is still to be asked about, one after the other. */
  private leftovers: CopyKey[] = [];
  private withoutCopies = false;
  private dropped: DroppedVersion | null = null;
  private lockTimer: ReturnType<typeof setTimeout> | null = null;

  private failedTries = 0;
  private retryTimer: ReturnType<typeof setTimeout> | null = null;

  private copyTimer: ReturnType<typeof setTimeout> | null = null;
  private lastCopy: Promise<unknown> = Promise.resolve();
  /** The edit revision of the last copy that was started. */
  private startedCopy: number | null = null;
  /** The edit revision the local copy holds; null when it has none. */
  private copiedRevision: number | null = null;

  private started = false;

  constructor() {
    this.stateMachine = createSyncStateMachine();
    this.versionTracker = createVersionTracker();
    // What cannot be saved now is saved by whatever ends the reason for it, so
    // nothing is flushed again only because time passed.
    this.changeTracker = createChangeTracker({ fallbackInterval: 0 });
    this.wsClient = createSyncWebSocketClient();
    this.changeTracker.setFlushCallback(() => this.save());

    this.setupInternalListeners();
  }

  /**
   * Start, for the signed-in user. Call it again when that changes: news of a
   * project is only for who may read it.
   */
  initialize({ userId }: { userId: string | null }): void {
    if (this.userId !== userId) this.wsClient.disconnect();
    this.userId = userId;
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
    this.reloading = false;
    this.reloadFailed = false;
    if (switched) this.forgetProject();
    this.unowned = project.unowned ?? false;
    this.withoutCopies = project.withoutCopies ?? false;
    if (project.adopted) this.adopted.push(project.adopted);
    this.leftovers = project.leftovers ?? this.leftovers;
    this.failure = null;
    this.failedTries = 0;
    this.unanswered = [];
    this.copiedRevision = this.startedCopy = null;
    this.lastSavedAt = savedAt;
    this.versionTracker.open({
      again: !switched,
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
    if (switched) {
      this.connectSocket();
      void this.findDropped();
    }
    void this.keepLocally();
    if (dirty && !conflict) void this.saveNow();

    projectLogger.info("SyncCoordinator", "Project opened", { ...project });
  }

  /** No project is open: nothing is tracked, saved or copied. */
  closeProject(): void {
    this.stopTimers();
    this.changeTracker.cancel();
    this.opened = null;
    this.reloading = false;
    this.forgetProject();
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

    if (!this.copyTimer && !this.withoutCopies) this.copyEdits();
  }

  /** Copy at once, for the page can go away at any time. While edits follow one
   *  another, the later ones wait for a moment and are copied together. */
  private copyEdits(): void {
    void this.keepLocally();
    this.copyTimer = setTimeout(() => {
      this.copyTimer = null;
      if (this.startedCopy !== this.versionTracker.getLocalVersion()) {
        this.copyEdits();
      }
    }, COPY_PAUSE_MS);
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

  /**
   * The user's answer to a conflict: these edits replace the server's version,
   * which is kept on this computer.
   */
  async keepLocalEdits({ withoutCopy = false } = {}): Promise<ChoiceResult> {
    const opened = this.opened;
    if (!opened || !this.isInConflict()) return "failed";
    const server = await fetchServerProject(opened.projectId);
    if (!server) return "failed";
    const dropped = await this.keepDropped(
      "theirs",
      server.version,
      server.configuration ?? {}
    );
    if (this.opened !== opened || !this.isInConflict()) {
      this.unkeep(dropped);
      return "failed";
    }
    if (!dropped && !withoutCopy) return "not-kept";

    const unowned = this.unowned;
    this.unowned = false;
    this.offerDropped(dropped);
    this.failure = null;
    // The user never sees these fields, so the choice is not about them.
    this.editor?.takeOtherFields(server.configuration ?? {});
    this.updatedElsewhereAt = null;
    // Based on the version that was kept. One made since is a new conflict.
    this.versionTracker.rebase(server.version);
    this.stateMachine.send({
      type: "CONFLICT_RESOLVED",
      resolution: "local",
      version: server.version,
    });
    const kept = this.keepLocally();
    if (unowned && (await kept) && this.opened === opened) {
      this.editor?.claimUnownedWork().catch((error: unknown) => {
        projectLogger.warn("SyncCoordinator", "Unowned work not claimed", {
          error: error instanceof Error ? error.message : "Unknown error",
        });
      });
    }
    await this.saveNow();
    return this.isInConflict() ? "failed" : "done";
  }

  /**
   * The user's answer to a conflict: take the server's version. These edits are
   * kept on this computer. An edit made meanwhile stops it, for it is not kept.
   */
  async loadServerVersion({ withoutCopy = false } = {}): Promise<ChoiceResult> {
    const opened = this.opened;
    if (!opened || !this.editor || !this.isInConflict()) return "failed";
    const { localVersion, baseVersion } = this.versionTracker.getState();
    const dropped = await this.keepDropped(
      "mine",
      baseVersion,
      this.editor.getConfiguration()
    );
    let setAside = true;
    if (this.unowned) {
      setAside = await this.editor.setAsideUnownedWork().then(
        () => true,
        () => false
      );
    }
    if (this.opened !== opened || !this.isInConflict()) {
      this.unkeep(dropped);
      return "failed";
    }
    if ((!dropped || !setAside) && !withoutCopy) {
      this.unkeep(dropped);
      return "not-kept";
    }

    const loaded = await this.editor.reload({ discardEditsUpTo: localVersion });
    // The content was replaced only if the project was opened anew. It is not
    // with an edit made meanwhile, whatever a lock makes of the state.
    if (
      !loaded ||
      this.opened === opened ||
      this.opened?.projectId !== opened.projectId
    ) {
      this.unkeep(dropped);
      return "failed";
    }
    this.offerDropped(dropped);
    this.updatedElsewhereAt = null;
    this.notifyListeners();
    return "done";
  }

  /**
   * Bring back the version that was not chosen. It is an edit like any other,
   * and what it replaces is kept in its place.
   */
  async restoreDropped({ withoutCopy = false } = {}): Promise<ChoiceResult> {
    const { opened, dropped } = this;
    if (!opened || !dropped || !this.editor) return "failed";
    let record;
    try {
      record = await readDroppedVersion(dropped.id);
    } catch {
      return "failed";
    }
    if (this.opened !== opened) return "failed";
    if (!record) {
      // Another tab deleted it. What that left is offered instead.
      if (this.dropped === dropped) {
        this.dropped = null;
        await this.findDropped();
      }
      return "failed";
    }
    return this.replaceContent(
      record.configuration,
      dropped.whose === "mine" ? "theirs" : "mine",
      withoutCopy
    );
  }

  /** What `deleteDropped` would delete; null when that cannot be told. */
  async countDropped(): Promise<{ upTo: string; count: number } | null> {
    const { opened, dropped } = this;
    if (!opened || !dropped) return null;
    try {
      const count = await countDroppedUpTo(opened.projectId, dropped.id);
      return { upTo: dropped.id, count };
    } catch {
      return null;
    }
  }

  /**
   * The user does not want the kept versions any more, up to the one that
   * `countDropped` named. True when they are gone.
   */
  async deleteDropped(upTo: string): Promise<boolean> {
    const { opened } = this;
    if (!opened) return false;
    try {
      await deleteDroppedUpTo(opened.projectId, upTo);
    } catch {
      return false;
    }
    if (this.dropped?.id === upTo) this.dropped = null;
    this.notifyListeners();
    return true;
  }

  /**
   * The user's answer about work another tab left: it replaces the content,
   * which is kept on this computer.
   */
  async useLeftover({ withoutCopy = false } = {}): Promise<ChoiceResult> {
    const { opened } = this;
    const copy = await this.readLeftover();
    if (!copy || this.opened !== opened) return "failed";
    return this.replaceContent(
      copy.configuration,
      "mine",
      withoutCopy,
      // Its record goes once these edits are in this tab's own.
      () => {
        this.adopted.push(copy);
        this.answered(copy);
      }
    );
  }

  /**
   * The user's answer about work another tab left: the content stays. The work
   * can still be restored.
   */
  async declineLeftover({ withoutCopy = false } = {}): Promise<ChoiceResult> {
    const { opened } = this;
    const copy = await this.readLeftover();
    if (!copy || this.opened !== opened) return "failed";
    const dropped = await this.keepDropped(
      "theirs",
      copy.baseVersion,
      copy.configuration
    );
    if (this.opened !== opened) {
      this.unkeep(dropped);
      return "failed";
    }
    if (!dropped && !withoutCopy) return "not-kept";
    this.offerDropped(dropped);
    this.answered(copy);
    this.notifyListeners();
    await settleCopy(copy).catch(() => undefined);
    return "done";
  }

  /**
   * Compare the server's version with the one the content is built on, and do
   * what follows from it. While something runs that will change either, this
   * waits: whatever ends it compares again.
   */
  async checkVersion(): Promise<void> {
    if (
      !this.opened ||
      this.writing ||
      this.reloading ||
      this.takingVersion ||
      this.stateMachine.isLocked() ||
      this.isInConflict() ||
      !this.versionTracker.isStale()
    ) {
      return;
    }
    if (!this.versionTracker.isDirty()) return this.takeServerVersion();
    if (this.unanswered.length === 0) {
      this.reportConflict(this.versionTracker.getServerVersion()!);
      return;
    }
    // With a save unanswered the newer version can be that save. Its next try,
    // which is already on its way, finds out. After a refusal there is none.
    if (this.failure?.kind !== "refused") return;
    const { opened, failure } = this;
    const server = await fetchServerProject(opened.projectId);
    if (!server || this.opened !== opened || this.failure !== failure) return;
    if (this.writing || this.reloading || this.stateMachine.isLocked()) return;
    if (
      this.unanswered.some((sent) =>
        sameConfiguration(server.configuration, sent)
      )
    ) {
      this.unanswered = [];
      this.versionTracker.rebase(server.version);
    } else {
      this.reportConflict(server.version);
    }
  }

  /**
   * A reload of the open project starts. Edits stay tracked, and saving waits
   * until `openProject` or `endReload`. A running save ends first.
   */
  async beginReload(): Promise<{ hadConflict: boolean }> {
    this.reloading = true;
    let write;
    do {
      write = this.lastWrite;
      await write;
    } while (write !== this.lastWrite);
    const hadConflict = this.isInConflict();
    this.stateMachine.send({ type: "RELOAD_STARTED" });
    return { hadConflict };
  }

  /** The reload left the content as it was: go on from there. */
  endReload({ conflict }: { conflict: boolean }): void {
    this.reloading = false;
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
    this.reloading = false;
    this.versionTracker.updateServerVersionExternal(serverVersion);
    this.stateMachine.send({
      type: "CONFLICT_DETECTED",
      localVersion: this.versionTracker.getLocalVersion(),
      serverVersion,
    });
  }

  /**
   * Bring the local copy up to date now: the unsaved edits, or none. True when
   * every edit made so far is in it, or on the server.
   */
  async keepLocally(): Promise<boolean> {
    if (this.copyTimer) clearTimeout(this.copyTimer);
    this.copyTimer = null;
    const opened = this.opened;
    if (!opened || !this.editor || !this.editorHoldsOpened()) return false;
    if (this.withoutCopies) return false;
    const { localVersion, dirty } = this.versionTracker.getState();
    this.startedCopy = localVersion;
    const copy = this.takeCopy();
    const adopted = this.adopted.filter(
      ({ projectId }) => projectId === opened.projectId
    );
    // One after the other, so an older copy never replaces a newer one.
    const writing = this.lastCopy.then(() =>
      dirty ? writeProjectCopy(copy) : deleteProjectCopy(copy)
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
    // Their edits are in this tab's copy now, or on the server.
    for (const copy of adopted) {
      this.adopted = this.adopted.filter((other) => other !== copy);
      settleCopy(copy).catch(() => {
        // Not deleted. It is remembered as settled all the same.
      });
    }
    if (this.opened !== opened) return false;
    this.copiedRevision = localVersion;
    this.notifyListeners();
    return this.versionTracker.getLocalVersion() === localVersion;
  }

  /** The open project as the editor holds it now. */
  private takeCopy(): ProjectCopy {
    const unanswered = [...this.unanswered, this.sending].filter(
      (sent) => sent !== null
    );
    return {
      projectId: this.opened!.projectId,
      tabId: TAB_ID,
      baseVersion: this.versionTracker.getExpectedVersion(),
      unowned: this.unowned,
      configuration: this.editor!.getConfiguration(),
      sent: [...new Set([...unanswered.slice(0, 1), ...unanswered.slice(-1)])],
      writtenAt: Date.now(),
    };
  }

  /** Counts the edits. */
  getEditRevision(): number {
    return this.versionTracker.getLocalVersion();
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
      storageRefused: this.withoutCopies || wasStorageRefused(),
      lastSavedAt: this.lastSavedAt,
      failure: this.failure,
      lock:
        context.activeOperation !== null && context.lockExpiresAt !== null
          ? {
              operation: context.activeOperation,
              expiresAt: context.lockExpiresAt,
            }
          : null,
      updatedElsewhereAt: this.updatedElsewhereAt,
      reloadFailed: this.reloadFailed,
      unownedWork: this.unowned,
      leftoverWork: this.leftovers.length > 0,
      dropped: this.dropped,
      connectionState: this.wsClient.getConnectionState(),
    };
  }

  // Private methods

  /** Timers and window listeners, once for the life of the page. */
  private start(): void {
    if (this.started) return;
    this.started = true;
    announceTab();
    this.changeTracker.start();
    if (typeof window === "undefined") return;
    // `pagehide` and not `beforeunload`: the page may still stay after the
    // latter, when the user answers the browser's prompt with "stay".
    window.addEventListener("pagehide", () => this.handlePageHide());
    // While the user reads the prompt there is time for the copy.
    window.addEventListener("beforeunload", () => {
      if (this.hasUnsavedEdits()) void this.keepLocally();
    });
    window.addEventListener("online", () => {
      if (this.failure) void this.saveNow();
      else if (this.reloadFailed) void this.checkVersion();
    });
  }

  private connectSocket(): void {
    if (!this.opened || this.userId === null) return;
    this.wsClient.connect(this.opened.projectId);
  }

  private isInConflict(): boolean {
    return this.stateMachine.getState() === "conflict";
  }

  /** What was known of the project that was open. */
  private forgetProject(): void {
    if (this.lockTimer) clearTimeout(this.lockTimer);
    this.lockTimer = null;
    this.reloadFailed = false;
    this.updatedElsewhereAt = null;
    this.dropped = null;
    this.unowned = false;
    this.leftovers = [];
  }

  /** The version not chosen on an earlier visit can still be restored. */
  private async findDropped(): Promise<void> {
    const { opened } = this;
    const found = await findNewestDropped(opened!.projectId).catch(() => null);
    // By the project: its content can have been loaded again meanwhile.
    if (this.opened?.projectId !== opened!.projectId || this.dropped) return;
    this.dropped = found;
    this.notifyListeners();
  }

  /** The other tab's work that is asked about now; null when it is gone. */
  private async readLeftover() {
    const { opened } = this;
    const asked = this.leftovers[0];
    if (!opened || !asked) return null;
    let copies;
    try {
      copies = await readProjectCopies(opened.projectId);
    } catch {
      return null;
    }
    const copy = copies.find(({ tabId }) => tabId === asked.tabId);
    if (!copy && this.leftovers[0] === asked) {
      this.leftovers = this.leftovers.slice(1);
      this.notifyListeners();
    }
    return copy ?? null;
  }

  /**
   * Replace the content by one the user chose, as an edit like any other. What
   * it replaces is kept as `whose`. `onReplaced` runs once the content is there:
   * content the editor cannot open changes nothing.
   */
  private async replaceContent(
    configuration: Configuration,
    whose: Whose,
    withoutCopy: boolean,
    onReplaced?: () => void
  ): Promise<ChoiceResult> {
    const { opened } = this;
    const editor = this.editor!;
    const { localVersion, baseVersion } = this.versionTracker.getState();
    const replaced = await this.keepDropped(
      whose,
      baseVersion,
      editor.getConfiguration()
    );
    if (
      this.opened !== opened ||
      this.versionTracker.getLocalVersion() !== localVersion ||
      this.stateMachine.isSaveBlocked()
    ) {
      this.unkeep(replaced);
      return "failed";
    }
    if (!replaced && !withoutCopy) return "not-kept";

    try {
      await editor.replaceConfiguration(configuration);
    } catch (error) {
      projectLogger.error("SyncCoordinator", "Version not readable", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
      this.unkeep(replaced);
      return "failed";
    }
    onReplaced?.();
    this.offerDropped(replaced);
    this.trackChange({
      entityType: "settings",
      entityId: "restored-version",
      changeType: "update",
      timestamp: Date.now(),
    });
    await this.saveNow();
    return "done";
  }

  /** The choice is final: this is the version that can be restored now. */
  private offerDropped(dropped: DroppedVersion | null): void {
    this.dropped = dropped;
    deleteOldestDropped(this.opened!.projectId).catch(() => undefined);
  }

  /** The user has decided about that copy. */
  private answered(copy: CopyKey): void {
    this.leftovers = this.leftovers.filter(({ tabId }) => tabId !== copy.tabId);
  }

  /** The choice came to nothing, so what was kept for it is not needed. */
  private unkeep(dropped: DroppedVersion | null): void {
    if (dropped) deleteDroppedVersion(dropped.id).catch(() => undefined);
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
    projectLogger.info("SyncCoordinator", "Heard from the server", {
      ...event,
    });
    switch (event.type) {
      case "CONNECTED":
        this.versionTracker.updateServerVersionExternal(event.version);
        if (event.activeLock) this.holdLock(event.activeLock);
        // Released while nobody was listening.
        else if (this.stateMachine.isLocked()) this.endLock(event.version);
        else void this.checkVersion();
        break;

      case "LOCK_ACQUIRED":
        this.holdLock(event);
        break;

      case "LOCK_RELEASED":
        this.versionTracker.updateServerVersionExternal(event.newVersion);
        if (this.stateMachine.getContext().activeLockId === event.lockId) {
          this.endLock(event.newVersion);
        } else {
          void this.checkVersion();
        }
        break;

      case "VERSION_UPDATED":
        this.versionTracker.updateServerVersionExternal(event.version);
        void this.checkVersion();
        break;

      case "ERROR":
        // The close that follows says what to do.
        break;
    }
  }

  /** Something holds the project: saving waits until it ends. */
  private holdLock(
    { lockId, operation, expiresAt }: ActiveLock,
    minimumWait = 0
  ): void {
    const end = new Date(expiresAt);
    this.stateMachine.send({
      type: "LOCK_ACQUIRED",
      lockId,
      operation,
      expiresAt: end,
    });
    this.askAboutLock(
      Math.max(end.getTime() + LOCK_GRACE_MS - Date.now(), minimumWait)
    );
  }

  /** Its release can have been missed, or its owner can have crashed. */
  private askAboutLock(wait: number): void {
    if (this.lockTimer) clearTimeout(this.lockTimer);
    this.lockTimer = setTimeout(() => void this.readLock(), wait);
  }

  private async readLock(): Promise<void> {
    const { projectId, activeLockId } = this.stateMachine.getContext();
    if (projectId === null || activeLockId === null) return;
    const lock = await fetchActiveLock(projectId);
    const server = lock === null ? await fetchServerProject(projectId) : null;
    const now = this.stateMachine.getContext();
    // The socket was faster.
    if (now.projectId !== projectId || now.activeLockId !== activeLockId) {
      return;
    }
    if (lock === "no-project") {
      // Deleted, or not this user's any more: the next save says so.
      this.endLock(this.versionTracker.getServerVersion()!);
    } else if (lock) this.holdLock(lock, LOCK_REREAD_MS);
    else if (server) this.endLock(server.version);
    else this.askAboutLock(LOCK_REREAD_MS);
  }

  private endLock(serverVersion: number): void {
    const { activeLockId } = this.stateMachine.getContext();
    if (activeLockId === null) return;
    if (this.lockTimer) clearTimeout(this.lockTimer);
    this.lockTimer = null;
    this.versionTracker.updateServerVersionExternal(serverVersion);
    const dirty = this.versionTracker.isDirty();
    this.stateMachine.send({
      type: "LOCK_RELEASED",
      lockId: activeLockId,
      to: this.saving
        ? "saving"
        : this.reloading
          ? "reloading"
          : dirty
            ? "editing"
            : "idle",
    });
    if (dirty) void this.saveNow();
    else void this.checkVersion();
  }

  /** A newer version, and nothing unsaved here: load it. */
  private async takeServerVersion(): Promise<void> {
    const { projectId } = this.opened!;
    const { baseVersion, serverVersion } = this.versionTracker.getState();
    this.takingVersion = true;
    try {
      await this.editor?.reload({});
    } finally {
      this.takingVersion = false;
    }
    if (this.opened?.projectId !== projectId) return;
    const now = this.versionTracker.getState();
    // Asked again only for a version announced since, or by the user: neither a
    // failure nor a server that answers with less than it announced may loop.
    this.reloadFailed =
      this.versionTracker.isStale() &&
      !now.dirty &&
      now.serverVersion === serverVersion;
    if (!this.reloadFailed && now.baseVersion !== baseVersion) {
      this.updatedElsewhereAt = new Date();
    }
    this.notifyListeners();
    if (!this.reloadFailed) await this.checkVersion();
  }

  /** Store a version that is about to be replaced; null when that failed. */
  private async keepDropped(
    whose: DroppedVersion["whose"],
    version: number | null,
    configuration: Configuration
  ): Promise<DroppedVersion | null> {
    try {
      const id = await writeDroppedVersion({
        projectId: this.opened!.projectId,
        version,
        whose,
        droppedAt: Date.now(),
        configuration,
      });
      return { id, whose };
    } catch (error) {
      projectLogger.warn("SyncCoordinator", "Dropped version not kept", {
        error: error instanceof Error ? error.message : "Unknown error",
      });
      return null;
    }
  }

  /** Run a write to the server after the ones already started. */
  private inTurn<T>(write: () => Promise<T>): Promise<T> {
    const turn = this.lastWrite.then(async () => {
      this.writing = true;
      try {
        return await write();
      } finally {
        this.writing = false;
      }
    });
    this.lastWrite = turn.catch(() => undefined);
    // News that came meanwhile, this write's own echo included, is compared
    // with what the server answered.
    void this.lastWrite.then(() => this.checkVersion());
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
      // The newer version can be an earlier save of this editor whose answer was
      // lost. The server's refusal then sorts it out.
      const perhapsOwn = reason === "stale" && this.unanswered.length > 0;
      if ((!canSave && !perhapsOwn) || expectedVersion === null) {
        const serverVersion = this.versionTracker.getServerVersion();
        if (serverVersion !== null) this.reportConflict(serverVersion);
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
      this.saving = true;
      this.sending = request.configuration;
      try {
        return await this.send(opened, request, revision);
      } finally {
        this.saving = false;
        this.sending = null;
      }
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
        projectLogger.error("SyncCoordinator", "Save failed", { ...failure });
        // What the server refuses once it refuses again. The next edit, or the
        // user, tries again.
        if (failure.kind === "refused") return false;
        const wait =
          failure.kind === "locked"
            ? RETRY_LOCKED_MS
            : RETRY_WAITS_MS[
                Math.min(this.failedTries++, RETRY_WAITS_MS.length - 1)
              ];
        this.retryTimer = setTimeout(() => void this.saveNow(), wait);
        return false;
      }
    }
  }

  private confirmSave(version: number, revision: number): void {
    this.failure = null;
    this.failedTries = 0;
    this.unanswered = [];
    this.updatedElsewhereAt = null;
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
    // The database may not get to it before the page is gone.
    if (!this.withoutCopies && !wasStorageRefused()) {
      writeLastCopy(this.takeCopy());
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

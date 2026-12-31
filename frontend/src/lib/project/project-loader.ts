/**
 * Project Loader Service
 *
 * Opens a project: it saves the one that is open, fetches the other, decides
 * between the server's content and the copy on this computer
 * (`decideOpen`), and hands the result to the store and to the sync.
 *
 * The store's project, the loaded project and the sync's project are set here,
 * together, and nowhere else. After a failed load none of them is set, so
 * nothing can be saved into a project that was never read.
 */

import { projectService } from "@/services/service-factory";
import {
  persistProjectRows,
  resetStore,
  useAutomationStore,
} from "@/stores/automation";
import { hydrateFromIndexedDB } from "@/stores/automation/middleware/persistence";
import { syncCoordinator } from "@/lib/sync";
import { startAutomationEditTracking } from "@/lib/sync/automation-edit-tracking";
import {
  decideOpen,
  readProjectCopy,
  sameConfiguration,
  type Configuration,
  type OpenDecision,
  type ProjectCopy,
} from "@/lib/sync/local-copy";
import { projectLogger } from "@/lib/project-logger";
import {
  createLoadingStateMachine,
  type LoadingStateMachine,
  type LoadingContext,
  type StateListener,
} from "./loading-state-machine";
import { validateProjectId } from "./project-validator";

/**
 * Project data structure from backend
 */
export interface ProjectData {
  id: string;
  name: string;
  /** Server version for optimistic concurrency control */
  version: number;
  configuration: Configuration | null;
  updatedAt: Date | null;
}

/**
 * Project loader configuration
 */
export interface ProjectLoaderConfig {
  /** Maximum retries on error */
  maxRetries: number;
  /** Delay between retries (ms) */
  retryDelay: number;
}

const DEFAULT_CONFIG: ProjectLoaderConfig = {
  maxRetries: 2,
  retryDelay: 1000,
};

export interface LoadOptions {
  /** Fetch the project even when it is loaded, and prefer the server's. */
  force?: boolean;
  /**
   * Drop the unsaved edits of this project up to this edit revision, and only
   * ever on the user's word. With an edit made after it, nothing is dropped.
   */
  discardEditsUpTo?: number;
}

/** `reason` is a sentence to show. */
export type SwitchResult = { ok: true } | { ok: false; reason: string };

type LocalContent = Pick<
  ProjectCopy,
  "baseVersion" | "dirty" | "configuration"
> & { legacy?: boolean };

const NOT_LOADED = "The project could not be loaded.";

/**
 * Project Loader Service
 */
class ProjectLoaderService {
  private stateMachine: LoadingStateMachine;
  private config: ProjectLoaderConfig;
  private loadedProjectId: string | null = null;
  /** The load that is running. One at a time; the next one waits. */
  private running: { key: string; result: Promise<SwitchResult> } | null = null;

  constructor(config: Partial<ProjectLoaderConfig> = {}) {
    this.stateMachine = createLoadingStateMachine();
    this.config = { ...DEFAULT_CONFIG, ...config };
    syncCoordinator.setEditor({
      getProjectId: () => useAutomationStore.getState().projectId,
      getConfiguration: () => useAutomationStore.getState().getConfiguration(),
      replaceConfiguration: (configuration) => {
        const { projectName, loadConfiguration } =
          useAutomationStore.getState();
        return loadConfiguration({ ...configuration, name: projectName });
      },
      reload: ({ discardEditsUpTo }) =>
        this.reload({ force: true, discardEditsUpTo }),
    });
    startAutomationEditTracking();
  }

  /**
   * Get current loading context
   */
  getContext(): LoadingContext {
    return this.stateMachine.getContext();
  }

  /**
   * Get the ID of the currently loaded project
   */
  getLoadedProjectId(): string | null {
    return this.loadedProjectId;
  }

  /**
   * Subscribe to state changes
   */
  subscribe(listener: StateListener): () => void {
    return this.stateMachine.subscribe(listener);
  }

  /**
   * Load a project whose address is already open. The project that was open is
   * saved first; when that fails, its edits must at least be in the local copy.
   */
  async load(projectId: string, options: LoadOptions = {}): Promise<boolean> {
    return (await this.run(projectId, { ...options, mustSave: false })).ok;
  }

  /**
   * Switch to another project before its address is opened. The current one
   * stays open when its edits cannot be saved or the other cannot be loaded.
   */
  async switchTo(projectId: string): Promise<SwitchResult> {
    return this.run(projectId, { mustSave: true });
  }

  /**
   * Load the current project again
   */
  async reload(options: LoadOptions = { force: true }): Promise<boolean> {
    const projectId = this.loadedProjectId;
    if (!projectId) return false;
    const result = await this.run(projectId, {
      ...options,
      mustSave: false,
      reloadOnly: true,
    });
    return result.ok;
  }

  /** The project is gone (deleted): close it if it is the loaded one. */
  forget(projectId: string): void {
    if (this.loadedProjectId !== projectId) return;
    this.close();
    this.stateMachine.send({ type: "RESET" });
  }

  private async run(
    requestedId: string,
    options: LoadOptions & {
      mustSave: boolean;
      /** Not when another project was opened meanwhile. */
      reloadOnly?: boolean;
    }
  ): Promise<SwitchResult> {
    const projectId = requestedId.trim();
    const key = JSON.stringify([
      projectId,
      !!options.force,
      options.discardEditsUpTo ?? null,
    ]);
    while (this.running) {
      if (this.running.key === key) return this.running.result;
      await this.running.result;
    }
    if (options.reloadOnly && this.loadedProjectId !== projectId) {
      return { ok: false, reason: NOT_LOADED };
    }
    if (!options.force && this.loadedProjectId === projectId) {
      return { ok: true };
    }
    const result = this.open(projectId, options).finally(() => {
      this.running = null;
      // The project can have changed again while it was fetched.
      void syncCoordinator.checkVersion();
    });
    this.running = { key, result };
    return result;
  }

  private async open(
    projectId: string,
    {
      force = false,
      discardEditsUpTo,
      mustSave,
    }: LoadOptions & { mustSave: boolean }
  ): Promise<SwitchResult> {
    const previousId = this.loadedProjectId;
    const reloading = previousId === projectId;
    projectLogger.projectLoader("Starting project load", {
      projectId,
      previousId,
      force,
    });

    /** Whether the project that is left can be left without losing an edit. */
    const canLeave = async (): Promise<boolean> => {
      const settled = () =>
        !syncCoordinator.hasUnsavedEdits() ||
        (!mustSave && syncCoordinator.getStatus().keptLocally);
      if (previousId === null || reloading) return true;
      if (await syncCoordinator.saveNow()) return true;
      if (!mustSave) await syncCoordinator.keepLocally();
      return settled();
    };
    const stay = (reason: string): SwitchResult => {
      this.stateMachine.send({ type: "STAYED", projectId: previousId! });
      return { ok: false, reason };
    };

    this.stateMachine.send({ type: "LOAD", projectId });
    this.stateMachine.send({
      type: "VALIDATED",
      projectId,
      previousProjectId: previousId,
    });

    const hadConflict = reloading
      ? (await syncCoordinator.beginReload()).hadConflict
      : false;
    if (!(await canLeave())) return stay(this.whyNotSaved());
    this.stateMachine.send({ type: "CURRENT_SAVED" });

    let server: ProjectData;
    let local: LocalContent | null = null;
    try {
      server = await this.fetchProject(projectId);
      if (!reloading) local = await this.readLocal(server);
    } catch (error) {
      projectLogger.error("ProjectLoader", "Project load failed", {
        projectId,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      if (reloading) {
        syncCoordinator.endReload({ conflict: hadConflict });
        return stay(NOT_LOADED);
      }
      if (previousId !== null && mustSave) return stay(NOT_LOADED);
      if (!(await canLeave())) return stay(this.whyNotSaved());
      return this.fail();
    }

    // Edits can have been made while the project was fetched.
    const discard = discardEditsUpTo === syncCoordinator.getEditRevision();
    if (reloading && !discard && syncCoordinator.hasUnsavedEdits()) {
      const mine = useAutomationStore.getState().getConfiguration();
      if (!sameConfiguration(mine, server.configuration)) {
        if (server.version === syncCoordinator.getBaseVersion()) {
          syncCoordinator.endReload({ conflict: false });
        } else {
          syncCoordinator.reportConflict(server.version);
        }
        this.stateMachine.send({ type: "STAYED", projectId });
        return { ok: true };
      }
    }
    if (!(await canLeave())) return stay(this.whyNotSaved());

    if (force && local?.baseVersion && !local.dirty) {
      local = null;
    }
    this.stateMachine.send({ type: "FETCHED" });
    try {
      await this.hydrate(server, local, decideOpen(server, local));
    } catch (error) {
      projectLogger.error("ProjectLoader", "Project not readable", {
        projectId,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      return this.fail();
    }
    this.stateMachine.send({ type: "HYDRATED" });
    return { ok: true };
  }

  /**
   * Replace the store's content and open the project in the sync. No timer,
   * event or answer can run between the two, so nothing of the project before
   * is ever tracked, saved or copied as this one's.
   */
  private async hydrate(
    server: ProjectData,
    local: LocalContent | null,
    decision: OpenDecision
  ): Promise<void> {
    if (this.loadedProjectId !== server.id) syncCoordinator.closeProject();
    const configuration =
      decision.source === "copy" ? local!.configuration : server.configuration;

    const store = useAutomationStore.getState();
    await store.loadConfiguration({ ...configuration, name: server.name });
    store.setProjectName(server.name);
    store.setProjectId(server.id);
    this.loadedProjectId = server.id;
    syncCoordinator.openProject({
      projectId: server.id,
      baseVersion: decision.baseVersion,
      serverVersion: server.version,
      dirty: decision.dirty,
      conflict: decision.conflict,
      savedAt: server.updatedAt,
    });

    persistProjectRows().catch((error: unknown) => {
      projectLogger.warn("ProjectLoader", "Browse rows not written", {
        projectId: server.id,
        error: error instanceof Error ? error.message : "Unknown error",
      });
    });
    projectLogger.projectLoader("Store hydrated", {
      projectId: server.id,
      version: server.version,
      ...decision,
    });
  }

  /** No project is loaded now, and the store holds nothing of one. */
  private close(): void {
    if (this.loadedProjectId !== null) resetStore();
    this.loadedProjectId = null;
    syncCoordinator.closeProject();
  }

  private fail(): SwitchResult {
    this.close();
    this.stateMachine.send({ type: "ERROR", error: NOT_LOADED });
    return { ok: false, reason: NOT_LOADED };
  }

  private whyNotSaved(): string {
    const { state, failure, lock } = syncCoordinator.getStatus();
    if (lock) {
      return "Another change to this project is running. The changes here are saved when it ends.";
    }
    if (state === "conflict") {
      return "This project changed elsewhere. Choose which version to keep first.";
    }
    return failure
      ? `Not saved: ${failure.reason}.`
      : "The changes in this project are not saved yet.";
  }

  /**
   * Fetch project from backend, and try again when that fails
   */
  private async fetchProject(projectId: string): Promise<ProjectData> {
    const validation = validateProjectId(projectId);
    if (!validation.isValid) throw new Error(validation.error ?? "Invalid ID");

    for (let retries = 0; ; retries++) {
      try {
        const project = await projectService.getProject(projectId);
        const updatedAt = new Date(project.updated_at);
        return {
          id: projectId,
          name: project.name,
          version: project.version,
          configuration: project.configuration ?? null,
          updatedAt: Number.isNaN(updatedAt.getTime()) ? null : updatedAt,
        };
      } catch (error) {
        if (retries >= this.config.maxRetries) throw error;
        await new Promise((resolve) =>
          setTimeout(resolve, this.config.retryDelay)
        );
      }
    }
  }

  /**
   * What this computer holds of the project. Without a copy record, the browse
   * rows can still hold edits from before copies had a version.
   */
  private async readLocal(server: ProjectData): Promise<LocalContent | null> {
    try {
      const copy = await readProjectCopy(server.id);
      if (copy) return copy;

      const rows = await hydrateFromIndexedDB(server.name);
      const ofThisProject = <T extends object>(items: T[] | undefined): T[] =>
        (items ?? []).flatMap((item) => {
          const { projectId: owner, ...content } = item as T & {
            projectId?: string | null;
          };
          return owner == null || owner === server.id ? [content as T] : [];
        });
      const kept = {
        workflows: ofThisProject(rows.workflows),
        states: ofThisProject(rows.states),
        transitions: ofThisProject(rows.transitions),
        images: ofThisProject(rows.images),
      };
      if (Object.values(kept).every((items) => items.length === 0)) return null;
      const serverScreenshots = server.configuration?.screenshots;
      const configuration = { ...server.configuration, ...kept };
      if (!Array.isArray(serverScreenshots) || serverScreenshots.length === 0) {
        Object.assign(configuration, { screenshots: rows.screenshots ?? [] });
      }
      return { baseVersion: null, dirty: true, configuration, legacy: true };
    } catch (error) {
      projectLogger.warn("ProjectLoader", "Local copy not readable", {
        projectId: server.id,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      return null;
    }
  }
}

// Singleton instance
let loaderInstance: ProjectLoaderService | null = null;

/**
 * Get the project loader service instance
 */
export function getProjectLoader(): ProjectLoaderService {
  if (!loaderInstance) {
    loaderInstance = new ProjectLoaderService();
  }
  return loaderInstance;
}

/**
 * Create a new project loader instance (for testing)
 */
export function createProjectLoader(
  config?: Partial<ProjectLoaderConfig>
): ProjectLoaderService {
  return new ProjectLoaderService(config);
}

export type { ProjectLoaderService };

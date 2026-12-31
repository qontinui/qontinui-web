/**
 * Project Loader Service
 *
 * Opens a project: it saves the one that is open, fetches the other, decides
 * between the server's content and the unsaved work on this computer
 * (`decideOpen`), and hands the result to the store and to the sync.
 *
 * The store's project, the loaded project and the sync's project are set here,
 * together, and nowhere else. After a failed load none of them is set, so
 * nothing can be saved into a project that was never read.
 */

import { projectService } from "@/services/service-factory";
import {
  leaveProjectRows,
  persistProjectRows,
  resetStore,
  useAutomationStore,
} from "@/stores/automation";
import { otherConfigurationFields } from "@/stores/automation/configuration";
import { syncCoordinator } from "@/lib/sync";
import { startAutomationEditTracking } from "@/lib/sync/automation-edit-tracking";
import {
  decideOpen,
  deleteProjectCopy,
  isEmptyConfiguration,
  readProjectCopies,
  sameConfiguration,
  type Configuration,
  type ProjectCopy,
} from "@/lib/sync/local-copy";
import { isSettled, type CopyKey } from "@/lib/sync/settled-copies";
import { isStorageRefused } from "@/lib/sync/storage-refusal";
import { openTabs, TAB_ID } from "@/lib/sync/tabs";
import {
  forgetUnownedWork,
  readUnownedWork,
  setAsideUnownedWork,
} from "@/lib/sync/unowned-work";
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
  /**
   * Open the server's content although the unsaved work on this computer cannot
   * be read. Until the page is reloaded, that storage is left alone for this
   * project: what is in it may be readable another time.
   */
  withoutLocalWork?: boolean;
}

/** `reason` is a sentence to show. */
export type SwitchResult =
  | { ok: true }
  | {
      ok: false;
      reason: string;
      /** Where the user can choose how to go on, when there is a choice. */
      chooseAt?: string;
    };

/** Unsaved work this computer holds of a project. */
interface LocalWork {
  content: (Parameters<typeof decideOpen>[1] & object) | null;
  /** The copy it is from, when that is another tab's. */
  adopted: ProjectCopy | null;
  /** The other copies, which the user is asked about. */
  leftovers: CopyKey[];
}

const NO_WORK: LocalWork = { content: null, adopted: null, leftovers: [] };

const copyKey = ({ projectId, tabId }: CopyKey): string =>
  `${projectId}:${tabId}`;

const NOT_LOADED = "The project could not be loaded.";
const LOCAL_UNREADABLE =
  "Unsaved work of it on this computer could not be read.";

/**
 * Project Loader Service
 */
class ProjectLoaderService {
  private stateMachine: LoadingStateMachine;
  private config: ProjectLoaderConfig;
  private loadedProjectId: string | null = null;
  /** When the copies were written that this page has already offered. */
  private offered = new Map<string, number>();
  /** Projects the user opened although their unsaved work was unreadable. */
  private withoutLocal = new Set<string>();
  /** The load that is running. One at a time; the next one waits. */
  private running: { key: string; result: Promise<SwitchResult> } | null = null;

  constructor(config: Partial<ProjectLoaderConfig> = {}) {
    this.stateMachine = createLoadingStateMachine();
    this.config = { ...DEFAULT_CONFIG, ...config };
    syncCoordinator.setEditor({
      getProjectId: () => useAutomationStore.getState().projectId,
      getConfiguration: () => useAutomationStore.getState().getConfiguration(),
      takeOtherFields: (configuration) =>
        useAutomationStore.setState({
          otherFields: otherConfigurationFields(configuration),
        }),
      setAsideUnownedWork: async () => {
        const { projectId, projectName } = useAutomationStore.getState();
        if (projectId === null) return;
        if (await this.isOnlyProjectNamed(projectName, projectId)) {
          await forgetUnownedWork(projectName);
        } else {
          await setAsideUnownedWork(projectName, projectId);
        }
      },
      claimUnownedWork: async () => {
        await persistProjectRows();
        await forgetUnownedWork(useAutomationStore.getState().projectName);
      },
      replaceConfiguration: async (configuration) => {
        const { projectName, otherFields, loadConfiguration } =
          useAutomationStore.getState();
        await loadConfiguration({ ...configuration, name: projectName });
        // Not what the user chose between, so the latest known stay.
        useAutomationStore.setState({ otherFields });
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
      !!options.withoutLocalWork,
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
      withoutLocalWork = false,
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
    const stay = (reason: string): SwitchResult & { ok: false } => {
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
    try {
      server = await this.fetchProject(projectId);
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

    if (withoutLocalWork) this.withoutLocal.add(projectId);
    let local = NO_WORK;
    // Unsaved edits in the editor come first, and so does the user's choice.
    let readAll = !(
      reloading &&
      (discardEditsUpTo !== undefined || syncCoordinator.hasUnsavedEdits())
    );
    if (readAll) {
      try {
        local = await this.readLocal(server, reloading);
      } catch (error) {
        projectLogger.error("ProjectLoader", "Unsaved work not readable", {
          projectId,
          error: error instanceof Error ? error.message : "Unknown error",
        });
        if (!reloading) {
          if (previousId !== null && mustSave) {
            return {
              ...stay(LOCAL_UNREADABLE),
              chooseAt: `/automation-builder?project=${projectId}`,
            };
          }
          if (!(await canLeave())) return stay(this.whyNotSaved());
          return this.fail({ localUnreadable: true });
        }
        // The open project has nothing unsaved, so a newer version may replace
        // it. What other tabs left stays where it is, for the next open.
        readAll = false;
      }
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

    this.stateMachine.send({ type: "FETCHED" });
    try {
      await this.hydrate(server, local, readAll);
    } catch (error) {
      projectLogger.error("ProjectLoader", "Project not readable", {
        projectId,
        error: error instanceof Error ? error.message : "Unknown error",
      });
      if (reloading) {
        // The content is still the one from before, with its unsaved edits.
        syncCoordinator.endReload({ conflict: hadConflict });
        return stay(NOT_LOADED);
      }
      // Unsaved work that cannot be opened must not lock the project for good.
      return this.fail({ localUnreadable: local.content !== null });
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
    { content, adopted, leftovers }: LocalWork,
    readAll: boolean
  ): Promise<void> {
    if (this.loadedProjectId !== server.id) syncCoordinator.closeProject();
    const decision = decideOpen(server, content);
    const fromCopy = decision.source === "copy";
    const unowned = fromCopy && content!.unowned && decision.conflict;

    const store = useAutomationStore.getState();
    await store.loadConfiguration({
      ...(fromCopy ? content!.configuration : server.configuration),
      name: server.name,
    });
    store.setProjectName(server.name);
    store.setProjectId(server.id);
    this.loadedProjectId = server.id;
    const withoutCopies = this.withoutLocal.has(server.id);
    if (withoutCopies) leaveProjectRows();
    if (adopted) this.offered.set(copyKey(adopted), adopted.writtenAt);
    syncCoordinator.openProject({
      projectId: server.id,
      baseVersion: decision.baseVersion,
      serverVersion: server.version,
      dirty: decision.dirty,
      conflict: decision.conflict,
      savedAt: server.updatedAt,
      unowned,
      adopted,
      withoutCopies,
      ...(readAll && { leftovers }),
    });

    // Rows that may be another project's stay until the user has chosen. The
    // store's subscriptions leave them too until the first rewrite here.
    if (!unowned) {
      this.mirrorRows(server, content?.unowned ?? false).catch(
        (error: unknown) => {
          projectLogger.warn("ProjectLoader", "Browse rows not written", {
            projectId: server.id,
            error: error instanceof Error ? error.message : "Unknown error",
          });
        }
      );
    }
    projectLogger.projectLoader("Store hydrated", {
      projectId: server.id,
      version: server.version,
      ...decision,
    });
  }

  /** Rewrite the browse rows, which can hold the only copy of `claimed` work. */
  private async mirrorRows(
    { id, name }: ProjectData,
    claimed: boolean
  ): Promise<void> {
    if (await isStorageRefused()) return;
    if (this.withoutLocal.has(id) || this.loadedProjectId !== id) return;
    if (!claimed) return persistProjectRows();
    if (!(await syncCoordinator.keepLocally())) return;
    if (this.loadedProjectId !== id) return;
    await persistProjectRows();
    await forgetUnownedWork(name);
  }

  /** No project is loaded now, and the store holds nothing of one. */
  private close(): void {
    if (this.loadedProjectId !== null) resetStore();
    this.loadedProjectId = null;
    syncCoordinator.closeProject();
  }

  private fail({ localUnreadable = false } = {}): SwitchResult {
    this.close();
    const reason = localUnreadable ? LOCAL_UNREADABLE : NOT_LOADED;
    this.stateMachine.send({ type: "ERROR", error: reason, localUnreadable });
    return { ok: false, reason };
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
   * The unsaved work this computer holds of the project. It throws when that
   * cannot be read: opening the project without it could lose it. A browser
   * that stores nothing holds none.
   *
   * An open project's content is never replaced by it: on a reload all of it is
   * left for the user to be asked about.
   */
  private async readLocal(
    server: ProjectData,
    reloading: boolean
  ): Promise<LocalWork> {
    if (this.withoutLocal.has(server.id) || (await isStorageRefused())) {
      return NO_WORK;
    }
    const tabs = await openTabs();
    const waiting: ProjectCopy[] = [];
    for (const copy of await readProjectCopies(server.id)) {
      const own = copy.tabId === TAB_ID;
      const offer = own
        ? // While the project is open the store is newer.
          !reloading
        : !tabs?.has(copy.tabId) &&
          this.offered.get(copyKey(copy)) !== copy.writtenAt &&
          !isSettled(copy);
      if (!offer) continue;
      if (!sameConfiguration(copy.configuration, server.configuration)) {
        // This tab's own comes first: it would be written over next.
        if (own) waiting.unshift(copy);
        else waiting.push(copy);
      } else if (own || tabs) {
        // The server has it all. Where the browser cannot tell which tabs are
        // open it stays, for its tab may still be at work.
        await deleteProjectCopy(copy);
      }
    }
    if (reloading) return { ...NO_WORK, leftovers: waiting };
    const [copy, ...leftovers] = waiting;
    if (copy) {
      return {
        content: copy,
        adopted: copy.tabId === TAB_ID ? null : copy,
        leftovers,
      };
    }

    const work = await readUnownedWork(server.name, server.id);
    if (!work) return NO_WORK;
    const configuration = { ...server.configuration, ...work };
    const { screenshots } = server.configuration ?? {};
    if (Array.isArray(screenshots) && screenshots.length > 0) {
      Object.assign(configuration, { screenshots });
    }
    return {
      content: {
        baseVersion: null,
        unowned: true,
        configuration,
        onlyOwner:
          isEmptyConfiguration(server.configuration) &&
          (await this.isOnlyProjectNamed(server.name, server.id)),
      },
      adopted: null,
      leftovers: [],
    };
  }

  /** False too when the projects cannot be listed. */
  private async isOnlyProjectNamed(name: string, id: string): Promise<boolean> {
    try {
      const projects = await projectService.getProjects();
      return projects.every((other) => other.id === id || other.name !== name);
    } catch {
      return false;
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

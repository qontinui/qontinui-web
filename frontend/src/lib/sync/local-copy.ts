/**
 * The local copy of a project
 *
 * One record per project, by project id: the whole configuration, the server
 * version it is built on, and whether it holds edits the server does not have.
 * It is what keeps unsaved edits when the tab closes.
 *
 * The per-entity repositories (`@/lib/repositories`) are not this copy. They
 * are keyed by project name and carry no version, so what they hold is a copy
 * with an UNKNOWN base (`legacy`), read only when a project has no record here.
 */

import { getProjectCopiesDBConnection, withRetry } from "@/lib/db";
import {
  CONFIGURATION_FIELDS,
  defaultConfigurationFields,
} from "@/stores/automation/configuration";

const STORE = "project-copies";

export type Configuration = Record<string, unknown>;

export interface ProjectCopy {
  projectId: string;
  /** The server version the configuration is built on; null when unknown. */
  baseVersion: number | null;
  /** Whether it holds edits the server has not confirmed. */
  dirty: boolean;
  configuration: Configuration;
  /** When it was written (ms), for diagnosis only. */
  writtenAt: number;
}

export async function readProjectCopy(
  projectId: string
): Promise<ProjectCopy | null> {
  return withRetry(
    async () => {
      const db = await getProjectCopiesDBConnection();
      return new Promise<ProjectCopy | null>((resolve, reject) => {
        const request = db
          .transaction(STORE, "readonly")
          .objectStore(STORE)
          .get(projectId);
        request.onsuccess = () =>
          resolve((request.result as ProjectCopy | undefined) ?? null);
        request.onerror = () => reject(request.error);
      });
    },
    { operationName: "readProjectCopy", storeName: STORE }
  );
}

/** Resolves once the copy is committed, not merely requested. */
export async function writeProjectCopy(copy: ProjectCopy): Promise<void> {
  return withRetry(
    async () => {
      const db = await getProjectCopiesDBConnection();
      return new Promise<void>((resolve, reject) => {
        const transaction = db.transaction(STORE, "readwrite");
        transaction.oncomplete = () => resolve();
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
        transaction.objectStore(STORE).put(copy);
      });
    },
    { operationName: "writeProjectCopy", storeName: STORE }
  );
}

/** Whether a configuration holds nothing: `{}`, null, or only empty lists. */
export function isEmptyConfiguration(
  configuration: Configuration | null
): boolean {
  return CONFIGURATION_FIELDS.every((field) => {
    const value = configuration?.[field];
    return value == null || (Array.isArray(value) && value.length === 0);
  });
}

function sortKeys(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sortKeys);
  if (value === null || typeof value !== "object") return value;
  const source = value as Record<string, unknown>;
  return Object.fromEntries(
    Object.keys(source)
      .sort()
      .map((key) => [key, sortKeys(source[key])])
  );
}

/** Rows of the per-entity stores: an owner stamp each, in key order. */
function withoutRowStamps(value: unknown): unknown {
  if (!Array.isArray(value)) return value;
  return value
    .map((item) => {
      if (item === null || typeof item !== "object") return item;
      const { projectName: _name, projectId: _id, ...rest } = item;
      return rest;
    })
    .sort((a, b) =>
      String((a as { id?: unknown })?.id).localeCompare(
        String((b as { id?: unknown })?.id)
      )
    );
}

/**
 * Whether two configurations hold the same content, as JSON carries it: key
 * order does not matter, and an absent field equals its default. `legacy`
 * also ignores what the per-entity stores change (row order, owner stamps).
 */
export function sameConfiguration(
  a: Configuration | null,
  b: Configuration | null,
  { legacy = false }: { legacy?: boolean } = {}
): boolean {
  const defaults = defaultConfigurationFields();
  const text = (configuration: Configuration | null, field: string) => {
    const value =
      configuration?.[field] ?? defaults[field as keyof typeof defaults];
    // Through JSON first, so a Date equals the string the server returns.
    const plain: unknown = JSON.parse(JSON.stringify(value));
    return JSON.stringify(sortKeys(legacy ? withoutRowStamps(plain) : plain));
  };
  return CONFIGURATION_FIELDS.every(
    (field) => text(a, field) === text(b, field)
  );
}

export interface OpenDecision {
  /** Whose content the editor shows. */
  source: "server" | "copy";
  /** The version that content is built on; null only in a conflict. */
  baseVersion: number | null;
  /** Whether that content still has to be saved. */
  dirty: boolean;
  /** Whether the user has to choose between the copy and the server. */
  conflict: boolean;
}

/**
 * Which content an opened project shows. Nothing the user made is dropped
 * without a choice, and nothing newer on the server is hidden.
 *
 * | Copy                                  | Result                          |
 * | ------------------------------------- | ------------------------------- |
 * | none                                  | the server's                    |
 * | same base                             | the copy, dirty if it was       |
 * | other base, clean                     | the server's                    |
 * | other base, dirty, or base unknown:   |                                 |
 * |   the same content as the server      | the server's                    |
 * |   base unknown, server holds nothing  | the copy, to be saved           |
 * |   otherwise                           | the copy, and the user chooses  |
 */
export function decideOpen(
  server: { version: number; configuration: Configuration | null },
  copy:
    | (Pick<ProjectCopy, "baseVersion" | "dirty" | "configuration"> & {
        legacy?: boolean;
      })
    | null
): OpenDecision {
  const useServer: OpenDecision = {
    source: "server",
    baseVersion: server.version,
    dirty: false,
    conflict: false,
  };
  if (copy === null) return useServer;
  if (copy.baseVersion === server.version) {
    return {
      source: "copy",
      baseVersion: server.version,
      dirty: copy.dirty,
      conflict: false,
    };
  }
  if (copy.baseVersion !== null && !copy.dirty) return useServer;
  if (
    sameConfiguration(copy.configuration, server.configuration, {
      legacy: copy.legacy,
    })
  ) {
    return useServer;
  }
  if (copy.baseVersion === null && isEmptyConfiguration(server.configuration)) {
    return {
      source: "copy",
      baseVersion: server.version,
      dirty: true,
      conflict: false,
    };
  }
  return {
    source: "copy",
    baseVersion: copy.baseVersion,
    dirty: true,
    conflict: true,
  };
}

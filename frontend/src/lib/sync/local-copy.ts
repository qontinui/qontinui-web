/**
 * The local copy of a project
 *
 * The edits of a project that the server does not have yet, whole, with the
 * server version they are built on. It is what keeps them when the tab closes.
 * Once the server has them the copy is deleted: what remains is unsaved work.
 *
 * One record per project and tab (`tabs.ts`), so two tabs on one project do not
 * replace each other's edits. The record of a tab that is gone is offered to
 * whoever opens the project next.
 *
 * A page that goes away has no time for the database. Its last copy goes into
 * the local storage, which is written in one step but holds little; from there
 * it is read like the others, and removed once the database has it or it is not
 * needed any more.
 */

import { getLocalCopiesDBConnection } from "@/lib/db";
import {
  CONFIGURATION_FIELDS,
  defaultConfigurationFields,
  otherConfigurationFields,
} from "@/stores/automation/configuration";
import { inStore } from "./browser-store";

const STORE = "unsaved-copies";

/** Of the copies in the local storage. */
const LAST_COPY = "qontinui-last-copy:";
const ROOM_FOR_OTHERS = "qontinui-room-for-others";

export type Configuration = Record<string, unknown>;

export interface ProjectCopy {
  projectId: string;
  /** The tab that made the edits. */
  tabId: string;
  /** The server version the configuration is built on; null when unknown. */
  baseVersion: number | null;
  /** Whether it began as work that names no project (`unowned-work.ts`). */
  unowned: boolean;
  configuration: Configuration;
  /**
   * What saves had sent without an answer when this was written: the first and
   * the last, for the size's sake. If the server holds exactly one of them, its
   * version is this tab's own.
   */
  sent?: Configuration[];
  writtenAt: number;
}

type CopyId = Pick<ProjectCopy, "projectId" | "tabId">;

const idOf = ({ projectId, tabId }: CopyId): string => `${projectId}:${tabId}`;

function readLastCopy(key: string): ProjectCopy | null {
  try {
    return JSON.parse(localStorage.getItem(key) ?? "null") as ProjectCopy;
  } catch {
    return null;
  }
}

function readLastCopies(projectId: string): ProjectCopy[] {
  try {
    return Object.keys(localStorage)
      .filter((key) => key.startsWith(`${LAST_COPY}${projectId}:`))
      .flatMap((key) => readLastCopy(key) ?? []);
  } catch {
    return [];
  }
}

/** Remove it, unless it was written after `upTo`. */
function removeLastCopy(copy: CopyId, upTo = Infinity): void {
  const key = LAST_COPY + idOf(copy);
  const last = readLastCopy(key);
  if (last && last.writtenAt <= upTo) localStorage.removeItem(key);
}

/** Write the copy in one step, for a page that goes away. False when the local
 *  storage does not take it. */
export function writeLastCopy(copy: ProjectCopy): boolean {
  const key = LAST_COPY + idOf(copy);
  // Without what was sent the user may be asked once too often. That is better
  // than no copy.
  for (const fitting of [copy, { ...copy, sent: undefined }]) {
    try {
      // The rest of the app keeps its settings here, and fails without room.
      localStorage.setItem(ROOM_FOR_OTHERS, "-".repeat(100_000));
      localStorage.setItem(key, JSON.stringify(fitting));
      localStorage.removeItem(ROOM_FOR_OTHERS);
      return true;
    } catch {
      try {
        localStorage.removeItem(ROOM_FOR_OTHERS);
      } catch {
        return false;
      }
    }
  }
  return false;
}

/** Every tab's copy of the project, the latest first. */
export async function readProjectCopies(
  projectId: string
): Promise<ProjectCopy[]> {
  // Read first: what goes from here meanwhile is in the database by then.
  const last = readLastCopies(projectId);
  const copies = await inStore(
    getLocalCopiesDBConnection,
    STORE,
    "readonly",
    "readProjectCopies",
    (store) =>
      store.getAll(
        IDBKeyRange.bound(`${projectId}:`, `${projectId}:\uffff`)
      ) as IDBRequest<ProjectCopy[]>
  );
  const tabs = new Set<string>();
  return [...copies, ...last]
    .sort((a, b) => b.writtenAt - a.writtenAt)
    .filter(({ tabId }) => !tabs.has(tabId) && tabs.add(tabId));
}

/** Resolves once the copy is committed. */
export async function writeProjectCopy(copy: ProjectCopy): Promise<void> {
  await inStore(
    getLocalCopiesDBConnection,
    STORE,
    "readwrite",
    "writeProjectCopy",
    (store) => store.put({ ...copy, id: idOf(copy) })
  );
  removeLastCopy(copy, copy.writtenAt);
}

/** With `writtenAt`, one that was written after it by a page going away stays. */
export async function deleteProjectCopy(
  copy: CopyId & Partial<Pick<ProjectCopy, "writtenAt">>
): Promise<void> {
  await inStore(
    getLocalCopiesDBConnection,
    STORE,
    "readwrite",
    "deleteProjectCopy",
    (store) => store.delete(idOf(copy))
  );
  removeLastCopy(copy, copy.writtenAt);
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
 * order does not matter, and an absent field equals its default. Fields the
 * editor does not know count too. `asRows` also ignores what the browse rows
 * change (order, owner stamps).
 */
export function sameConfiguration(
  a: Configuration | null,
  b: Configuration | null,
  { asRows = false }: { asRows?: boolean } = {}
): boolean {
  const defaults = defaultConfigurationFields();
  const text = (configuration: Configuration | null, field: string) => {
    const value =
      configuration?.[field] ?? defaults[field as keyof typeof defaults];
    // Through JSON first, so a Date equals the string the server returns.
    const plain: unknown = JSON.parse(JSON.stringify(value));
    return JSON.stringify(sortKeys(asRows ? withoutRowStamps(plain) : plain));
  };
  const others = (configuration: Configuration | null) =>
    JSON.stringify(
      sortKeys(
        JSON.parse(JSON.stringify(otherConfigurationFields(configuration)))
      )
    );
  return (
    CONFIGURATION_FIELDS.every((field) => text(a, field) === text(b, field)) &&
    others(a) === others(b)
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
 * | Unsaved work on this computer            | Result                         |
 * | ---------------------------------------- | ------------------------------ |
 * | none, or the same content as the server  | the server's                   |
 * | built on the server's version, or on     |                                |
 * |   the save whose answer was not awaited  | the work, to be saved          |
 * | names no project, but only this one can  |                                |
 * |   own it, and the server holds nothing   | the work, to be saved          |
 * | otherwise                                | the work, and the user chooses |
 */
export function decideOpen(
  server: { version: number; configuration: Configuration | null },
  work:
    | (Pick<
        ProjectCopy,
        "baseVersion" | "unowned" | "configuration" | "sent"
      > & {
        /** It names no project, and no other project can own it. */
        onlyOwner?: boolean;
      })
    | null
): OpenDecision {
  if (
    work === null ||
    sameConfiguration(work.configuration, server.configuration, {
      asRows: work.unowned,
    })
  ) {
    return {
      source: "server",
      baseVersion: server.version,
      dirty: false,
      conflict: false,
    };
  }
  const fits =
    work.baseVersion === server.version ||
    work.sent?.some((sent) => sameConfiguration(sent, server.configuration)) ||
    (work.onlyOwner === true && isEmptyConfiguration(server.configuration));
  return {
    source: "copy",
    baseVersion: fits ? server.version : work.baseVersion,
    dirty: true,
    conflict: !fits,
  };
}

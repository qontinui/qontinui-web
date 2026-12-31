/**
 * The versions a user did not choose
 *
 * In a conflict one version of a project replaces the other. The other one is
 * kept here, so that "Restore" can bring it back, now or when the project is
 * opened another time. It never comes back by itself, as a local copy would.
 */

import { getDroppedVersionsDBConnection } from "@/lib/db";
import { inStore } from "./browser-store";
import type { Configuration } from "./local-copy";

const STORE = "dropped-versions";

/** Per project. Each holds a whole configuration, images included. */
export const KEPT_PER_PROJECT = 5;

/** Seen from the user who chose: their own version, or the other one. */
export type Whose = "mine" | "theirs";

export interface DroppedRecord {
  /** `<project id>:<time>:<version>:<whose>`, so a project's sort by time. */
  id: string;
  projectId: string;
  /** The server version it is, or is built on; null when unknown. */
  version: number | null;
  whose: Whose;
  droppedAt: number;
  configuration: Configuration;
}

const allOf = (projectId: string): IDBKeyRange =>
  IDBKeyRange.bound(`${projectId}:`, `${projectId}:\uffff`);

/**
 * Resolves with the record's id once it is committed. It takes no other's place
 * yet, for the choice it is kept for can still fail: see `deleteOldestDropped`.
 */
export async function writeDroppedVersion(
  dropped: Omit<DroppedRecord, "id">
): Promise<string> {
  const { projectId, droppedAt, version, whose } = dropped;
  const id = `${projectId}:${droppedAt}:${version ?? "unknown"}:${whose}`;
  await inStore(
    getDroppedVersionsDBConnection,
    STORE,
    "readwrite",
    "writeDroppedVersion",
    (store) => store.put({ ...dropped, id })
  );
  return id;
}

/** Keep the project's newest ones only. */
export async function deleteOldestDropped(projectId: string): Promise<void> {
  await inStore(
    getDroppedVersionsDBConnection,
    STORE,
    "readwrite",
    "deleteOldestDropped",
    (store) => {
      const ids = store.getAllKeys(allOf(projectId));
      ids.onsuccess = () => {
        for (const old of ids.result.slice(0, -KEPT_PER_PROJECT)) {
          store.delete(old);
        }
      };
      return ids;
    }
  );
}

/** Null when it is not there any more. */
export async function readDroppedVersion(
  id: string
): Promise<DroppedRecord | null> {
  const record = await inStore(
    getDroppedVersionsDBConnection,
    STORE,
    "readonly",
    "readDroppedVersion",
    (store) => store.get(id) as IDBRequest<DroppedRecord | undefined>
  );
  return record ?? null;
}

/** The project's latest one, without its content; null when there is none. */
export async function findNewestDropped(
  projectId: string
): Promise<Pick<DroppedRecord, "id" | "whose"> | null> {
  const ids = await inStore(
    getDroppedVersionsDBConnection,
    STORE,
    "readonly",
    "findNewestDropped",
    (store) => store.getAllKeys(allOf(projectId)) as IDBRequest<string[]>
  );
  const id = ids.at(-1);
  return id ? { id, whose: id.endsWith(":mine") ? "mine" : "theirs" } : null;
}

/** Delete one that turned out not to be needed. */
export async function deleteDroppedVersion(id: string): Promise<void> {
  await inStore(
    getDroppedVersionsDBConnection,
    STORE,
    "readwrite",
    "deleteDroppedVersion",
    (store) => store.delete(id)
  );
}

/** How many `deleteDroppedUpTo` would delete. */
export function countDroppedUpTo(
  projectId: string,
  id: string
): Promise<number> {
  return inStore(
    getDroppedVersionsDBConnection,
    STORE,
    "readonly",
    "countDroppedUpTo",
    (store) => store.count(IDBKeyRange.bound(`${projectId}:`, id))
  );
}

/** Delete the project's versions up to this one, which replaced the others. */
export async function deleteDroppedUpTo(
  projectId: string,
  id: string
): Promise<void> {
  await inStore(
    getDroppedVersionsDBConnection,
    STORE,
    "readwrite",
    "deleteDroppedUpTo",
    (store) => store.delete(IDBKeyRange.bound(`${projectId}:`, id))
  );
}

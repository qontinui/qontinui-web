/**
 * The versions a user did not choose
 *
 * In a conflict one version of a project replaces the other. The other one is
 * kept here, so that "Restore" can bring it back. Opening a project never reads
 * this store: from the local copy a dropped version would come back by itself.
 */

import { getDroppedVersionsDBConnection } from "@/lib/db";
import { inStore } from "./browser-store";
import type { Configuration } from "./local-copy";

const STORE = "dropped-versions";

/** Per project. Each holds a whole configuration, images included. */
const KEPT_PER_PROJECT = 5;

export interface DroppedRecord {
  /** `<project id>:<time>:<version>`, so a project's ids sort by time. */
  id: string;
  projectId: string;
  /** The server version it is, or is built on; null when unknown. */
  version: number | null;
  droppedAt: number;
  configuration: Configuration;
}

/** Resolves with the record's id once it is committed. */
export async function writeDroppedVersion(
  dropped: Omit<DroppedRecord, "id">
): Promise<string> {
  const { projectId, droppedAt, version } = dropped;
  const id = `${projectId}:${droppedAt}:${version ?? "unknown"}`;
  await inStore(
    getDroppedVersionsDBConnection,
    STORE,
    "readwrite",
    "writeDroppedVersion",
    (store) => {
      const written = store.put({ ...dropped, id });
      const ids = store.getAllKeys(
        IDBKeyRange.bound(`${projectId}:`, `${projectId}:\uffff`)
      );
      ids.onsuccess = () => {
        for (const old of ids.result.slice(0, -KEPT_PER_PROJECT)) {
          store.delete(old);
        }
      };
      return written;
    }
  );
  return id;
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

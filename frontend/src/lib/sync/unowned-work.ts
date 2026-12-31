/**
 * Work that names no project
 *
 * Before the local copies, the browse rows (`@/lib/repositories`) were all that
 * kept unsaved edits. They carry a project's name and not its id, and two
 * projects can share a name. So it takes the user, or a name nobody else has,
 * to say whose they are. Rows written since then carry the id; they only
 * mirror a project and are never read here.
 *
 * Opening a project rewrites the rows of its name. When its user says that the
 * work is not theirs and another project could own it, it is moved out of the
 * way first, into a store of its own.
 */

import { getLocalCopiesDBConnection } from "@/lib/db";
import { hydrateFromIndexedDB } from "@/stores/automation/middleware/persistence";
import { inStore } from "./browser-store";
import type { Configuration } from "./local-copy";

const STORE = "unowned-work";

interface SetAsideWork {
  projectName: string;
  configuration: Configuration;
  /** The projects whose user said that it is not theirs. */
  declinedBy: string[];
}

const readSetAside = (projectName: string): Promise<SetAsideWork | undefined> =>
  inStore(
    getLocalCopiesDBConnection,
    STORE,
    "readonly",
    "readUnownedWork",
    (store) => store.get(projectName) as IDBRequest<SetAsideWork | undefined>
  );

const withoutOwner = <T extends object>(items: T[] | undefined): T[] =>
  (items ?? []).filter(
    (item) => (item as { projectId?: string | null }).projectId == null
  );

async function readRows(projectName: string): Promise<Configuration | null> {
  const rows = await hydrateFromIndexedDB(projectName);
  const unowned = {
    workflows: withoutOwner(rows.workflows),
    states: withoutOwner(rows.states),
    transitions: withoutOwner(rows.transitions),
    images: withoutOwner(rows.images),
  };
  if (Object.values(unowned).every((items) => items.length === 0)) return null;
  // Screenshot rows never carry an id, so they count only beside the others.
  return { ...unowned, screenshots: rows.screenshots ?? [] };
}

/** The work under this name that can belong to this project, or null. */
export async function readUnownedWork(
  projectName: string,
  projectId: string
): Promise<Configuration | null> {
  const rows = await readRows(projectName);
  if (rows) return rows;
  const aside = await readSetAside(projectName);
  return aside && !aside.declinedBy.includes(projectId)
    ? aside.configuration
    : null;
}

/** It is not this project's: keep it for the others of that name. */
export async function setAsideUnownedWork(
  projectName: string,
  projectId: string
): Promise<void> {
  const rows = await readRows(projectName);
  const aside = await readSetAside(projectName);
  const configuration = rows ?? aside?.configuration;
  if (!configuration) return;
  const work: SetAsideWork = {
    projectName,
    configuration,
    declinedBy: [...((!rows && aside?.declinedBy) || []), projectId],
  };
  await inStore(
    getLocalCopiesDBConnection,
    STORE,
    "readwrite",
    "setAsideUnownedWork",
    (store) => store.put(work)
  );
}

/** Its owner is known now, so nobody is asked about it any more. */
export async function forgetUnownedWork(projectName: string): Promise<void> {
  await inStore(
    getLocalCopiesDBConnection,
    STORE,
    "readwrite",
    "forgetUnownedWork",
    (store) => store.delete(projectName)
  );
}

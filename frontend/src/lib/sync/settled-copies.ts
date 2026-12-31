/**
 * Other tabs' copies whose edits this browser has already dealt with
 *
 * A tab's copy may be deleted only when that tab is known to be gone. Where the
 * browser cannot tell, the copy stays, for its tab may still count on it. So it
 * is remembered here that the copy was dealt with, as it was written then: once
 * its tab writes it again, it is news.
 */

import { deleteProjectCopy, type ProjectCopy } from "./local-copy";
import { openTabs } from "./tabs";

export type CopyKey = Pick<ProjectCopy, "projectId" | "tabId" | "writtenAt">;

const STORAGE_KEY = "qontinui-settled-copies";
const REMEMBERED = 200;

const idOf = ({ projectId, tabId, writtenAt }: CopyKey): string =>
  `${projectId}:${tabId}:${writtenAt}`;

/** What this page knows, also when nothing can be stored. */
const settled = new Set<string>();

function remembered(): string[] {
  try {
    const stored: unknown = JSON.parse(
      localStorage.getItem(STORAGE_KEY) ?? "[]"
    );
    return Array.isArray(stored) ? (stored as string[]) : [];
  } catch {
    return [];
  }
}

export const isSettled = (copy: CopyKey): boolean =>
  settled.has(idOf(copy)) || remembered().includes(idOf(copy));

/** Its edits are kept elsewhere now, or were declined. */
export async function settleCopy(copy: CopyKey): Promise<void> {
  const id = idOf(copy);
  settled.add(id);
  try {
    localStorage.setItem(
      STORAGE_KEY,
      JSON.stringify(
        [...remembered().filter((other) => other !== id), id].slice(-REMEMBERED)
      )
    );
  } catch {
    // Offered once more by the next page, where it can be declined.
  }
  const tabs = await openTabs();
  if (tabs && !tabs.has(copy.tabId)) await deleteProjectCopy(copy);
}

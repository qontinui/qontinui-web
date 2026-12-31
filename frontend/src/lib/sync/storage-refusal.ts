/**
 * Whether the browser refuses to store anything for this page
 *
 * Some do, for example with all site data blocked. Then nothing of an earlier
 * visit can be waiting there, and a project may be opened without looking.
 * Every other failure to read may hide unsaved work, and is not a refusal.
 */

import { getLocalCopiesDBConnection } from "@/lib/db";

/** What opening a database is refused with. */
const REFUSALS = ["SecurityError", "InvalidStateError", "NotAllowedError"];

/** The answer holds for as long as the page lives. */
let asked: Promise<boolean> | null = null;
let refused = false;

async function ask(): Promise<boolean> {
  try {
    // Reading the property alone can be refused.
    if (typeof indexedDB === "undefined" || indexedDB === null) return true;
    await getLocalCopiesDBConnection();
    return false;
  } catch (error) {
    return REFUSALS.includes((error as Error | null)?.name ?? "");
  }
}

export function isStorageRefused(): Promise<boolean> {
  asked ??= ask().then((answer) => (refused = answer));
  return asked;
}

/** The answer so far; false before anyone asked. */
export const wasStorageRefused = (): boolean => refused;

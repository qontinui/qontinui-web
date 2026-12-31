/**
 * Marks store writes that are not edits.
 *
 * A load, a reset and a screenshot sync write the same store fields as an edit
 * does. Each wraps its write in `withoutTracking`, so the edit tracking
 * (`automation-edit-tracking.ts`) ignores it. This module imports nothing, so
 * the store can use it without an import cycle.
 */

let depth = 0;

/**
 * Run a synchronous store write that is not an edit. It takes no async work:
 * an edit the user makes while something is awaited must still be tracked.
 */
export function withoutTracking<T>(write: () => T): T {
  depth++;
  try {
    return write();
  } finally {
    depth--;
  }
}

export function isTrackingSuppressed(): boolean {
  return depth > 0;
}

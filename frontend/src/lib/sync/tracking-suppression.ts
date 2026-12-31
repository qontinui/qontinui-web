/**
 * Marks store writes that are not edits.
 *
 * A load, a reset and a screenshot sync write the same store fields as an edit
 * does. Each wraps its write in `withoutTracking`, so the edit tracking
 * (`automation-edit-tracking.ts`) ignores it. This module imports nothing, so
 * the store can use it without an import cycle.
 */

let depth = 0;
let writes = 0;
const listeners = new Set<() => void>();

/**
 * Run a synchronous store write that is not an edit. It takes no async work:
 * an edit the user makes while something is awaited must still be tracked.
 */
export function withoutTracking<T>(write: () => T): T {
  depth++;
  writes++;
  listeners.forEach((listener) => listener());
  try {
    return write();
  } finally {
    depth--;
  }
}

export function isTrackingSuppressed(): boolean {
  return depth > 0;
}

/** How many writes were not edits: tells whether the user made a change. */
export const countOtherWrites = (): number => writes;

/** Hear of each such write, just before it happens. */
export function onOtherWrite(listener: () => void): () => void {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

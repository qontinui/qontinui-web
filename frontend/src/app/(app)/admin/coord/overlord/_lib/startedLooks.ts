/**
 * The new looks that were started in this browser, kept for a day: whoever comes
 * back to the page is not offered a second one on the same work.
 */

import { DAY } from "./words";

/** A look that runs, or may run because no clear answer came back. */
export type StartedLook =
  /** `agent`: what coord calls the run until its session has an id of its own. */
  { state: "started"; agent: string | null } | { state: "perhaps" };

/** By the decision that is looked at again; `at` is in milliseconds. */
type Stored = Record<string, { at: number; look: StartedLook }>;

const keyOf = (project: string) => `qontinui.overlord.looks:${project}`;

export function startedLooks(project: string, now: number): Stored {
  try {
    const stored = JSON.parse(
      window.localStorage.getItem(keyOf(project)) ?? "{}"
    ) as Stored;
    return Object.fromEntries(
      Object.entries(stored).filter(([, { at }]) => now - at < DAY)
    );
  } catch {
    return {};
  }
}

export function keepStarted(
  project: string,
  decision: string,
  look: StartedLook,
  now: number
): void {
  const all = { ...startedLooks(project, now), [decision]: { at: now, look } };
  try {
    window.localStorage.setItem(keyOf(project), JSON.stringify(all));
  } catch {
    // No storage: after a reload the page offers the look again.
  }
}

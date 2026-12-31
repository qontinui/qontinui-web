/**
 * Which tabs of this browser are open
 *
 * Each page holds a browser lock under its own name for as long as it lives.
 * The browser lets go of it when the page goes away, by a crash too, so a tab
 * whose lock is free is gone.
 */

const LOCK_PREFIX = "qontinui-editor-tab:";

/** This page. A reload is a new one. */
export const TAB_ID = `${Date.now().toString(36)}-${Math.random()
  .toString(36)
  .slice(2)}`;

/** Browsers have no lock manager on a page that is not served securely. */
const lockManager = (): LockManager | undefined =>
  typeof navigator === "undefined" ? undefined : navigator.locks;

/** Be seen as open from now on. */
export function announceTab(): void {
  void lockManager()
    ?.request(LOCK_PREFIX + TAB_ID, () => new Promise<never>(() => {}))
    // Not seen, then: another tab may offer this one's edits as well.
    .catch(() => undefined);
}

/** The ids of the open tabs; null when the browser cannot tell. */
export async function openTabs(): Promise<Set<string> | null> {
  try {
    const locks = await lockManager()?.query();
    if (!locks?.held) return null;
    return new Set(
      locks.held.flatMap(({ name }) =>
        name?.startsWith(LOCK_PREFIX) ? [name.slice(LOCK_PREFIX.length)] : []
      )
    );
  } catch {
    return null;
  }
}

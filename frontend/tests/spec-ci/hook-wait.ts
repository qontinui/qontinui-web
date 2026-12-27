/**
 * How long run-spec-ci.ts waits for the spec-ci hook, `window.__qontinuiSpecCi__`.
 *
 * SpecCiInit (src/lib/ui-bridge/spec-ci-init.tsx) installs the hook from a
 * useEffect, only after three dynamic imports resolve. It therefore appears
 * some time after hydration, not at `domcontentloaded`. On a loaded runner that
 * can take longer than the executor's fixed settle, and a single read then
 * reports "not exposed" for a page that is fine. On attempts 2 and 3 of Spec CI
 * run 47305921479 (qontinui-web#2484, coord finding ac7f54f3), different specs
 * errored that way, on a design-token-only diff. So the executor waits for the
 * hook itself, and this module decides how long.
 *
 * The rules:
 * - A wait that SEES the hook returns at once, so a healthy run pays nothing.
 * - Until any spec has seen the hook, one timed-out wait drops the bound to
 *   HOOK_WAIT_UNSEEN_MS. A build that never exports the hook then fails fast,
 *   instead of spending the full bound on every spec.
 * - Once the hook has been seen, a later absence is most likely load, so it
 *   gets the full bound. From then on, timed-out waits are charged to a run
 *   budget, and once MAX_TOTAL_HOOK_TIMEOUT_MS is spent every later wait gets
 *   the short bound. A change that drops the hook on many routes then adds
 *   about MAX_TOTAL_HOOK_TIMEOUT_MS plus HOOK_WAIT_UNSEEN_MS per later
 *   hook-less attempt, instead of MAX_HOOK_WAIT_MS per attempt. Waits that see
 *   the hook are never charged, so a late hook that does arrive is never cut
 *   short. Timeouts before the first sighting are not charged either: the
 *   previous rule already holds those to the short bound.
 * - A wait that rejects (`error`, such as a closed page or target)
 *   changes nothing: it is not evidence about the hook. A renderer crash
 *   during the wait does not reject; it ends as `timeout` after the full
 *   bound, so `timeout` means "not seen within the bound": absent, or crashed.
 *
 * The wait never decides a verdict. On timeout the executor proceeds, and its
 * own "not exposed" error reds a page that never installs the hook.
 */

/** Bound for one wait while the hook may simply be late. */
export const MAX_HOOK_WAIT_MS = 20_000;
/** Bound once the hook is presumed absent, or the run budget is spent. */
export const HOOK_WAIT_UNSEEN_MS = 2_000;
/** Run budget for waits that time out after the hook has been seen. */
export const MAX_TOTAL_HOOK_TIMEOUT_MS = 60_000;

export interface HookWaitState {
  /** Some spec in this run has seen the hook. */
  seen: boolean;
  /** A wait timed out before any spec had seen the hook. */
  timedOutUnseen: boolean;
  /** Total bound spent on waits that timed out after the hook was seen. */
  timeoutSpentMs: number;
}

export type HookWaitOutcome = "present" | "timeout" | "error";

export function initialHookWaitState(): HookWaitState {
  return { seen: false, timedOutUnseen: false, timeoutSpentMs: 0 };
}

/** The bound the next wait gets. */
export function hookWaitBoundMs(state: HookWaitState): number {
  if (!state.seen && state.timedOutUnseen) return HOOK_WAIT_UNSEEN_MS;
  if (state.timeoutSpentMs >= MAX_TOTAL_HOOK_TIMEOUT_MS)
    return HOOK_WAIT_UNSEEN_MS;
  return MAX_HOOK_WAIT_MS;
}

/** The state after a wait with `boundMs` ended in `outcome`. */
export function recordHookWait(
  state: HookWaitState,
  outcome: HookWaitOutcome,
  boundMs: number
): HookWaitState {
  switch (outcome) {
    case "present":
      return { ...state, seen: true };
    case "timeout":
      return {
        seen: state.seen,
        timedOutUnseen: state.timedOutUnseen || !state.seen,
        timeoutSpentMs: state.timeoutSpentMs + (state.seen ? boundMs : 0),
      };
    case "error":
      return state;
  }
}

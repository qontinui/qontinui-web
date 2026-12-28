/**
 * How often a failed action is tried again lives in `execution.retryCount`,
 * where the qontinui library reads it. The editor used to write it to
 * `expectations.max_retries`, and templates beside the config, so saved
 * projects can still hold it there.
 */

import type { ActionExpectations } from "@/lib/expectations/types";
import { toWholeNumber } from "./whole-number";
import type { ExecutionSettings } from "./timing-config";

type SavedExpectations = ActionExpectations & {
  max_retries?: unknown;
  retry_delay_ms?: unknown;
};

interface RetriedAction {
  execution?: ExecutionSettings;
  expectations?: ActionExpectations;
}

/** The action's own retry count, or undefined when the run's default counts. */
export function getRetryCount(action: RetriedAction): number | undefined {
  const { retryCount } = action as { retryCount?: unknown };
  const { max_retries } = (action.expectations ?? {}) as SavedExpectations;
  return (
    toWholeNumber(action.execution?.retryCount) ??
    toWholeNumber(retryCount) ??
    toWholeNumber(max_retries)
  );
}

/** The action with this retry count, or without one for undefined. */
export function withRetryCount<A extends RetriedAction>(
  action: A,
  count: number | undefined
): A {
  const { retryCount: _flat, ...rest } = action as A & { retryCount?: unknown };
  const { retryCount: _previous, ...execution } = action.execution ?? {};
  const next = { ...rest } as unknown as A;

  const settings: ExecutionSettings =
    count === undefined ? execution : { ...execution, retryCount: count };
  if (Object.keys(settings).length > 0) next.execution = settings;
  else delete next.execution;

  if (action.expectations) {
    // No run honours a delay between retries
    const {
      max_retries: _maxRetries,
      retry_delay_ms: _retryDelay,
      ...expectations
    } = action.expectations as SavedExpectations;
    next.expectations = expectations;
  }
  return next;
}

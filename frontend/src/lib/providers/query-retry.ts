/**
 * The one rule for repeating a failed query. `QueryProvider` sets it as the
 * default; a query with a rule of its own asks this one first.
 *
 * One layer repeats a request. The HTTP client repeats what it may repeat
 * itself (`isRetryableStatus` in `services/http-client.ts`), so a query repeats
 * only a request nobody answered, an answer from a runner, which is asked once
 * per call, and an unrepeated 408 or 429. Nothing repeats any other failure, such
 * as a 5xx read with a plain `fetch`.
 */

import { HttpError, wasAlreadyRepeated } from "@/lib/errors/http-error";
import {
  isRunnerNeedsLocalError,
  RunnerApiError,
} from "@/lib/runner/api-client";
import {
  NO_CONNECTION_MESSAGE,
  REQUEST_TIMEOUT_MESSAGE,
} from "@/services/http-client";

const NO_ANSWER_REPETITIONS = 3;
const ANSWERED_REPETITIONS = 1;

/**
 * How the browsers (and Node) word the `TypeError` of a `fetch` that got no
 * answer. A `TypeError` with any other text is a programming mistake.
 */
const FETCH_FAILURE =
  /^(Failed to fetch|NetworkError when attempting to fetch|Load failed|The network connection was lost|The Internet connection appears to be offline|fetch failed)/i;

/** Whether `error` is known to mean that no answer came back. */
function isNoAnswer(error: unknown): boolean {
  if (error instanceof RunnerApiError) return error.status === 0;
  if (error instanceof TypeError) return FETCH_FAILURE.test(error.message);
  return (
    error instanceof Error &&
    (error.message === REQUEST_TIMEOUT_MESSAGE ||
      error.message === NO_CONNECTION_MESSAGE)
  );
}

/** The two 4xx that say "not now" rather than "no". */
function isTransientClientStatus(status: number): boolean {
  return status === 408 || status === 429;
}

function allowedRepetitions(error: unknown): number {
  if (wasAlreadyRepeated(error)) return 0;
  // The runner does not accept this request: asking again cannot change that.
  if (isRunnerNeedsLocalError(error)) return 0;
  if (isNoAnswer(error)) return NO_ANSWER_REPETITIONS;
  if (error instanceof RunnerApiError) {
    return error.status >= 500 || isTransientClientStatus(error.status)
      ? ANSWERED_REPETITIONS
      : 0;
  }
  // A 5xx the HTTP client did not repeat is one its caller, or the method,
  // told it not to repeat.
  if (error instanceof HttpError && isTransientClientStatus(error.status)) {
    return ANSWERED_REPETITIONS;
  }
  return 0;
}

/** React Query's `retry`: whether to ask again after `failureCount` failures. */
export function retryQuery(failureCount: number, error: unknown): boolean {
  return failureCount < allowedRepetitions(error);
}

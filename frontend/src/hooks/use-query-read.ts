import { useState } from "react";
import type { UseQueryResult } from "@tanstack/react-query";

/**
 * A read as a page shows it. What was read stays when a later read fails, and
 * a failure stays until the next read has ended.
 */
export interface QueryRead<T> {
  data: T | undefined;
  /** When the data were read, in milliseconds. */
  readAt: number | null;
  /** Why the last read failed. */
  failure: Error | null;
  /** The first read runs: there is neither data nor a failure to show. */
  isLoading: boolean;
  /** The last read failed, and the next one runs. */
  isRetrying: boolean;
  retry: () => void;
}

/**
 * React Query forgets the error of a query without data as soon as the next
 * read starts. This keeps the failure of the last read that ended.
 *
 * `key` names what the query reads, for a caller whose query can change: a
 * failure is not carried over to another key.
 */
export function useQueryRead<T>(
  query: UseQueryResult<T>,
  key = ""
): QueryRead<T> {
  const [last, setLast] = useState<{ key: string; failure: Error | null }>({
    key,
    failure: null,
  });
  const kept = last.key === key ? last.failure : null;
  const failure = query.isPending ? kept : query.error;
  if (last.key !== key || last.failure !== failure) setLast({ key, failure });

  return {
    data: query.data,
    readAt: query.data === undefined ? null : query.dataUpdatedAt,
    failure,
    isLoading: query.data === undefined && failure === null,
    isRetrying: failure !== null && query.fetchStatus !== "idle",
    // A read that runs already is not started over.
    retry: () => void query.refetch({ cancelRefetch: false }),
  };
}

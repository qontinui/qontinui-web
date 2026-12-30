import type { ReactNode } from "react";
import { RunLoadFailure } from "@/components/testing/RunLoadFailure";
import type { QueryRead } from "@/hooks/use-query-read";

interface LoadedListProps<T> {
  what: "the steps" | "the deficiencies";
  read: QueryRead<T>;
  children: (data: T) => ReactNode;
}

/**
 * The place of one list of a run. It says that the list is still read, or why
 * it could not be, and shows what was read once it is there.
 */
export function LoadedList<T>({ what, read, children }: LoadedListProps<T>) {
  return (
    <div className="space-y-4">
      {read.isLoading && (
        <p role="status" className="py-12 text-center text-muted-foreground">
          Loading…
        </p>
      )}
      <RunLoadFailure what={what} read={read} />
      {read.data !== undefined && children(read.data)}
    </div>
  );
}

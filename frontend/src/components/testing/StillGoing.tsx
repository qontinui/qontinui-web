import { format } from "date-fns";

import type { QueryRead } from "@/hooks/use-query-read";
import type { TestRunOverview } from "@/services/testing-service";

import { isGoing } from "./utils";

/**
 * Says of a run that has not ended that the page follows it, and as of when.
 * `useTestRun` reads it again.
 */
export function StillGoing({
  run,
  readAt,
}: Pick<QueryRead<unknown>, "readAt"> & { run: TestRunOverview }) {
  if (!isGoing(run.status) || readAt === null) return null;
  return (
    <p className="text-sm text-foreground">
      Still going. Last read at {format(readAt, "HH:mm:ss")}.
    </p>
  );
}

import type { RefObject } from "react";

import type { useOpenedIntegrationTest } from "./_hooks/useOpenedIntegrationTest";
import { RunLoadFailure } from "./RunLoadFailure";

/** Stands above the list while the run of the address could not be read. */
export function OpenedRunFailure({
  opened: { runId, selectedRun, read },
  focusAfterwards,
}: {
  opened: ReturnType<typeof useOpenedIntegrationTest>;
  focusAfterwards: RefObject<HTMLElement | null>;
}) {
  if (runId === null || selectedRun !== null) return null;
  return (
    <div className="mb-6 empty:hidden">
      <RunLoadFailure
        what="this run"
        runIds={[runId]}
        read={read}
        focusAfterwards={focusAfterwards}
      />
    </div>
  );
}

import type { useOpenedIntegrationTest } from "./_hooks/useOpenedIntegrationTest";
import { RunLoadFailure } from "./RunLoadFailure";

/** Stands above the list while the run of the address could not be read. */
export function OpenedRunFailure({
  opened: { runId, selectedRun, read, resultHeadingRef },
}: {
  opened: ReturnType<typeof useOpenedIntegrationTest>;
}) {
  if (runId === null || selectedRun !== null) return null;
  return (
    <div className="mb-6 empty:hidden">
      <RunLoadFailure
        what="this run"
        runIds={[runId]}
        read={read}
        focusAfterwards={resultHeadingRef}
      />
    </div>
  );
}

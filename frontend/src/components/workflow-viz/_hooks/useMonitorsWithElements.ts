import { useMemo } from "react";
import type { State } from "@/contexts/automation-context/types";
import type { Monitor } from "@/lib/schemas/geometry";
import { getMonitorsWithElements } from "../monitors-with-elements";
import type { CanvasMode } from "../ActiveStatesCanvas-types";

/**
 * Computes which monitor indices have positioned elements for the active states.
 * Extracted so it can run before useMonitorCanvas (which needs this data),
 * without creating a circular dependency with useActiveStatesData.
 */
export function useMonitorsWithElements(
  states: State[],
  monitors: Monitor[],
  mode: CanvasMode,
  activeStateIds?: Set<string> | string[]
): number[] {
  // Normalize activeStateIds to a Set
  const activeStateIdsSet = useMemo(() => {
    if (!activeStateIds) {
      if (mode === "config") {
        return new Set(states.map((s) => s.id));
      }
      return new Set<string>();
    }
    return activeStateIds instanceof Set
      ? activeStateIds
      : new Set(activeStateIds);
  }, [activeStateIds, mode, states]);

  return useMemo(() => {
    const activeStates = states.filter((s) => activeStateIdsSet.has(s.id));
    return getMonitorsWithElements(activeStates, monitors);
  }, [states, monitors, activeStateIdsSet]);
}

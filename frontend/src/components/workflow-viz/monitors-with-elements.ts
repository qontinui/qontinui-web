import type { State } from "@/contexts/automation-context/types";
import type { Monitor } from "@/lib/schemas/geometry";

/**
 * The indices of the monitors on which the states have a positioned image.
 * An image that is searched on all monitors (-1) can be on any of them.
 */
export function getMonitorsWithElements(
  states: State[],
  monitors: Monitor[]
): number[] {
  const indices = new Set<number>();
  for (const stateImage of states.flatMap((state) => state.stateImages ?? [])) {
    const hasPosition = stateImage.patterns?.some(
      (p) =>
        (p.offsetX !== undefined && p.offsetY !== undefined) ||
        p.searchRegions?.some((sr) => sr.x !== undefined && sr.y !== undefined)
    );
    if (!hasPosition) continue;

    const index = stateImage.monitors?.[0] ?? 0;
    if (index < 0) {
      return monitors.map((monitor) => monitor.index);
    }
    indices.add(index);
  }
  return Array.from(indices);
}

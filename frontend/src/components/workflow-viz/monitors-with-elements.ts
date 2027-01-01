import type { State } from "@/contexts/automation-context/types";
import { onDesktop, overlap } from "@/lib/extraction-placement";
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

/** The indices of the monitors on which the states have a region or location. */
export function getMonitorsWithPlaces(
  states: State[],
  monitors: Monitor[]
): number[] {
  const places = states.flatMap((state) => [
    ...(state.regions ?? []).map((region) => onDesktop(region, monitors)),
    // A location is a point
    ...(state.locations ?? []).map((location) => ({
      ...onDesktop(location, monitors),
      width: 1,
      height: 1,
    })),
  ]);
  return monitors
    .filter((monitor) => places.some((place) => overlap(place, monitor)))
    .map((monitor) => monitor.index);
}

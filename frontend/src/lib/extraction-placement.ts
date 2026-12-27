import type { SearchRegion } from "@/contexts/automation-context/types";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

interface MonitorRect extends Rect {
  index: number;
}

/** Where on the desktop an image was extracted from. */
export interface ExtractionPlacement {
  /** Bounds on the desktop, whose origin is the primary monitor's top-left. */
  bounds: Rect;
  /** The captured monitors the bounds touch, in index order. */
  monitors: MonitorRect[];
}

/** A search region without its ID and name. */
type Area = Pick<SearchRegion, "x" | "y" | "width" | "height">;

/** The monitor list of a StateImage that is searched on the whole desktop. */
const ALL_MONITORS = [-1];

/**
 * Place an extraction on the desktop.
 *
 * @param bounds Bounds in the composite image, which starts at 0,0
 * @param captured The monitors in the composite
 * @param origin Where the composite's top-left is on the desktop
 */
export function placeExtraction(
  bounds: Rect,
  captured: MonitorRect[],
  origin: { minX: number; minY: number }
): ExtractionPlacement {
  const onDesktop = {
    x: bounds.x + origin.minX,
    y: bounds.y + origin.minY,
    width: bounds.width,
    height: bounds.height,
  };
  const monitors = captured
    .filter((monitor) => overlap(onDesktop, monitor))
    .map(({ index, x, y, width, height }) => ({ index, x, y, width, height }))
    .sort((a, b) => a.index - b.index);
  return { bounds: onDesktop, monitors };
}

/**
 * The monitors and the search area for a new StateImage of an extraction.
 *
 * An area is relative to the first monitor of its StateImage, and absolute if
 * the StateImage is on all monitors.
 */
export function placeNewStateImage(placement: ExtractionPlacement): {
  monitors: number[];
  area: Area;
} {
  const [monitor, ...others] = placement.monitors;
  if (!monitor || others.length > 0) {
    return { monitors: ALL_MONITORS, area: placement.bounds };
  }
  return {
    monitors: [monitor.index],
    area: relativeTo(monitor, placement.bounds),
  };
}

/**
 * The search area for an extraction that is added to an existing StateImage, or
 * null if it is not on the StateImage's monitor alone.
 */
export function areaInStateImage(
  placement: ExtractionPlacement,
  stateImageMonitors: number[] | undefined
): Area | null {
  const searched = stateImageMonitors?.[0];
  if (searched === undefined || searched < 0) {
    return placement.bounds;
  }
  const [monitor, ...others] = placement.monitors;
  return monitor?.index === searched && others.length === 0
    ? relativeTo(monitor, placement.bounds)
    : null;
}

function relativeTo(monitor: MonitorRect, bounds: Rect): Area {
  return { ...bounds, x: bounds.x - monitor.x, y: bounds.y - monitor.y };
}

function overlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

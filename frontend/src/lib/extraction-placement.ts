import type { SearchRegion } from "@/contexts/automation-context/types";

interface Rect {
  x: number;
  y: number;
  width: number;
  height: number;
}

export interface MonitorRect extends Rect {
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

/** The monitor that places are relative to, or null if they are absolute. */
export function frameOf(monitors: number[] | undefined): number | null {
  const first = monitors?.[0];
  return first === undefined || first < 0 ? null : first;
}

/**
 * Give a place the coordinates it has for another monitor list. It stays where
 * it is on the desktop.
 *
 * @param from The monitor list that its coordinates belong to now
 * @param to The monitor list that they are to belong to
 * @param known The monitors whose place on the desktop is known
 * @returns null if it is not known where one of the two frames is
 */
export function convertFrame<T extends { x: number; y: number }>(
  place: T,
  from: number[] | undefined,
  to: number[] | undefined,
  known: MonitorRect[]
): T | null {
  if (frameOf(from) === frameOf(to)) return place;
  const source = originOf(frameOf(from), known);
  const target = originOf(frameOf(to), known);
  if (!source || !target) return null;
  return {
    ...place,
    x: place.x + source.x - target.x,
    y: place.y + source.y - target.y,
  };
}

/**
 * A place with its desktop coordinates. They are the ones that it has if it is
 * not known where its first monitor is.
 */
export function onDesktop<
  T extends { x: number; y: number; monitors?: number[]; bounds?: Rect },
>(place: T, known: MonitorRect[]): T {
  // Saved regions can have their numbers in `bounds` only
  const area = { ...place.bounds, ...place };
  return convertFrame(area, place.monitors, ALL_MONITORS, known) ?? area;
}

/**
 * Whether an area is at least partly on one of the monitors in the list that
 * its coordinates belong to. A list without a single first monitor is on all.
 */
export function isOnMonitors(
  area: Rect,
  monitors: number[] | undefined,
  known: MonitorRect[]
): boolean {
  if (frameOf(monitors) === null || monitors?.some((index) => index < 0)) {
    return true;
  }
  const absolute = convertFrame(area, monitors, ALL_MONITORS, known);
  // A monitor that is not known cannot show that the area is elsewhere
  if (!absolute) return true;
  return monitors!.some((index) => {
    const monitor = known.find((m) => m.index === index);
    return !monitor || overlap(absolute, monitor);
  });
}

function originOf(
  frame: number | null,
  known: MonitorRect[]
): { x: number; y: number } | undefined {
  return frame === null
    ? { x: 0, y: 0 }
    : known.find((monitor) => monitor.index === frame);
}

function relativeTo(monitor: MonitorRect, bounds: Rect): Area {
  return { ...bounds, x: bounds.x - monitor.x, y: bounds.y - monitor.y };
}

/** Whether two areas have a part in common. */
export function overlap(a: Rect, b: Rect): boolean {
  return (
    a.x < b.x + b.width &&
    b.x < a.x + a.width &&
    a.y < b.y + b.height &&
    b.y < a.y + a.height
  );
}

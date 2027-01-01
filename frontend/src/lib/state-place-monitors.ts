import { toast } from "sonner";
import type {
  StateLocation,
  StateRegion,
} from "@/contexts/automation-context/types";
import {
  convertFrame,
  frameOf,
  isOnMonitors,
  type MonitorRect,
} from "./extraction-placement";
import { DISPLAYS_UNKNOWN, SAME_PLACE } from "./state-image-monitors";

/** A region or a location of a state. */
type StatePlace = StateRegion | StateLocation;

interface ChangedPlace {
  kind: "region" | "location";
  name: string;
}

/** What became of regions and locations that got other monitors. */
export interface PlaceChanges {
  /** Converted, and still on a monitor of their list */
  converted: ChangedPlace[];
  /** Kept their numbers, which belonged to no monitor before */
  first: (ChangedPlace & { display: number })[];
  /** Not on any monitor of their list, as they were before or converted */
  elsewhere: ChangedPlace[];
  /** Not converted, because it is not known where the monitors are */
  unconverted: ChangedPlace[];
}

export const noPlaceChanges = (): PlaceChanges => ({
  converted: [],
  first: [],
  elsewhere: [],
  unconverted: [],
});

/** How many of the places the user has to look at again. */
export function placesToCheck(changes: PlaceChanges): number {
  return (
    changes.first.length + changes.elsewhere.length + changes.unconverted.length
  );
}

/** Whether a place is wherever its image is found, and not at its numbers. */
export function isLinkedPlace(place: StatePlace): boolean {
  return Boolean(place.referenceImageId) && !("fixed" in place && place.fixed);
}

/**
 * Give a region or location other monitors.
 *
 * Its numbers are relative to its first monitor, so they are converted when
 * that changes. It stays where it is on the desktop. Without a monitor list no
 * display was ever chosen, and its numbers are not desktop coordinates: then
 * they are kept, and the first list says what they count from.
 *
 * @param known The monitors whose place on the desktop is known
 * @param changes Collects what became of the places
 */
export function assignPlaceMonitors<T extends StatePlace>(
  place: T,
  monitors: number[],
  known: MonitorRect[],
  changes: PlaceChanges
): T {
  // Saved regions can have their numbers in `bounds` only
  const bounds = "bounds" in place ? place.bounds : undefined;
  const assigned = { ...bounds, ...place, monitors };
  if (isLinkedPlace(place)) return assigned;

  const display = frameOf(monitors);
  const changed: ChangedPlace = {
    kind: "width" in assigned ? "region" : "location",
    name: place.name || "Unnamed",
  };
  if (frameOf(place.monitors) === display) {
    // The display that the place is on can be taken from the end of the list
    if (
      isPlaceOnMonitors(place, known) &&
      !isPlaceOnMonitors(assigned, known)
    ) {
      changes.elsewhere.push(changed);
    }
    return assigned;
  }
  if (!place.monitors && display !== null) {
    changes.first.push({ ...changed, display });
    return assigned;
  }

  const converted = convertFrame(assigned, place.monitors, monitors, known);
  if (!converted) {
    changes.unconverted.push(changed);
    return assigned;
  }
  if ("bounds" in converted && converted.bounds) {
    converted.bounds = convertFrame(
      converted.bounds,
      place.monitors,
      monitors,
      known
    )!;
  }
  if (isPlaceOnMonitors(converted, known)) changes.converted.push(changed);
  else changes.elsewhere.push(changed);
  return converted;
}

/** What the numbers of a region or location count from, in the user's words. */
export function describePlaceFrame(
  place: StatePlace,
  known: MonitorRect[]
): string {
  if (!place.monitors) return "no display chosen yet";
  const display = frameOf(place.monitors);
  if (display === null) return "on the whole desktop";
  if (isPlaceOnMonitors(place, known)) return `from Display ${display}`;
  return place.monitors.length > 1
    ? `from Display ${display}, outside these displays`
    : `from Display ${display}, outside this display`;
}

/** Tell the user what became of the places, once for each outcome. */
export function reportPlaceChanges(changes: PlaceChanges): void {
  const { converted, first, elsewhere, unconverted } = changes;
  if (converted.length > 0) {
    toast.success(`${count(converted)} converted to the new display setting`, {
      description: SAME_PLACE,
    });
  }
  if (first.length > 0) {
    const displays = [...new Set(first.map((place) => place.display))].sort(
      (a, b) => a - b
    );
    toast.warning(`${count(first)} given a display for the first time`, {
      description:
        `The numbers now count from Display ${displays.join(" or ")}, ` +
        `because no display was set before. Check the place of ${listNames(first.map((place) => place.name))}.`,
    });
  }
  if (elsewhere.length > 0) {
    toast.warning(`${count(elsewhere)} not on the new display`, {
      description: `${setAgain(elsewhere)}.`,
    });
  }
  if (unconverted.length > 0) {
    toast.warning(`${count(unconverted)} not converted`, {
      description:
        `${DISPLAYS_UNKNOWN} The numbers now mean another place. ` +
        `${setAgain(unconverted)}.`,
    });
  }
}

function isPlaceOnMonitors(place: StatePlace, known: MonitorRect[]): boolean {
  const area = ("bounds" in place && place.bounds) || place;
  // A location is a point
  const { width, height } = { width: 1, height: 1, ...area };
  return isOnMonitors(
    { x: area.x, y: area.y, width: width || 1, height: height || 1 },
    place.monitors,
    known
  );
}

function count(places: ChangedPlace[]): string {
  const kinds = new Set(places.map((place) => place.kind));
  if (places.length === 1) return `1 ${places[0]!.kind} was`;
  const noun = kinds.size > 1 ? "regions and locations" : `${[...kinds][0]}s`;
  return `${places.length} ${noun} were`;
}

/** The first places by name, and how many more there are. */
export function listNames(places: string[], max = 3): string {
  const shown = places.slice(0, max);
  const more = places.length - shown.length;
  return shown.join(", ") + (more > 0 ? `, and ${more} more` : "");
}

const setAgain = (places: ChangedPlace[]) =>
  `Set again in Create Regions & Locations: ${listNames(places.map((place) => place.name))}`;

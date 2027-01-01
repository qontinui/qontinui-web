import { toast } from "sonner";
import type {
  SearchRegion,
  StateImage,
} from "@/contexts/automation-context/types";
import {
  convertFrame,
  frameOf,
  isOnMonitors,
  type MonitorRect,
} from "./extraction-placement";

/** Parts of the messages that state-place-monitors.ts uses too. */
export const SAME_PLACE = "The place on the desktop is the same as before.";
export const DISPLAYS_UNKNOWN =
  "It is not known where the displays are, because the runner is not " +
  "connected or does not have them.";

/** What became of the search regions when StateImages got other monitors. */
export interface RegionChanges {
  /** Converted, and still on a monitor of their StateImage */
  converted: number;
  /** Converted, but not on any monitor of their StateImage */
  elsewhere: number;
  /** Not converted, because it is not known where the monitors are */
  unconverted: number;
}

export const noRegionChanges = (): RegionChanges => ({
  converted: 0,
  elsewhere: 0,
  unconverted: 0,
});

/**
 * Give a StateImage other monitors.
 *
 * Its search regions are relative to its first monitor, so they are converted
 * when that changes. They stay where they are on the desktop.
 *
 * @param known The monitors whose place on the desktop is known
 * @param changes Counts what became of the regions
 */
export function assignMonitors(
  stateImage: StateImage,
  monitors: number[],
  known: MonitorRect[],
  changes: RegionChanges
): StateImage {
  const assigned = { ...stateImage, monitors };
  if (frameOf(stateImage.monitors) === frameOf(monitors)) return assigned;

  const pageBoxes = extractedPageBoxes(stateImage);
  const convert = (region: SearchRegion): SearchRegion => {
    // A linked region is wherever its image is found
    if (region.referenceImageId || pageBoxes.has(region.id)) return region;
    const converted = convertFrame(
      region,
      stateImage.monitors,
      monitors,
      known
    );
    if (!converted) {
      changes.unconverted++;
      return region;
    }
    if (isOnMonitors(converted, monitors, known)) changes.converted++;
    else changes.elsewhere++;
    return converted;
  };

  assigned.patterns = (stateImage.patterns || []).map((pattern) => ({
    ...pattern,
    searchRegions: (pattern.searchRegions || []).map(convert),
  }));
  if (stateImage.searchRegions) {
    assigned.searchRegions = stateImage.searchRegions.map(convert);
  }
  return assigned;
}

/**
 * IDs of the regions that web extraction wrote. They are places on a web page
 * and not on the desktop. It stores them on a pattern and on the StateImage;
 * the library recognizes them in the same way (`_extracted_boxes`).
 */
function extractedPageBoxes(stateImage: StateImage): Set<string> {
  if ((stateImage.source as string | undefined) !== "web-extraction") {
    return new Set();
  }
  const onPatterns = new Set(
    (stateImage.patterns || []).flatMap((pattern) =>
      (pattern.searchRegions || []).map((region) => region.id)
    )
  );
  return new Set(
    (stateImage.searchRegions || [])
      .map((region) => region.id)
      .filter((id) => onPatterns.has(id))
  );
}

/** Tell the user what became of the search regions, if there were any. */
export function reportRegionChanges(changes: RegionChanges): void {
  const regions = (count: number) =>
    count === 1 ? "1 search region was" : `${count} search regions were`;

  if (changes.converted > 0) {
    toast.success(
      `${regions(changes.converted)} converted to the new display setting`,
      { description: SAME_PLACE }
    );
  }
  if (changes.elsewhere > 0) {
    toast.warning(
      `${regions(changes.elsewhere)} set on another display than the new one`,
      { description: "Nothing is found there. Set the search regions again." }
    );
  }
  if (changes.unconverted > 0) {
    toast.warning(`${regions(changes.unconverted)} not converted`, {
      description:
        `${DISPLAYS_UNKNOWN} Set the search regions again: ` +
        "their numbers now mean another place.",
    });
  }
}

/**
 * State export functionality for qontinui
 * Exports states with all their objects (StateImage, StateRegion, StateLocation, StateString)
 */

import { Position, State } from "../contexts/automation-context/types";
import { Screenshot, ScreenshotLocation } from "../types/Screenshot";

interface QontinuiStateExport {
  version: string;
  exportDate: string;
  states: QontinuiState[];
}

interface QontinuiState {
  id: string;
  name: string;
  description: string;
  initial: boolean;
  stateImages: QontinuiStateImage[];
  stateRegions: QontinuiStateRegion[];
  stateLocations: QontinuiStateLocation[];
  stateStrings: QontinuiStateString[];
}

interface QontinuiStateImage {
  id: string;
  name: string;
  imagePath?: string; // Path to saved image file
  imageData?: string; // Base64 image data
  searchRegions: QontinuiSearchRegion[];
  fixed: boolean;
  monitors?: number[];
}

interface QontinuiSearchRegion {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
}

interface QontinuiStateRegion {
  id: string;
  name: string;
  x: number;
  y: number;
  width: number;
  height: number;
  searchRegion?: boolean; // If true, this is a SearchRegion linked to a StateImage
  monitors?: number[];
}

interface QontinuiStateLocation {
  id: string;
  name: string;
  x: number;
  y: number;
  fixed: boolean;
  anchor: boolean;
  anchorType?: string;
  referenceImageId?: string;
  offsetX: number;
  offsetY: number;
  position?: {
    percentW: number;
    percentH: number;
    positionName?: string;
  };
  monitors?: number[];
}

interface QontinuiStateString {
  id: string;
  name: string;
  value: string;
  // Type flags
  identifier?: boolean; // OCR verification
  inputText?: boolean; // To be typed (default: true)
  expectedText?: boolean; // Validation
  regexPattern?: boolean; // Regex pattern
  monitors?: number[];
}

/** The middle of the image, which the location form shows for a missing value */
const DEFAULT_PERCENT = 0.5;

interface PlacedOnImage {
  percentW?: number;
  percentH?: number;
}

/** A cleared field of the location form holds NaN, which is no percentage */
function percentOr(value: number | undefined, fallback: number): number {
  return Number.isFinite(value) ? (value as number) : fallback;
}

function positionFromPercentages(
  source: PlacedOnImage | undefined
): Position | undefined {
  if (
    !Number.isFinite(source?.percentW) &&
    !Number.isFinite(source?.percentH)
  ) {
    return undefined;
  }
  return {
    percentW: percentOr(source?.percentW, DEFAULT_PERCENT),
    percentH: percentOr(source?.percentH, DEFAULT_PERCENT),
  };
}

/**
 * Where a location sits on the image it is linked to.
 *
 * A state's copy of an annotated location does not carry the percentages of
 * the annotation, so they are read from the annotation of the same id, as long
 * as that is linked to the same image.
 */
function positionOnImage(
  location: PlacedOnImage & {
    id: string;
    referenceImageId?: string;
    position?: Position;
  },
  annotatedLocations: ScreenshotLocation[]
): Position | undefined {
  if (location.position || !location.referenceImageId) return location.position;
  return (
    positionFromPercentages(location) ??
    positionFromPercentages(
      annotatedLocations.find(
        (annotated) =>
          annotated.id === location.id &&
          annotated.referenceImageId === location.referenceImageId
      )
    )
  );
}

/**
 * Export states with screenshot data to qontinui format
 */
export function exportStatesToQontinui(
  states: State[],
  screenshots: Screenshot[]
): QontinuiStateExport {
  const annotatedLocations = screenshots.flatMap((s) => s.locations);

  const qontinuiStates: QontinuiState[] = states.map((state) => {
    // Get all screenshots associated with this state
    const stateScreenshots = screenshots.filter((s) =>
      s.associatedStates.includes(state.id)
    );

    // Collect all state images with deduplication
    const stateImages: QontinuiStateImage[] = [];
    const imageIds = new Set<string>();

    // Add StateImages from state definition
    if (state.stateImages) {
      state.stateImages.forEach((stateImage) => {
        if (!imageIds.has(stateImage.id)) {
          imageIds.add(stateImage.id);
          // Get image data and fixed flag from first pattern
          const firstPattern = stateImage.patterns?.[0];
          stateImages.push({
            id: stateImage.id,
            name: stateImage.name,
            imageData: firstPattern?.imageId, // Pattern references image by ID
            searchRegions: (stateImage.searchRegions || []).map((sr) => ({
              id: sr.id,
              name: sr.name,
              x: sr.x,
              y: sr.y,
              width: sr.width,
              height: sr.height,
            })),
            fixed: firstPattern?.fixed || false,
          });
        }
      });
    }

    // Add StateImages from screenshots (if not already added)
    stateScreenshots.forEach((screenshot) => {
      // Create a StateImage for each screenshot
      const stateImageId = `state_image_${screenshot.id}`;

      // Find SearchRegions (regions of type SearchRegion linked to this StateImage)
      const searchRegions = screenshot.regions
        .filter((r) => r.type === "SearchRegion")
        .map((r) => ({
          id: r.id,
          name: r.name,
          x: r.bounds.x,
          y: r.bounds.y,
          width: r.bounds.width,
          height: r.bounds.height,
        }));

      // Only add if not already present
      if (!imageIds.has(stateImageId)) {
        imageIds.add(stateImageId);
        stateImages.push({
          id: stateImageId,
          name: screenshot.name,
          imageData: screenshot.imageData,
          searchRegions,
          fixed: false,
        });
      }
    });

    // Collect all state regions with deduplication
    const stateRegions: QontinuiStateRegion[] = [];
    const regionIds = new Set<string>();

    // Add StateRegions from state definition
    if (state.regions) {
      state.regions.forEach((region) => {
        if (!regionIds.has(region.id)) {
          regionIds.add(region.id);
          stateRegions.push({
            id: region.id,
            name: region.name,
            x: region.x,
            y: region.y,
            width: region.width,
            height: region.height,
            searchRegion: false,
          });
        }
      });
    }

    // Add StateRegions from screenshots
    stateScreenshots.forEach((screenshot) => {
      screenshot.regions
        .filter((r) => r.type === "StateRegion")
        .forEach((region) => {
          if (!regionIds.has(region.id)) {
            regionIds.add(region.id);
            stateRegions.push({
              id: region.id,
              name: region.name,
              x: region.bounds.x,
              y: region.bounds.y,
              width: region.bounds.width,
              height: region.bounds.height,
              searchRegion: false,
            });
          }
        });
    });

    // Collect all state locations with deduplication
    const stateLocations: QontinuiStateLocation[] = [];
    const locationIds = new Set<string>();

    // Add StateLocations from state definition
    if (state.locations) {
      state.locations.forEach((location) => {
        if (!locationIds.has(location.id)) {
          locationIds.add(location.id);
          stateLocations.push({
            id: location.id,
            name: location.name,
            x: location.x,
            y: location.y,
            fixed: location.fixed ?? false,
            anchor: location.anchor ?? false,
            referenceImageId: location.referenceImageId,
            offsetX: location.offsetX ?? 0,
            offsetY: location.offsetY ?? 0,
            position: positionOnImage(location, annotatedLocations),
          });
        }
      });
    }

    // Add StateLocations from screenshots
    stateScreenshots.forEach((screenshot) => {
      screenshot.locations.forEach((location) => {
        if (!locationIds.has(location.id)) {
          locationIds.add(location.id);
          stateLocations.push({
            id: location.id,
            name: location.name,
            x: location.x,
            y: location.y,
            fixed: location.fixed || false,
            anchor: location.anchor || false,
            anchorType: location.anchorType,
            referenceImageId: location.referenceImageId,
            offsetX: location.offsetX || 0,
            offsetY: location.offsetY || 0,
            position: positionOnImage(location, annotatedLocations),
          });
        }
      });
    });

    // Collect all state strings with deduplication
    const stateStrings: QontinuiStateString[] = [];
    const stringIds = new Set<string>();

    (state.strings || []).forEach((str) => {
      if (!stringIds.has(str.id)) {
        stringIds.add(str.id);
        stateStrings.push({
          id: str.id,
          name: str.name,
          value: str.value,
          identifier: str.identifier,
          inputText: str.inputText,
          expectedText: str.expectedText,
          regexPattern: str.regexPattern,
        });
      }
    });

    return {
      id: state.id,
      name: state.name,
      description: state.description || "",
      initial: state.initial || false,
      stateImages,
      stateRegions,
      stateLocations,
      stateStrings,
    };
  });

  return {
    version: "1.0.0",
    exportDate: new Date().toISOString(),
    states: qontinuiStates,
  };
}

/**
 * Export to JSON file
 */
export function downloadStateExport(
  states: State[],
  screenshots: Screenshot[],
  filename: string = "qontinui-states.json"
): void {
  const exportData = exportStatesToQontinui(states, screenshots);
  const jsonString = JSON.stringify(exportData, null, 2);
  const blob = new Blob([jsonString], { type: "application/json" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

/** A text as a Python literal: JSON's escapes mean the same in Python */
function pythonString(text: string): string {
  return JSON.stringify(text);
}

function pythonBoolean(value: boolean | undefined): string {
  return value ? "True" : "False";
}

/** The `monitors=` argument, or nothing when no monitor is chosen */
function monitorsArgument(monitors: number[] | undefined): string[] {
  return monitors?.length ? [`monitors=[${monitors.join(", ")}]`] : [];
}

/**
 * Generate Python code for state definition
 */
export function generatePythonStateCode(state: QontinuiState): string {
  const lines: string[] = [];

  lines.push(`# State: ${pythonString(state.name)}`);
  lines.push(`state = State()`);
  lines.push(`state.name = ${pythonString(state.name)}`);
  lines.push(`state.description = ${pythonString(state.description)}`);
  lines.push(`state.is_initial = ${pythonBoolean(state.initial)}`);
  lines.push("");

  // Add StateImages
  if (state.stateImages.length > 0) {
    lines.push("# StateImages");
    lines.push(
      "# This file does not contain the pictures: load each one into its Image."
    );
    state.stateImages.forEach((img) => {
      const name = pythonString(img.name);
      const params = [
        `Image(name=${name})`,
        `name=${name}`,
        ...monitorsArgument(img.monitors),
      ];
      lines.push(`# Image id, for reference_image_id: ${pythonString(img.id)}`);
      lines.push(
        `state_image = StateImage(${params.join(", ")}).set_fixed(${pythonBoolean(img.fixed)})`
      );

      // Add SearchRegions
      if (img.searchRegions.length > 0) {
        lines.push(`search_regions = SearchRegions()`);
        img.searchRegions.forEach((sr) => {
          lines.push(
            `search_regions.add_region(Region(${sr.x}, ${sr.y}, ${sr.width}, ${sr.height}))`
          );
        });
        lines.push(`state_image.set_search_regions(search_regions)`);
      }

      lines.push(`state.add_state_image(state_image)`);
      lines.push("");
    });
  }

  // Add StateRegions
  if (state.stateRegions.length > 0) {
    lines.push("# StateRegions");
    state.stateRegions.forEach((region) => {
      const params = [
        `Region(${region.x}, ${region.y}, ${region.width}, ${region.height})`,
        `name=${pythonString(region.name)}`,
        ...monitorsArgument(region.monitors),
      ];
      lines.push(`state.add_state_region(StateRegion(${params.join(", ")}))`);
    });
    lines.push("");
  }

  // Add StateLocations
  if (state.stateLocations.length > 0) {
    lines.push("# StateLocations");
    state.stateLocations.forEach((loc) => {
      const name = pythonString(loc.name);
      const params: string[] = [];
      params.push(`x=${loc.x}`);
      params.push(`y=${loc.y}`);
      params.push(`name=${name}`);
      params.push(`fixed=${pythonBoolean(loc.fixed)}`);

      if (loc.referenceImageId) {
        params.push(`reference_image_id=${pythonString(loc.referenceImageId)}`);
        // Without a position the library ignores the image
        const percentW = percentOr(loc.position?.percentW, DEFAULT_PERCENT);
        const percentH = percentOr(loc.position?.percentH, DEFAULT_PERCENT);
        params.push(
          `position=Position(percent_w=${percentW}, percent_h=${percentH})`
        );
      }
      if (loc.offsetX !== 0) {
        params.push(`offset_x=${loc.offsetX}`);
      }
      if (loc.offsetY !== 0) {
        params.push(`offset_y=${loc.offsetY}`);
      }

      lines.push(`location = Location(${params.join(", ")})`);

      if (loc.anchor) {
        lines.push(
          `# This location is also used as an anchor (${loc.anchorType || "CENTER"})`
        );
      }

      const stateLocationParams = [
        "location",
        `name=${name}`,
        `_fixed=${pythonBoolean(loc.fixed)}`,
        `_anchor=${pythonBoolean(loc.anchor)}`,
        ...monitorsArgument(loc.monitors),
      ];
      lines.push(
        `state.add_state_location(StateLocation(${stateLocationParams.join(", ")}))`
      );
      lines.push("");
    });
  }

  // Add StateStrings
  if (state.stateStrings.length > 0) {
    lines.push("# StateStrings");
    state.stateStrings.forEach((str) => {
      const params = [
        pythonString(str.value),
        `name=${pythonString(str.name)}`,
        `_identifier=${pythonBoolean(str.identifier)}`,
        // A string is typed unless it says otherwise, as the string form shows
        `_input_text=${pythonBoolean(str.inputText ?? true)}`,
        `_expected_text=${pythonBoolean(str.expectedText)}`,
        `_regex=${pythonBoolean(str.regexPattern)}`,
      ];
      if (str.monitors?.length) {
        // The library's StateString has no monitors
        lines.push(`# Monitors of the next string: ${str.monitors.join(", ")}`);
      }
      lines.push(`state.add_state_string(StateString(${params.join(", ")}))`);
    });
    lines.push("");
  }

  return lines.join("\n");
}

/**
 * Export states as Python code
 */
export function downloadPythonStateCode(
  states: State[],
  screenshots: Screenshot[],
  filename: string = "qontinui_states.py"
): void {
  const exportData = exportStatesToQontinui(states, screenshots);

  const lines: string[] = [];
  lines.push('"""');
  lines.push("Qontinui State Definitions");
  lines.push(`Generated: ${new Date().toISOString()}`);
  lines.push('"""');
  lines.push("");
  lines.push(
    "from qontinui.model.element import Image, Location, Position, Region"
  );
  lines.push("from qontinui.model.search_regions import SearchRegions");
  lines.push(
    "from qontinui.model.state import State, StateImage, StateLocation, StateRegion, StateString"
  );
  lines.push("");
  lines.push("");

  exportData.states.forEach((state) => {
    lines.push(generatePythonStateCode(state));
    lines.push("");
    lines.push("# " + "=".repeat(50));
    lines.push("");
  });

  const pythonCode = lines.join("\n");
  const blob = new Blob([pythonCode], { type: "text/plain" });
  const url = URL.createObjectURL(blob);

  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  document.body.removeChild(a);
  URL.revokeObjectURL(url);
}

import {
  Screenshot,
  ScreenshotRegion,
  ScreenshotLocation,
} from "../../../types/Screenshot";
import {
  StateRegion as ContextStateRegion,
  StateLocation as ContextStateLocation,
  SearchRegion as ContextSearchRegion,
  State,
  StateImage,
  Pattern,
} from "../../../contexts/automation-context/types";
import { toast } from "sonner";
import { useAutomation } from "../../../contexts/automation-context";
import { useKnownMonitors } from "../../../hooks/useKnownMonitors";
import {
  convertFrame,
  frameOf,
  isOnMonitors,
} from "../../../lib/extraction-placement";
import {
  convertToContextRegion,
  convertToContextLocation,
} from "../screenshot-annotation-utils";

interface AnnotationStateSetters {
  setScreenshots: React.Dispatch<React.SetStateAction<Screenshot[]>>;
  setSelectedScreenshot: (screenshot: Screenshot | null) => void;
  setSelectedRegion: (region: ScreenshotRegion | null) => void;
  setSelectedLocation: (location: ScreenshotLocation | null) => void;
  setOpenRegions: React.Dispatch<React.SetStateAction<ScreenshotRegion[]>>;
  setOpenLocations: React.Dispatch<React.SetStateAction<ScreenshotLocation[]>>;
  setActiveRegionTab: (id: string | null) => void;
  setActiveLocationTab: (id: string | null) => void;
  setShowRegionPanel: (show: boolean) => void;
  setShowLocationPanel: (show: boolean) => void;
}

interface AnnotationStateValues {
  selectedScreenshot: Screenshot | null;
  openRegions: ScreenshotRegion[];
  openLocations: ScreenshotLocation[];
  activeRegionTab: string | null;
  activeLocationTab: string | null;
}

/**
 * Lay a converted annotation over the state's item of the same id, so that
 * what is set only on the state's item (monitors, action history, ...) stays.
 *
 * `stale` names the fields of the state's item that the annotation makes out
 * of date and the converter may not return. A field that the converter returns
 * always wins, also when it is undefined: that is how removing a link arrives.
 * The place on an image belongs to that image, so it goes when the link does.
 */
function layOverExisting<T extends { id: string; referenceImageId?: string }>(
  existingItems: T[] | undefined,
  converted: T,
  stale: Partial<T> = {}
): T {
  const existing = existingItems?.find((item) => item.id === converted.id);
  if (!existing) return converted;
  const placeOnOtherImage =
    existing.referenceImageId === converted.referenceImageId
      ? {}
      : { position: undefined, offsetX: undefined, offsetY: undefined };
  return { ...existing, ...placeOnOtherImage, ...stale, ...converted };
}

type Area = Pick<ContextSearchRegion, "x" | "y" | "width" | "height">;

const areaOf = ({ x, y, width, height }: Area): Area => ({
  x,
  y,
  width,
  height,
});

export function useAnnotationOperations(
  states: State[],
  stateValues: AnnotationStateValues,
  stateSetters: AnnotationStateSetters,
  debouncedSave: () => void
) {
  const {
    screenshots: projectScreenshots,
    updateState,
    updateScreenshot,
  } = useAutomation();

  const {
    selectedScreenshot,
    openRegions,
    openLocations,
    activeRegionTab,
    activeLocationTab,
  } = stateValues;

  const {
    setScreenshots,
    setSelectedScreenshot,
    setSelectedRegion,
    setSelectedLocation,
    setOpenRegions,
    setOpenLocations,
    setActiveRegionTab,
    setActiveLocationTab,
    setShowRegionPanel,
    setShowLocationPanel,
  } = stateSetters;

  const knownMonitors = useKnownMonitors();

  /**
   * The monitor list that the pixels of the screenshot are relative to, or
   * undefined for a file whose monitor is not known. Its pixels are then stored
   * as they are, as if it shows the monitor of the item they are stored on.
   */
  const capturedOn =
    frameOf(selectedScreenshot?.monitors) === null
      ? undefined
      : selectedScreenshot?.monitors;

  /**
   * Whether the state's item keeps its own place: the annotation was not moved
   * in this edit. The editor may have given the item other coordinates since it
   * was drawn. The numbers of a linked item mean nothing, so they do not stay.
   */
  const keepsPlace = (
    existing: { referenceImageId?: string } | undefined,
    before: object | undefined,
    now: object
  ): boolean =>
    !!existing &&
    !existing.referenceImageId &&
    JSON.stringify(before) === JSON.stringify(now);

  const regionKeepsPlace = (
    existing: { referenceImageId?: string } | undefined,
    region: ScreenshotRegion
  ): boolean => {
    const before = selectedScreenshot?.regions.find((r) => r.id === region.id);
    return keepsPlace(
      existing,
      before && areaOf(before.bounds),
      areaOf(region.bounds)
    );
  };

  /** Monitors for an item that is given the pixels of the screenshot. */
  const monitorsForPixels = (
    existing: { monitors?: number[] } | undefined,
    linkedTo: string | undefined
  ): { monitors?: number[] } =>
    !linkedTo &&
    capturedOn &&
    frameOf(existing?.monitors) !== frameOf(capturedOn)
      ? { monitors: capturedOn }
      : {};

  // Persist screenshot annotations to context
  const persistScreenshotToContext = async (screenshot: Screenshot) => {
    // Find the corresponding project screenshot
    const projectScreenshot = projectScreenshots.find(
      (ps) => ps.id === screenshot.id
    );
    if (!projectScreenshot) return;

    // Update with regions and locations
    await updateScreenshot({
      ...projectScreenshot,
      regions: screenshot.regions,
      locations: screenshot.locations,
      associatedStates: screenshot.associatedStates,
    });
  };

  const syncRegionsToState = async (
    stateId: string,
    regions: ScreenshotRegion[]
  ) => {
    const state = states.find((s) => s.id === stateId);
    if (!state) return;

    // Separate StateRegions and SearchRegions
    const stateRegions = regions.filter(
      (r: ScreenshotRegion) => r.stateId === stateId && r.type === "StateRegion"
    );
    const searchRegions = regions.filter(
      (r: ScreenshotRegion) =>
        r.type === "SearchRegion" && r.saveToStateImageStateId === stateId
    );

    // Convert StateRegions
    const screenshotContextRegions = stateRegions.map((region) => {
      const converted = convertToContextRegion(region);
      const existing = state.regions?.find((r) => r.id === region.id);
      return layOverExisting<ContextStateRegion>(
        state.regions,
        {
          ...converted,
          ...(existing && regionKeepsPlace(existing, region)
            ? areaOf(existing.bounds ?? existing)
            : monitorsForPixels(existing, converted.referenceImageId)),
        },
        {
          // The rectangle is in x, y, width and height now
          bounds: undefined,
        }
      );
    });

    // Get existing StateRegions that are NOT from screenshots (keep them)
    const screenshotRegionIds = new Set(
      screenshotContextRegions.map((r: ContextStateRegion) => r.id)
    );
    const existingNonScreenshotRegions = (state.regions || []).filter(
      (r: ContextStateRegion) => !screenshotRegionIds.has(r.id)
    );

    // Merge StateRegions: keep existing non-screenshot regions + add/update screenshot regions
    const mergedRegions = [
      ...existingNonScreenshotRegions,
      ...screenshotContextRegions,
    ];

    // Search regions that need the user's attention
    const elsewhere: string[] = [];
    const unconverted: string[] = [];

    // Handle SearchRegions - they belong to Patterns, not State.regions
    const updatedStateImages = state.stateImages.map((image: StateImage) => {
      // Find SearchRegions for this StateImage using saveToStateImageId
      const searchRegionsForImage = searchRegions.filter(
        (r: ScreenshotRegion) => r.saveToStateImageId === image.id
      );

      if (searchRegionsForImage.length === 0) return image;

      // Add/update SearchRegions in the first pattern
      const updatedPatterns = image.patterns.map(
        (pattern: Pattern, idx: number) => {
          if (idx === 0) {
            // Convert screenshot SearchRegions to Pattern SearchRegions
            const patternSearchRegions = searchRegionsForImage.map(
              (r: ScreenshotRegion) => {
                const existing = pattern.searchRegions.find(
                  (sr) => sr.id === r.id
                );
                let area = areaOf(r.bounds);
                if (existing && regionKeepsPlace(existing, r)) {
                  area = areaOf(existing);
                } else if (capturedOn && !r.linkedStateObjectId) {
                  // A search region is relative to its StateImage's monitor
                  const place = convertFrame(
                    area,
                    capturedOn,
                    image.monitors,
                    knownMonitors
                  );
                  const label = `"${r.name}" on "${image.name}"`;
                  if (!place) {
                    unconverted.push(label);
                  } else {
                    area = place;
                    if (!isOnMonitors(area, image.monitors, knownMonitors)) {
                      elsewhere.push(label);
                    }
                  }
                }
                return layOverExisting<ContextSearchRegion>(
                  pattern.searchRegions,
                  {
                    id: r.id,
                    name: r.name,
                    ...area,
                    referenceImageId: r.linkedStateObjectId, // Link to the StateImage that defines position
                  }
                );
              }
            );

            // Merge with existing search regions
            const mergedSearchRegions = [
              ...pattern.searchRegions.filter(
                (sr) => !patternSearchRegions.find((psr) => psr.id === sr.id)
              ),
              ...patternSearchRegions,
            ];

            return { ...pattern, searchRegions: mergedSearchRegions };
          }
          return pattern;
        }
      );

      return { ...image, patterns: updatedPatterns };
    });

    await updateState({
      ...state,
      regions: mergedRegions,
      stateImages: updatedStateImages,
    });

    if (elsewhere.length > 0) {
      toast.warning(
        `Search region on another display: ${elsewhere.join(", ")}`,
        {
          id: "annotation-region-elsewhere",
          description:
            "The StateImage is not set on the display of the screenshot, so " +
            "nothing is found there. Select that display for the StateImage.",
        }
      );
    }
    if (unconverted.length > 0) {
      toast.warning(`Search region not converted: ${unconverted.join(", ")}`, {
        id: "annotation-region-unconverted",
        description:
          "It could not be converted to the displays of the StateImage, " +
          "because it is not known where the displays are. Connect the runner " +
          "and draw the region again.",
      });
    }
  };

  const syncLocationsToState = async (
    stateId: string,
    locations: ScreenshotLocation[]
  ) => {
    const state = states.find((s) => s.id === stateId);
    if (!state) return;

    // Convert screenshot locations for this state
    const screenshotContextLocations = locations
      .filter((l: ScreenshotLocation) => l.stateId === stateId)
      .map((location) => {
        const converted = convertToContextLocation(location);
        const existing = state.locations?.find((l) => l.id === location.id);
        const before = selectedScreenshot?.locations.find(
          (l) => l.id === location.id
        );
        const unmoved = keepsPlace(
          existing,
          before && { x: before.x, y: before.y },
          { x: location.x, y: location.y }
        );
        return layOverExisting<ContextStateLocation>(
          state.locations,
          {
            ...converted,
            ...(existing && unmoved
              ? { x: existing.x, y: existing.y }
              : monitorsForPixels(existing, converted.referenceImageId)),
          },
          {
            // The annotation owns the place on the image
            position: undefined,
            anchorType: undefined,
            percentW: undefined,
            percentH: undefined,
          }
        );
      });

    // Get existing locations that are NOT from screenshots (keep them)
    const screenshotLocationIds = new Set(
      screenshotContextLocations.map((l: { id: string }) => l.id)
    );
    const existingNonScreenshotLocations = (state.locations || []).filter(
      (l: { id: string }) => !screenshotLocationIds.has(l.id)
    );

    // Merge: keep existing non-screenshot locations + add/update screenshot locations
    const mergedLocations = [
      ...existingNonScreenshotLocations,
      ...screenshotContextLocations,
    ];

    await updateState({
      ...state,
      locations: mergedLocations,
    });
  };

  const handleRegionCreate = async (region: ScreenshotRegion) => {
    if (!selectedScreenshot) return;

    const updatedScreenshot = {
      ...selectedScreenshot,
      regions: [...selectedScreenshot.regions, region],
    };

    setScreenshots((prev) =>
      prev.map((s) => (s.id === selectedScreenshot.id ? updatedScreenshot : s))
    );
    setSelectedScreenshot(updatedScreenshot);
    setSelectedRegion(region);

    // Add to open regions and show panel
    if (!openRegions.find((r) => r.id === region.id)) {
      setOpenRegions((prev) => [...prev, region]);
    }
    setActiveRegionTab(region.id);
    setShowRegionPanel(true);

    // Persist to context
    await persistScreenshotToContext(updatedScreenshot);

    // Sync to state
    // For StateRegion, use stateId; for SearchRegion, use saveToStateImageStateId
    const targetStateId =
      region.type === "SearchRegion"
        ? region.saveToStateImageStateId
        : region.stateId;

    if (targetStateId) {
      await syncRegionsToState(targetStateId, updatedScreenshot.regions);
    }

    // Trigger auto-save
    debouncedSave();
  };

  const handleLocationCreate = async (location: ScreenshotLocation) => {
    if (!selectedScreenshot) return;

    const updatedScreenshot = {
      ...selectedScreenshot,
      locations: [...selectedScreenshot.locations, location],
    };

    setScreenshots((prev) =>
      prev.map((s) => (s.id === selectedScreenshot.id ? updatedScreenshot : s))
    );
    setSelectedScreenshot(updatedScreenshot);
    setSelectedLocation(location);

    // Add to open locations and show panel
    if (!openLocations.find((l) => l.id === location.id)) {
      setOpenLocations((prev) => [...prev, location]);
    }
    setActiveLocationTab(location.id);
    setShowLocationPanel(true);

    // Persist to context
    await persistScreenshotToContext(updatedScreenshot);

    // Sync to state if location has a stateId
    if (location.stateId) {
      await syncLocationsToState(location.stateId, updatedScreenshot.locations);
    }

    // Trigger auto-save
    debouncedSave();
  };

  const handleRegionUpdate = async (updatedRegion: ScreenshotRegion) => {
    if (!selectedScreenshot) return;

    const updatedScreenshot = {
      ...selectedScreenshot,
      regions: selectedScreenshot.regions.map((r) =>
        r.id === updatedRegion.id ? updatedRegion : r
      ),
    };

    setScreenshots((prev) =>
      prev.map((s) => (s.id === selectedScreenshot.id ? updatedScreenshot : s))
    );
    setSelectedScreenshot(updatedScreenshot);
    setSelectedRegion(updatedRegion);

    // Update in open regions
    setOpenRegions((prev) =>
      prev.map((r) => (r.id === updatedRegion.id ? updatedRegion : r))
    );

    // Persist to context
    await persistScreenshotToContext(updatedScreenshot);

    // Sync to state
    // For StateRegion, use stateId; for SearchRegion, use saveToStateImageStateId
    const targetStateId =
      updatedRegion.type === "SearchRegion"
        ? updatedRegion.saveToStateImageStateId
        : updatedRegion.stateId;

    if (targetStateId) {
      await syncRegionsToState(targetStateId, updatedScreenshot.regions);
    }

    // Trigger auto-save
    debouncedSave();
  };

  const handleRegionDelete = async (regionId: string) => {
    if (!selectedScreenshot) return;

    const deletedRegion = selectedScreenshot.regions.find(
      (r) => r.id === regionId
    );
    const updatedScreenshot = {
      ...selectedScreenshot,
      regions: selectedScreenshot.regions.filter((r) => r.id !== regionId),
    };

    setScreenshots((prev) =>
      prev.map((s) => (s.id === selectedScreenshot.id ? updatedScreenshot : s))
    );
    setSelectedScreenshot(updatedScreenshot);
    setSelectedRegion(null);

    // Remove from open regions
    setOpenRegions((prev) => prev.filter((r) => r.id !== regionId));
    if (activeRegionTab === regionId) {
      const remaining = openRegions.filter((r) => r.id !== regionId);
      const firstRemaining = remaining[0];
      setActiveRegionTab(
        remaining.length > 0 && firstRemaining ? firstRemaining.id : null
      );
      if (remaining.length === 0) {
        setShowRegionPanel(false);
      }
    }

    // Persist to context
    await persistScreenshotToContext(updatedScreenshot);

    // Sync to state if region had a stateId or saveToStateImageStateId
    const targetStateId =
      deletedRegion?.type === "SearchRegion"
        ? deletedRegion.saveToStateImageStateId
        : deletedRegion?.stateId;

    if (targetStateId && deletedRegion) {
      const state = states.find((s) => s.id === targetStateId);
      if (state) {
        if (deletedRegion.type === "StateRegion") {
          // Remove from State.regions array
          const updatedRegions =
            state.regions?.filter(
              (r: ContextStateRegion) => r.id !== regionId
            ) ?? [];

          await updateState({
            ...state,
            regions: updatedRegions,
          });
        } else if (deletedRegion.type === "SearchRegion") {
          // Remove from Pattern.searchRegions
          const updatedStateImages = state.stateImages.map(
            (image: StateImage) => {
              if (deletedRegion.saveToStateImageId === image.id) {
                const updatedPatterns = image.patterns.map(
                  (pattern: Pattern) => ({
                    ...pattern,
                    searchRegions: pattern.searchRegions.filter(
                      (sr) => sr.id !== regionId
                    ),
                  })
                );
                return { ...image, patterns: updatedPatterns };
              }
              return image;
            }
          );

          await updateState({
            ...state,
            stateImages: updatedStateImages,
          });
        }
      }
    }

    // Trigger auto-save
    debouncedSave();
  };

  const handleLocationUpdate = async (updatedLocation: ScreenshotLocation) => {
    if (!selectedScreenshot) return;

    const updatedScreenshot = {
      ...selectedScreenshot,
      locations: selectedScreenshot.locations.map((l) =>
        l.id === updatedLocation.id ? updatedLocation : l
      ),
    };

    setScreenshots((prev) =>
      prev.map((s) => (s.id === selectedScreenshot.id ? updatedScreenshot : s))
    );
    setSelectedScreenshot(updatedScreenshot);
    setSelectedLocation(updatedLocation);

    // Update in open locations
    setOpenLocations((prev) =>
      prev.map((l) => (l.id === updatedLocation.id ? updatedLocation : l))
    );

    // Persist to context
    await persistScreenshotToContext(updatedScreenshot);

    // Sync to state if location has a stateId
    if (updatedLocation.stateId) {
      await syncLocationsToState(
        updatedLocation.stateId,
        updatedScreenshot.locations
      );
    }

    // Trigger auto-save
    debouncedSave();
  };

  const handleLocationDelete = async (locationId: string) => {
    if (!selectedScreenshot) return;

    const deletedLocation = selectedScreenshot.locations.find(
      (l) => l.id === locationId
    );
    const updatedScreenshot = {
      ...selectedScreenshot,
      locations: selectedScreenshot.locations.filter(
        (l) => l.id !== locationId
      ),
    };

    setScreenshots((prev) =>
      prev.map((s) => (s.id === selectedScreenshot.id ? updatedScreenshot : s))
    );
    setSelectedScreenshot(updatedScreenshot);
    setSelectedLocation(null);

    // Remove from open locations
    setOpenLocations((prev) => prev.filter((l) => l.id !== locationId));
    if (activeLocationTab === locationId) {
      const remaining = openLocations.filter((l) => l.id !== locationId);
      const firstRemaining = remaining[0];
      setActiveLocationTab(
        remaining.length > 0 && firstRemaining ? firstRemaining.id : null
      );
      if (remaining.length === 0) {
        setShowLocationPanel(false);
      }
    }

    // Persist to context
    await persistScreenshotToContext(updatedScreenshot);

    // Sync to state if location had a stateId
    if (deletedLocation?.stateId) {
      await syncLocationsToState(
        deletedLocation.stateId,
        updatedScreenshot.locations
      );
    }

    // Trigger auto-save
    debouncedSave();
  };

  const handleStateAssociation = async (stateIds: string[]) => {
    if (!selectedScreenshot) return;

    const updatedScreenshot = {
      ...selectedScreenshot,
      associatedStates: stateIds,
    };

    setScreenshots((prev) =>
      prev.map((s) => (s.id === selectedScreenshot.id ? updatedScreenshot : s))
    );
    setSelectedScreenshot(updatedScreenshot);

    // Persist to context
    await persistScreenshotToContext(updatedScreenshot);

    // Trigger auto-save
    debouncedSave();
  };

  return {
    handleRegionCreate,
    handleLocationCreate,
    handleRegionUpdate,
    handleRegionDelete,
    handleLocationUpdate,
    handleLocationDelete,
    handleStateAssociation,
  };
}

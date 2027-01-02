import { useRef } from "react";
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
import {
  findSearchRegion,
  isFrameUnknownOn,
  removeSearchRegion,
  writeSearchRegions,
} from "./search-region-copies";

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

const sameArea = (a: Area, b: Area): boolean =>
  JSON.stringify(areaOf(a)) === JSON.stringify(areaOf(b));

/** Where the state's copy of a region annotation is kept. */
function regionHome(region: ScreenshotRegion): {
  stateId?: string;
  imageId?: string;
} {
  return region.type === "SearchRegion"
    ? {
        stateId: region.saveToStateImageStateId,
        imageId: region.saveToStateImageId,
      }
    : { stateId: region.stateId };
}

function hasSameHome(a: ScreenshotRegion, b: ScreenshotRegion): boolean {
  const homeA = regionHome(a);
  const homeB = regionHome(b);
  return (
    a.type === b.type &&
    homeA.stateId === homeB.stateId &&
    homeA.imageId === homeB.imageId
  );
}

/**
 * What was taken out of a state for an annotation that moves: the last item of
 * each region type, with the annotation as it was then. Each type has its own,
 * because their numbers are relative to different monitors: those of a search
 * region belong to its StateImage, whose monitors are kept here.
 */
interface HeldRegion {
  region?: { item: ContextStateRegion; from: ScreenshotRegion };
  search?: {
    item: ContextSearchRegion;
    from: ScreenshotRegion;
    monitors?: number[];
    /** Where it was put instead, if its place could not be converted there. */
    insteadAt?: Area;
  };
  latest: ContextStateRegion | ContextSearchRegion;
}

/** What a search region can take over from a region of either type. */
function asSearchRegion(
  held: ContextStateRegion | ContextSearchRegion
): ContextSearchRegion {
  const { id, name, x, y, width, height } = held;
  const { referenceImageId, position, offsetX, offsetY } = held;
  const frameUnknown = "frameUnknown" in held ? held.frameUnknown : undefined;
  return {
    id,
    name,
    x,
    y,
    width,
    height,
    ...(referenceImageId !== undefined && { referenceImageId }),
    ...(position !== undefined && { position }),
    ...(offsetX !== undefined && { offsetX }),
    ...(offsetY !== undefined && { offsetY }),
    ...(frameUnknown && { frameUnknown }),
  };
}

/** The state without the copy of this region annotation. */
function withoutRegion(state: State, region: ScreenshotRegion): State {
  if (region.type === "StateRegion") {
    return {
      ...state,
      regions: (state.regions || []).filter((r) => r.id !== region.id),
    };
  }
  return {
    ...state,
    stateImages: state.stateImages.map((image: StateImage) =>
      image.id === region.saveToStateImageId
        ? removeSearchRegion(image, region.id)
        : image
    ),
  };
}

/** The state without the copy of this location annotation. */
function withoutLocation(state: State, locationId: string): State {
  return {
    ...state,
    locations: (state.locations || []).filter((l) => l.id !== locationId),
  };
}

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

  // What was taken out of a state, by annotation id. The property panels move an
  // annotation in steps (first the state, then the image; one type, then back),
  // and between two steps it can have no place in any state. What only the
  // state's item holds (its own place, monitors, metadata, offsets, ...) waits
  // here for the edit that gives the annotation its next place.
  const heldRegions = useRef(new Map<string, HeldRegion>());
  const heldLocations = useRef(
    new Map<string, { item: ContextStateLocation; from: ScreenshotLocation }>()
  );

  const holdRegion = (from: ScreenshotRegion) => {
    const state = states.find((s) => s.id === regionHome(from).stateId);
    const before = heldRegions.current.get(from.id);
    if (from.type === "StateRegion") {
      const item = state?.regions?.find((r) => r.id === from.id);
      if (!item) return;
      const region = { item, from };
      heldRegions.current.set(from.id, { ...before, region, latest: item });
      return;
    }
    const image = state?.stateImages.find(
      (i) => i.id === from.saveToStateImageId
    );
    const item = image && findSearchRegion(image, from.id);
    if (!item) return;
    const instead = before?.search?.insteadAt;
    if (instead && sameArea(instead, item)) {
      // Nobody has placed it since, so its last own place still counts
      heldRegions.current.set(from.id, { ...before, latest: item });
      return;
    }
    const search = { item, from, monitors: image?.monitors };
    heldRegions.current.set(from.id, { ...before, search, latest: item });
  };

  const holdLocation = (location: ScreenshotLocation) => {
    const copy = states
      .find((s) => s.id === location.stateId)
      ?.locations?.find((l) => l.id === location.id);
    if (copy) {
      heldLocations.current.set(location.id, { item: copy, from: location });
    }
  };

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

  /** `movedFrom` is an annotation as it was before it got another home. */
  const syncRegionsToState = async (
    stateId: string,
    regions: ScreenshotRegion[],
    movedFrom?: ScreenshotRegion
  ) => {
    const found = states.find((s) => s.id === stateId);
    if (!found) return;
    const state =
      movedFrom && regionHome(movedFrom).stateId === stateId
        ? withoutRegion(found, movedFrom)
        : found;

    const heldFor = (region: ScreenshotRegion) =>
      movedFrom?.id === region.id
        ? heldRegions.current.get(region.id)
        : undefined;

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
      // What moves here wins over a copy that an earlier move left behind
      const held = heldFor(region);
      let existing: ContextStateRegion | undefined;
      if (held) {
        // The mark of a search region means nothing on a state's region
        const { frameUnknown: _, ...latest } =
          held.latest as ContextSearchRegion;
        existing = { ...held.region?.item, ...latest };
      } else {
        existing = state.regions?.find((r) => r.id === region.id);
      }
      const placed = held ? held.region?.item : existing;
      const unmoved = held?.region
        ? keepsPlace(
            held.region.item,
            areaOf(held.region.from.bounds),
            areaOf(region.bounds)
          )
        : !held && regionKeepsPlace(existing, region);
      return layOverExisting<ContextStateRegion>(
        existing && [existing],
        {
          ...converted,
          ...(placed && unmoved
            ? areaOf(placed.bounds ?? placed)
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
    const outside: string[] = [];

    // Handle SearchRegions - they belong to StateImages, not State.regions
    const updatedStateImages = state.stateImages.map((image: StateImage) => {
      // Find SearchRegions for this StateImage using saveToStateImageId
      const searchRegionsForImage = searchRegions.filter(
        (r: ScreenshotRegion) => r.saveToStateImageId === image.id
      );

      if (searchRegionsForImage.length === 0) return image;

      const converted = searchRegionsForImage.map((r: ScreenshotRegion) => {
        const held = heldFor(r);
        const existing = held
          ? asSearchRegion(held.latest)
          : findSearchRegion(image, r.id);
        const own =
          held?.search &&
          keepsPlace(
            held.search.item,
            areaOf(held.search.from.bounds),
            areaOf(r.bounds)
          )
            ? held.search
            : undefined;
        const unmoved = !!existing && !held && regionKeepsPlace(existing, r);
        // Screenshot pixels of an unknown display are never converted
        const ownUnknown = own?.item.frameUnknown;
        let area = areaOf(r.bounds);
        if (unmoved) area = areaOf(existing);
        else if (ownUnknown) area = areaOf(own.item);
        // Undefined: as the state's copy has it
        let mark: Pick<ContextSearchRegion, "frameUnknown"> | undefined;
        if (r.linkedStateObjectId) {
          mark = { frameUnknown: undefined };
        } else if (!unmoved) {
          const pixels = ownUnknown || (!own && !capturedOn);
          mark = {
            frameUnknown: pixels ? isFrameUnknownOn(image) : undefined,
          };
        }
        if (!unmoved && (own || (capturedOn && !r.linkedStateObjectId))) {
          // A search region is relative to its StateImage's monitor
          const toImage = (from: Area, monitors: number[] | undefined) =>
            convertFrame(from, monitors, image.monitors, knownMonitors);
          const ownPlace =
            own &&
            (ownUnknown ? area : toImage(areaOf(own.item), own.monitors));
          const place = ownPlace ?? (capturedOn && toImage(area, capturedOn));
          area = place ?? area;
          const label = `"${r.name}" on "${image.name}"`;
          // The place of a linked region comes from the other image
          if (!r.linkedStateObjectId) {
            if (!place) {
              unconverted.push(label);
            } else if (!isOnMonitors(area, image.monitors, knownMonitors)) {
              (ownUnknown ? outside : elsewhere).push(label);
            }
          }
          if (held && own) {
            const insteadAt = ownPlace ? undefined : area;
            heldRegions.current.set(r.id, {
              ...held,
              search: { ...own, insteadAt },
            });
          }
        }
        return layOverExisting<ContextSearchRegion>(existing && [existing], {
          id: r.id,
          name: r.name,
          ...area,
          referenceImageId: r.linkedStateObjectId, // Link to the StateImage that defines position
          ...mark,
        });
      });

      return writeSearchRegions(image, converted);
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
    if (outside.length > 0) {
      toast.warning(
        `Search region outside the display: ${outside.join(", ")}`,
        {
          id: "annotation-region-outside",
          description:
            "The display of its screenshot is not known, and its numbers are " +
            "not on a display of the StateImage, so nothing is found there. " +
            "Draw it on a screenshot captured from a known display.",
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
    locations: ScreenshotLocation[],
    movedFrom?: ScreenshotLocation
  ) => {
    const state = states.find((s) => s.id === stateId);
    if (!state) return;

    // Convert screenshot locations for this state
    const screenshotContextLocations = locations
      .filter((l: ScreenshotLocation) => l.stateId === stateId)
      .map((location) => {
        const converted = convertToContextLocation(location);
        const held =
          movedFrom?.id === location.id
            ? heldLocations.current.get(location.id)
            : undefined;
        const existing =
          held?.item ?? state.locations?.find((l) => l.id === location.id);
        const before =
          held?.from ??
          selectedScreenshot?.locations.find((l) => l.id === location.id);
        const unmoved = keepsPlace(
          existing,
          before && { x: before.x, y: before.y },
          { x: location.x, y: location.y }
        );
        return layOverExisting<ContextStateLocation>(
          existing && [existing],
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

  // Take the copy of an annotation out of the state that holds it
  const removeRegionFromState = async (region: ScreenshotRegion) => {
    const state = states.find((s) => s.id === regionHome(region).stateId);
    if (state) await updateState(withoutRegion(state, region));
  };

  const removeLocationFromState = async (location: ScreenshotLocation) => {
    const state = states.find((s) => s.id === location.stateId);
    if (state) await updateState(withoutLocation(state, location.id));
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
    const targetStateId = regionHome(region).stateId;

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
    const previous = selectedScreenshot.regions.find(
      (r) => r.id === updatedRegion.id
    );
    const movedFrom =
      previous && !hasSameHome(previous, updatedRegion) ? previous : undefined;
    if (movedFrom) holdRegion(movedFrom);
    const targetStateId = regionHome(updatedRegion).stateId;

    if (targetStateId) {
      await syncRegionsToState(
        targetStateId,
        updatedScreenshot.regions,
        movedFrom
      );
    }
    // A move within one state is already in the save above
    if (movedFrom && regionHome(movedFrom).stateId !== targetStateId) {
      await removeRegionFromState(movedFrom);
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

    heldRegions.current.delete(regionId);
    if (deletedRegion) await removeRegionFromState(deletedRegion);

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
    const previous = selectedScreenshot.locations.find(
      (l) => l.id === updatedLocation.id
    );
    const movedFrom =
      previous && previous.stateId !== updatedLocation.stateId
        ? previous
        : undefined;
    if (movedFrom) holdLocation(movedFrom);
    if (updatedLocation.stateId) {
      await syncLocationsToState(
        updatedLocation.stateId,
        updatedScreenshot.locations,
        movedFrom
      );
    }
    if (movedFrom) await removeLocationFromState(movedFrom);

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

    heldLocations.current.delete(locationId);
    if (deletedLocation) await removeLocationFromState(deletedLocation);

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

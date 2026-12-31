import { useState, useEffect, useMemo, useRef, useCallback } from "react";
import {
  Screenshot,
  SelectionMode,
  ScreenshotRegion,
  ScreenshotLocation,
} from "../../../types/Screenshot";
import { State } from "../../../contexts/automation-context/types";
import { useAutomation } from "../../../contexts/automation-context";
import { useScreenshotCapture } from "../../common/_hooks/useScreenshotCapture";
import { useOpenItem } from "@/hooks/automation/use-open-item";
import { useAnnotationOperations } from "./use-annotation-operations";
import { toast } from "sonner";

interface ImageSize {
  url: string;
  width: number;
  height: number;
}

const NONE: never[] = [];

/** The tab that is open, or the first when that one is gone. */
const existingTab = (tabs: { id: string }[], open: string | null) =>
  (tabs.find(({ id }) => id === open) ?? tabs[0])?.id ?? null;

const describeScreenshot = ({ name }: Screenshot) => `The screenshot "${name}"`;

export function useScreenshotAnnotationState(states: State[]) {
  const { screenshots: projectScreenshots, addScreenshot } = useAutomation();

  // Core annotation state
  const [sizes, setSizes] = useState<Record<string, ImageSize>>({});
  /** The project's screenshots, once their images are measured. */
  const screenshots = useMemo<Screenshot[]>(
    () =>
      projectScreenshots.flatMap((ps) => {
        const size = sizes[ps.id];
        return size
          ? {
              id: ps.id,
              name: ps.name,
              imageData: ps.url,
              width: size.width,
              height: size.height,
              uploadedAt: ps.uploadedAt,
              associatedStates: ps.associatedStates || [],
              regions: ps.regions || [],
              locations: (ps.locations || []) as ScreenshotLocation[],
            }
          : [];
      }),
    [projectScreenshots, sizes]
  );
  const [selectedScreenshot, setSelectedScreenshot, isOpen] = useOpenItem(
    screenshots,
    describeScreenshot
  );
  const [selectionMode, setSelectionMode] = useState<SelectionMode>("view");
  const [, setSelectedRegion] = useState<ScreenshotRegion | null>(null);
  const [, setSelectedLocation] = useState<ScreenshotLocation | null>(null);
  const [showRegionPanel, setShowRegionPanel] = useState(false);
  const [showLocationPanel, setShowLocationPanel] = useState(false);
  const openRegions = selectedScreenshot?.regions ?? NONE;
  const openLocations = selectedScreenshot?.locations ?? NONE;
  const [regionTab, setActiveRegionTab] = useState<string | null>(null);
  const [locationTab, setActiveLocationTab] = useState<string | null>(null);
  const activeRegionTab = existingTab(openRegions, regionTab);
  const activeLocationTab = existingTab(openLocations, locationTab);

  // File upload/project screenshot refs
  const fileInputRef = useRef<HTMLInputElement>(null);
  const screenshotSelectorTriggerRef = useRef<HTMLButtonElement>(null);

  // File upload handler: reads file as base64, validates, and adds to automation context
  const handleFileUpload = useCallback(
    async (file: File) => {
      if (!file.type.startsWith("image/")) {
        toast.error("Please upload an image file");
        return;
      }

      const reader = new FileReader();
      reader.onloadend = () => {
        const base64 = reader.result as string;
        const img = new window.Image();
        img.onload = () => {
          if (img.width < 10 || img.height < 10) {
            toast.error("Image too small", {
              description: `${file.name} is ${img.width}x${img.height}px. Images must be at least 10x10 pixels.`,
            });
            return;
          }

          const newScreenshot = {
            id: `screenshot-${Date.now()}`,
            name: file.name,
            url: base64,
            size: file.size,
            uploadedAt: new Date(),
          };

          addScreenshot(newScreenshot);
          toast.success("Screenshot uploaded successfully");
        };
        img.onerror = () => {
          toast.error("Failed to process image", {
            description: `${file.name} could not be loaded.`,
          });
        };
        img.src = base64;
      };
      reader.readAsDataURL(file);
    },
    [addScreenshot]
  );

  // Screenshot capture (uses the consolidated common hook)
  const capture = useScreenshotCapture({
    onUploadScreenshot: handleFileUpload,
  });

  const handleFileSelect = useCallback(
    async (e: React.ChangeEvent<HTMLInputElement>) => {
      const files = Array.from(e.target.files || []);
      if (files.length > 0 && files[0]) {
        handleFileUpload(files[0]);
      }
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    },
    [handleFileUpload]
  );

  const handleSelectProjectScreenshot = useCallback(
    (screenshotId: string) => {
      const screenshot = screenshots.find((s) => s.id === screenshotId);
      if (screenshot) {
        setSelectedScreenshot(screenshot);
      }
    },
    [screenshots, setSelectedScreenshot]
  );

  // Annotation CRUD operations
  const operations = useAnnotationOperations(
    states,
    {
      selectedScreenshot,
      activeRegionTab,
      activeLocationTab,
    },
    {
      setSelectedRegion,
      setSelectedLocation,
      setActiveRegionTab,
      setActiveLocationTab,
      setShowRegionPanel,
      setShowLocationPanel,
    }
  );

  // Measure the images that are new or changed
  useEffect(() => {
    for (const { id, url } of projectScreenshots) {
      if (sizes[id]?.url === url) continue;
      const img = new window.Image();
      const measured = () =>
        setSizes((before) => ({
          ...before,
          [id]: { url, width: img.width, height: img.height },
        }));
      img.onload = measured;
      img.onerror = measured;
      img.src = url;
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps -- each is measured once per list
  }, [projectScreenshots]);

  // Something is always selected. One that is gone is closed first, with a word.
  useEffect(() => {
    if (!isOpen && screenshots[0]) {
      setSelectedScreenshot(screenshots[0]);
    }
  }, [isOpen, screenshots, setSelectedScreenshot]);

  // Restore the panels when another screenshot is selected
  const selectedId = selectedScreenshot?.id;
  useEffect(() => {
    if (!selectedId) return;
    setShowRegionPanel(openRegions.length > 0);
    if (openRegions.length === 0)
      setShowLocationPanel(openLocations.length > 0);
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [selectedId]);

  return {
    // State
    screenshots,
    selectedScreenshot,
    setSelectedScreenshot,
    selectionMode,
    setSelectionMode,
    setSelectedRegion,
    setSelectedLocation,
    showRegionPanel,
    setShowRegionPanel,
    showLocationPanel,
    setShowLocationPanel,
    openRegions,
    openLocations,
    activeRegionTab,
    setActiveRegionTab,
    activeLocationTab,
    setActiveLocationTab,

    // Capture state (from common hook)
    isCapturing: capture.isCapturing,
    showMonitorMenu: capture.showMonitorMenu,
    runnerMonitors: capture.runnerMonitors,
    monitorMenuRef: capture.monitorMenuRef,

    // File/project screenshot refs and handlers
    fileInputRef,
    screenshotSelectorTriggerRef,
    handleFileSelect,
    handleSelectProjectScreenshot,

    // Capture handlers
    handleOpenMonitorMenu: capture.handleOpenMonitorMenu,
    handleCaptureFromScreen: capture.captureSingleMonitor,

    // Operations (CRUD handlers)
    ...operations,
  };
}

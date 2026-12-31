import { useState, useEffect } from "react";
import { Screenshot, ScreenshotLocation } from "../../../types/Screenshot";
import type { Screenshot as ProjectScreenshot } from "../../../contexts/automation-context/types";

export function useScreenshotSync(projectScreenshots: ProjectScreenshot[]) {
  const [screenshots, setScreenshots] = useState<Screenshot[]>([]);

  useEffect(() => {
    let replaced = false;
    const loadScreenshots = async () => {
      const convertedScreenshots: Screenshot[] = await Promise.all(
        projectScreenshots.map(
          (ps) =>
            new Promise<Screenshot>((resolve) => {
              const img = new window.Image();
              img.onload = () => {
                resolve({
                  id: ps.id,
                  name: ps.name,
                  imageData: ps.url,
                  width: img.width,
                  height: img.height,
                  uploadedAt: ps.uploadedAt,
                  associatedStates: [],
                  regions: [],
                  // The export reads where a location sits on its image here
                  locations: (ps.locations || []) as ScreenshotLocation[],
                });
              };
              img.onerror = () => {
                resolve({
                  id: ps.id,
                  name: ps.name,
                  imageData: ps.url,
                  width: 0,
                  height: 0,
                  uploadedAt: ps.uploadedAt,
                  associatedStates: [],
                  regions: [],
                  // The export reads where a location sits on its image here
                  locations: (ps.locations || []) as ScreenshotLocation[],
                });
              };
              img.src = ps.url;
            })
        )
      );
      // An older list can be measured last.
      if (!replaced) setScreenshots(convertedScreenshots);
    };

    loadScreenshots();
    return () => {
      replaced = true;
    };
  }, [projectScreenshots]);

  return screenshots;
}

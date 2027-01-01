/**
 * Screenshot Slice
 *
 * Manages screenshots.
 */

import type { StateCreator } from "zustand";
import type { AutomationStore, ScreenshotSlice } from "../types";
import { projectLogger } from "@/lib/project-logger";

export const createScreenshotSlice: StateCreator<
  AutomationStore,
  [["zustand/immer", never]],
  [],
  ScreenshotSlice
> = (set, get) => ({
  // Initial state
  screenshots: [],

  // Actions
  setScreenshots: (screenshots) => {
    projectLogger.debug("ScreenshotSlice", "setScreenshots", {
      count: screenshots.length,
    });
    set((state) => {
      state.screenshots = screenshots;
    });
  },

  addScreenshot: (screenshot) => {
    projectLogger.info("ScreenshotSlice", "addScreenshot", {
      id: screenshot.id,
      name: screenshot.name,
    });
    set((state) => {
      state.screenshots.push({
        ...screenshot,
        projectName: state.projectName,
      });
    });
    get().triggerSave();
  },

  updateScreenshot: (screenshot) => {
    projectLogger.debug("ScreenshotSlice", "updateScreenshot", {
      id: screenshot.id,
    });
    set((state) => {
      const index = state.screenshots.findIndex((s) => s.id === screenshot.id);
      if (index !== -1) {
        state.screenshots[index] = screenshot;
      }
    });
    get().triggerSave();
  },

  deleteScreenshot: (screenshotId) => {
    projectLogger.info("ScreenshotSlice", "deleteScreenshot", { screenshotId });
    set((state) => {
      const index = state.screenshots.findIndex((s) => s.id === screenshotId);
      if (index !== -1) {
        state.screenshots.splice(index, 1);
      }
    });
    get().triggerSave();
  },
});

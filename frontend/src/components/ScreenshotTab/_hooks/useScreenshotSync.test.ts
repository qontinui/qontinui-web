/**
 * The Python export of `/automation-builder/screenshots`: the screenshots it
 * gets carry the annotated locations, so a location at a corner of its image
 * is written at that corner.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { renderHook, waitFor } from "@testing-library/react";
import type {
  Screenshot as ProjectScreenshot,
  State,
} from "../../../contexts/automation-context/types";
import {
  exportStatesToQontinui,
  generatePythonStateCode,
} from "../../../lib/state-exporter";
import { useScreenshotSync } from "./useScreenshotSync";

const state: State = {
  id: "state-1",
  name: "State",
  description: "",
  stateImages: [],
  regions: [],
  // What an edit of the annotation leaves on the state: no position
  locations: [
    {
      id: "location-1",
      name: "Corner",
      x: 1,
      y: 2,
      fixed: false,
      anchor: false,
      referenceImageId: "image-1",
    },
  ],
  strings: [],
  position: { x: 0, y: 0 },
};

const projectScreenshots: ProjectScreenshot[] = [
  {
    id: "shot-1",
    name: "Shot",
    url: "blob:shot",
    size: 1,
    uploadedAt: new Date(0),
    locations: [
      {
        id: "location-1",
        screenshotId: "shot-1",
        stateId: "state-1",
        name: "Corner",
        x: 1,
        y: 2,
        referenceImageId: "image-1",
        percentW: 0,
        percentH: 1,
      },
    ],
  },
];

afterEach(() => vi.unstubAllGlobals());

describe("useScreenshotSync", () => {
  it.each(["onload", "onerror"] as const)(
    "carries the annotated locations to the export (image %s)",
    async (outcome) => {
      vi.stubGlobal(
        "Image",
        class {
          width = 10;
          height = 10;
          onload?: () => void;
          onerror?: () => void;
          set src(_url: string) {
            queueMicrotask(() => this[outcome]?.());
          }
        }
      );

      const { result } = renderHook(() =>
        useScreenshotSync(projectScreenshots)
      );
      await waitFor(() => expect(result.current).toHaveLength(1));

      const exported = exportStatesToQontinui([state], result.current);
      expect(generatePythonStateCode(exported.states[0]!)).toContain(
        "position=Position(percent_w=0, percent_h=1)"
      );
    }
  );
});

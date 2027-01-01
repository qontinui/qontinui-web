/**
 * A failed automatic save is visible: nobody clicked, so the status line is
 * the only place that can say the work is not saved.
 */
import { act, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const { saveAnnotations } = vi.hoisted(() => ({ saveAnnotations: vi.fn() }));
vi.mock("@/services/annotation-persistence", () => ({
  saveAnnotations,
  loadAnnotations: vi.fn(),
  generateScreenshotId: () => "s-1",
}));

import { TooltipProvider } from "@/components/ui/tooltip";
import { useExtractionAnnotationStore } from "@/stores/extraction-annotation-store";
import { CloudSaveStatus } from "./CloudSaveStatus";

const MESSAGE = "You need edit access to this project";

async function autoSave() {
  await act(async () => {
    useExtractionAnnotationStore.setState({ hasUnsavedChanges: true });
    useExtractionAnnotationStore.getState().triggerAutoSave();
    await vi.runAllTimersAsync();
  });
}

describe("CloudSaveStatus", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    useExtractionAnnotationStore.getState().reset();
    useExtractionAnnotationStore.setState({ extractionId: "e-1" });
    useExtractionAnnotationStore.getState().setAutoSaveEnabled(true);
  });
  afterEach(() => {
    useExtractionAnnotationStore.getState().reset();
    vi.useRealTimers();
  });

  it("says why an automatic save failed, until a save succeeds", async () => {
    render(<CloudSaveStatus />, { wrapper: TooltipProvider });
    saveAnnotations.mockResolvedValueOnce({ success: false, error: MESSAGE });
    await autoSave();
    expect(screen.getByRole("status")).toHaveTextContent(
      `Not saved: ${MESSAGE}`
    );

    saveAnnotations.mockResolvedValueOnce({ success: true });
    await autoSave();
    expect(saveAnnotations).toHaveBeenCalledTimes(2);
    expect(screen.queryByText(/Not saved/)).toBeNull();
  });
});

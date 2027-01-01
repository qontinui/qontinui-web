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
import {
  newLocalSessionId,
  useExtractionAnnotationStore,
} from "@/stores/extraction-annotation-store";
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
    saveAnnotations.mockReset();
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

  it("does not save, or complain, when results are only loaded", async () => {
    render(<CloudSaveStatus />, { wrapper: TooltipProvider });
    await act(async () => {
      useExtractionAnnotationStore.getState().setElements([]);
      await vi.runAllTimersAsync();
    });
    expect(saveAnnotations).not.toHaveBeenCalled();
    expect(useExtractionAnnotationStore.getState().hasUnsavedChanges).toBe(
      false
    );
  });

  it("drops the error when loaded results replace the unsaved edits", async () => {
    render(<CloudSaveStatus />, { wrapper: TooltipProvider });
    saveAnnotations.mockResolvedValue({ success: false, error: MESSAGE });
    await autoSave();
    expect(screen.getByText(/Not saved/)).toBeInTheDocument();
    act(() => {
      const store = useExtractionAnnotationStore.getState();
      store.setSession(store.extractionId!);
      store.setElements([]);
    });
    expect(screen.queryByText(/Not saved/)).toBeNull();
  });

  it("offers no cloud save for results that have no backend session", async () => {
    useExtractionAnnotationStore.setState({
      extractionId: newLocalSessionId(),
    });
    const { container } = render(<CloudSaveStatus />, {
      wrapper: TooltipProvider,
    });
    await autoSave();
    expect(saveAnnotations).not.toHaveBeenCalled();
    expect(container).toBeEmptyDOMElement();
  });

  it("keeps a late failure off the session opened since", async () => {
    render(<CloudSaveStatus />, { wrapper: TooltipProvider });
    saveAnnotations.mockImplementationOnce(async () => {
      useExtractionAnnotationStore.getState().setSession("e-2");
      return { success: false, error: MESSAGE };
    });
    await autoSave();
    expect(saveAnnotations).toHaveBeenCalledOnce();
    expect(screen.queryByText(/Not saved/)).toBeNull();
    expect(useExtractionAnnotationStore.getState().isSaving).toBe(false);
  });
});

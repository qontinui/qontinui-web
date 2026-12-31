/**
 * A screenshot captured on the annotation page remembers its monitor.
 */
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";

const addScreenshot = vi.hoisted(() => vi.fn());
const automation = vi.hoisted(() => ({ screenshots: [], triggerSave() {} }));
vi.mock("../../../contexts/automation-context", () => ({
  useAutomation: () => ({ ...automation, addScreenshot }),
}));
vi.mock("@/hooks/useRunnerMonitors", () => ({
  useRunnerMonitors: () => ({ monitors: [], isRunnerConnected: false }),
}));
vi.mock("@/lib/runner", async (original) => ({
  ...(await original<object>()),
  useRunnerTarget: () => null,
  runnerRequest: async () =>
    new Response(
      JSON.stringify({ screenshot_base64: btoa("x"), width: 40, height: 20 })
    ),
}));

import { useScreenshotAnnotationState } from "./use-screenshot-annotation-state";

afterEach(() => vi.unstubAllGlobals());

it("stores the monitor of a capture, and none for a file", async () => {
  vi.stubGlobal(
    "Image",
    class {
      width = 40;
      height = 20;
      onload?: () => void;
      set src(_: string) {
        this.onload?.();
      }
    }
  );
  const { result } = renderHook(() => useScreenshotAnnotationState([]));

  await act(() => result.current.handleCaptureFromScreen(1));
  await waitFor(() => expect(addScreenshot).toHaveBeenCalledTimes(1));
  expect(addScreenshot.mock.calls[0]![0].monitors).toEqual([1]);

  const file = new File(["x"], "a.png", { type: "image/png" });
  await act(() =>
    result.current.handleFileSelect({
      target: { files: [file] },
    } as unknown as React.ChangeEvent<HTMLInputElement>)
  );
  await waitFor(() => expect(addScreenshot).toHaveBeenCalledTimes(2));
  expect(addScreenshot.mock.calls[1]![0].monitors).toBeUndefined();
});

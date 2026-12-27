import { act, renderHook } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { useImageExtractionStoreV2 } from "@/stores/page-state/image-extraction-store-v2";
import { useImageExtraction } from "./use-image-extraction";

vi.mock("@/services/image-extraction", async (original) => {
  const actual = await original<typeof import("@/services/image-extraction")>();
  return {
    ...actual,
    createCompositeImage: async (
      input: Parameters<typeof actual.createCompositeImage>[0]
    ) => ({ dataUrl: "", bounds: actual.calculateCompositeBounds(input) }),
    extractFromScreenshot: async (_url: string, bounds: unknown) => ({
      croppedImage: "",
      bounds,
    }),
  };
});

it("places an extraction from the left part of a composite on the left monitor", async () => {
  const size = { width: 1920, height: 1080 };
  const primary = { index: 0, x: 0, y: 0, ...size, is_primary: true };
  const left = { index: 1, x: -1920, y: -200, ...size, is_primary: false };
  useImageExtractionStoreV2.setState({
    isCompositeMode: true,
    compositeScreenshots: [primary, left].map((monitor) => ({
      id: String(monitor.index),
      name: "",
      dataUrl: "",
      ...size,
      monitor,
    })) as never,
    selectedRegion: { x: 10, y: 20, width: 40, height: 20 },
  });
  const { result } = renderHook(() => useImageExtraction());

  await act(() => result.current.handleExtract());

  expect(result.current.extractedResult).toMatchObject({
    placement: { monitors: [{ index: 1 }] },
  });
});

/**
 * A refused read is shown: a refused status poll ends the run with the
 * backend's message, while a passing failure keeps polling; and a refused
 * history list is handed to the page as an error, not as an empty list.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock, historyError } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  historyError: { current: null as Error | null },
}));

vi.mock("@/services/service-factory", async () => {
  const { ExtractionService } = await vi.importActual<
    typeof import("@/services/extraction-service")
  >("@/services/extraction-service");
  return {
    authService: {},
    extractionService: new ExtractionService({ fetch: fetchMock } as never),
  };
});
vi.mock("@/hooks/use-extractions", () => ({
  useExtractions: () => ({
    data: undefined,
    isLoading: false,
    error: historyError.current,
    refetch: vi.fn(),
  }),
  useCreateExtraction: () => ({ mutateAsync: vi.fn() }),
}));
vi.mock("@/lib/runner-client", () => ({ useRunnerClient: () => ({}) }));
vi.mock("@/contexts/active-runner-context", () => ({
  useNewWorkRefusal: () => null,
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), info: vi.fn() },
}));

import { toast } from "sonner";
import type { ExtractionState } from "./useExtractionState";
import { useWebExtraction } from "./useWebExtraction";

const MESSAGE = "Extraction session e-1 not found";

const answer = (status: number) => () =>
  Promise.resolve(
    new Response(
      JSON.stringify({
        message: MESSAGE,
        refusal: {
          code: "not_found",
          discriminator: "extraction_session_not_accessible",
          next_action: { kind: "none", target: null },
          glossary_terms: [],
          detail: MESSAGE,
          observed_at: "2027-01-01T00:00:00+00:00",
          source: "web_backend",
        },
      }),
      { status }
    )
  );

function setup() {
  const state = {
    autoLoadedRef: { current: true },
    pollingRef: { current: setInterval(() => {}, 1_000_000) },
    webExtractionProgress: { status: "running", extractionId: "e-1" },
    selectedHistoryExtractionId: null,
    extractionDetail: null,
    annotations: [],
    setIsExtracting: vi.fn(),
    setWebExtractionProgress: vi.fn(),
  };
  const { result } = renderHook(() =>
    useWebExtraction({
      projectId: "p-1",
      state: state as unknown as ExtractionState,
      configMethod: "web",
      webConfig: {
        urls: [],
        captureHover: false,
        captureFocus: false,
        maxDepth: 1,
        maxPages: 1,
      },
      isLoaded: true,
    })
  );
  return { state, result };
}

describe("useWebExtraction when a read is refused", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
    historyError.current = null;
  });

  it.each([403, 404])("ends the run on a %i poll, once", async (status) => {
    fetchMock.mockImplementation(answer(status));
    const { state, result } = setup();
    await act(async () => {
      await Promise.all([
        result.current.pollWebExtractionStatus(),
        result.current.pollWebExtractionStatus(),
      ]);
    });

    const message = `Can no longer follow this extraction: ${MESSAGE}`;
    expect(state.pollingRef.current).toBeNull();
    expect(state.setIsExtracting).toHaveBeenCalledExactlyOnceWith(false);
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(message);
    const update = state.setWebExtractionProgress.mock.calls[0]![0];
    expect(update({ status: "running" })).toMatchObject({
      status: "failed",
      errorMessage: message,
    });
  });

  it.each([
    ["a server error", answer(503)],
    ["no connection", () => Promise.reject(new Error("offline"))],
  ])("keeps polling after %s", async (_name, reply) => {
    fetchMock.mockImplementation(reply);
    const { state, result } = setup();
    await act(() => result.current.pollWebExtractionStatus());

    expect(state.pollingRef.current).not.toBeNull();
    expect(state.setIsExtracting).not.toHaveBeenCalled();
    expect(toast.error).not.toHaveBeenCalled();
  });

  it("hands a refused history list to the page as an error", () => {
    historyError.current = new Error(MESSAGE);
    const { result } = setup();
    expect(result.current.historyError).toBe(historyError.current);
  });
});

/**
 * "Clean up" reports what happened to every stale session: an error carrying
 * the backend's message when any was refused, and a success only when all were
 * cleaned.
 */
import { act, renderHook } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const { fetchMock, history, refetch } = vi.hoisted(() => ({
  fetchMock: vi.fn(),
  history: { current: [] as unknown[] },
  refetch: vi.fn(),
}));

vi.mock("@/services/service-factory", async () => {
  const { ExtractionService } = await vi.importActual<
    typeof import("@/services/extraction-service")
  >("@/services/extraction-service");
  return {
    authService: {},
    extractionService: new ExtractionService({
      fetch: fetchMock,
    } as never),
  };
});
vi.mock("@/hooks/use-extractions", () => ({
  useExtractions: () => ({
    data: history.current,
    isLoading: false,
    refetch,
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

const MESSAGE = "You need edit access to this project";

const refused = () =>
  new Response(
    JSON.stringify({
      error: "FORBIDDEN",
      message: MESSAGE,
      refusal: {
        code: "permission_denied",
        discriminator: "project_level_too_low",
        next_action: { kind: "request_access", target: "a project admin" },
        glossary_terms: [],
        detail: MESSAGE,
        observed_at: "2027-01-01T00:00:00+00:00",
        source: "web_backend",
      },
    }),
    { status: 403 }
  );
const accepted = () => new Response(JSON.stringify({ id: "x" }));

function stale(count: number) {
  return Array.from({ length: count }, (_, i) => ({
    id: `e-${i}`,
    status: "running",
    created_at: "2020-01-01T00:00:00Z",
  }));
}

const setIsCleaningUp = vi.fn();

async function cleanUp(answers: (() => Response)[]) {
  history.current = stale(answers.length);
  answers.forEach((a) => fetchMock.mockImplementationOnce(async () => a()));
  const state = {
    autoLoadedRef: { current: true },
    webExtractionProgress: { status: "idle", extractionId: null },
    selectedHistoryExtractionId: null,
    extractionDetail: null,
    annotations: [],
    setIsCleaningUp,
  } as unknown as ExtractionState;
  const { result } = renderHook(() =>
    useWebExtraction({
      projectId: "p-1",
      state,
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
  await act(() => result.current.cleanupStaleExtractions());
}

describe("cleanupStaleExtractions", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    fetchMock.mockReset();
  });

  it("reports only an error when every session was refused", async () => {
    await cleanUp([refused, refused]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      `Could not clean up 2 of 2 stale extractions: ${MESSAGE}`
    );
    expect(setIsCleaningUp).toHaveBeenLastCalledWith(false);
  });

  it("reports an error when one of several was refused, and still tries the rest", async () => {
    await cleanUp([refused, accepted, accepted]);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      `Could not clean up 1 of 3 stale extractions: ${MESSAGE}`
    );
    expect(refetch).toHaveBeenCalled();
  });

  it("reports an error when a request never got an answer", async () => {
    await cleanUp([
      () => {
        throw new Error("No connection");
      },
    ]);
    expect(toast.success).not.toHaveBeenCalled();
    expect(toast.error).toHaveBeenCalledExactlyOnceWith(
      "Could not clean up 1 of 1 stale extraction: No connection"
    );
  });

  it("reports a success when every session was cleaned", async () => {
    await cleanUp([accepted, accepted]);
    expect(toast.error).not.toHaveBeenCalled();
    expect(toast.success).toHaveBeenCalledExactlyOnceWith(
      "Cleaned up 2 stale extractions"
    );
  });
});

/**
 * What a page of a run is told while the run is read: a failure stays until the
 * next read has ended, and no run stands under the address of another one.
 */

import {
  focusManager,
  onlineManager,
  QueryClient,
  QueryClientProvider,
} from "@tanstack/react-query";
import { act, renderHook, waitFor } from "@testing-library/react";
import type { ReactNode } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_CONNECTION_MESSAGE } from "@/services/http-client";

const service = vi.hoisted(() => ({
  getTestRunOverview: vi.fn(),
  getTestRunSteps: vi.fn(),
  getTestRunDeficiencies: vi.fn(),
  getRunWithSteps: vi.fn(),
  exportTestRun: vi.fn(),
  exportDeficiencies: vi.fn(),
}));
const toast = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("@/services/service-factory", () => ({ testingService: service }));
vi.mock("sonner", () => ({ toast }));

import {
  useExportDeficiencies,
  useExportTestRun,
  useTestRun,
  useTestRunComparison,
  useTestRunDeficiencies,
  useTestRunOverview,
  useTestRunSteps,
} from "./useTesting";

function wrapper(retry: number | false = false) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry }, mutations: { retry: false } },
  });
  return function Wrapper({ children }: { children: ReactNode }) {
    return (
      <QueryClientProvider client={client}>{children}</QueryClientProvider>
    );
  };
}

/** An answer that arrives when the test says so. */
function answerLater() {
  let arrive: (value: unknown) => void = () => {};
  let fail: (error: Error) => void = () => {};
  const promise = new Promise((resolve, reject) => {
    arrive = resolve;
    fail = reject;
  });
  return { promise, arrive, fail };
}

const down = new Error("GET /api/v1/execution/runs/a failed: 500 - {}");

beforeEach(() => {
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

describe.each([
  ["the run", useTestRunOverview, service.getTestRunOverview],
  ["its steps", useTestRunSteps, service.getTestRunSteps],
  ["its deficiencies", useTestRunDeficiencies, service.getTestRunDeficiencies],
])("reading %s", (_part, useRead, read) => {
  const readRun = (id = "a") =>
    renderHook((runId: string) => useRead(runId), {
      initialProps: id,
      wrapper: wrapper(),
    });

  it("is loading until the first answer", async () => {
    const answer = answerLater();
    read.mockReturnValue(answer.promise);
    const { result } = readRun();

    expect(result.current).toMatchObject({
      data: undefined,
      failure: null,
      isLoading: true,
      isRetrying: false,
    });

    await act(async () => answer.arrive("run a"));

    await waitFor(() => expect(result.current.data).toBe("run a"));
    expect(result.current).toMatchObject({ failure: null, isLoading: false });
  });

  it("keeps the failure while it is read again, until the run is there", async () => {
    const second = answerLater();
    read.mockRejectedValueOnce(down).mockReturnValueOnce(second.promise);
    const { result } = readRun();
    await waitFor(() => expect(result.current.failure).toBe(down));
    expect(result.current).toMatchObject({
      isLoading: false,
      isRetrying: false,
    });

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.isRetrying).toBe(true));
    expect(result.current).toMatchObject({ failure: down, isLoading: false });

    await act(async () => second.arrive("run a"));

    await waitFor(() => expect(result.current.data).toBe("run a"));
    expect(result.current).toMatchObject({ failure: null, isRetrying: false });
  });

  it("gives the reason of the newest failure", async () => {
    const newer = new Error(NO_CONNECTION_MESSAGE);
    read.mockRejectedValueOnce(down).mockRejectedValueOnce(newer);
    const { result } = readRun();
    await waitFor(() => expect(result.current.failure).toBe(down));

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.failure).toBe(newer));
    expect(result.current.isRetrying).toBe(false);
  });

  it("keeps what was read when a later read fails", async () => {
    read.mockResolvedValueOnce("run a").mockRejectedValueOnce(down);
    const { result } = readRun();
    await waitFor(() => expect(result.current.data).toBe("run a"));

    act(() => result.current.retry());

    await waitFor(() => expect(result.current.failure).toBe(down));
    expect(result.current).toMatchObject({ data: "run a", isLoading: false });
  });

  it("shows nothing of the run before under another address", async () => {
    read.mockResolvedValueOnce("run a").mockReturnValue(answerLater().promise);
    const { result, rerender } = readRun("a");
    await waitFor(() => expect(result.current.data).toBe("run a"));

    rerender("b");

    expect(read).toHaveBeenLastCalledWith("b");
    expect(result.current).toMatchObject({
      data: undefined,
      failure: null,
      isLoading: true,
    });
  });

  it("does not blame another run for the failure of the run before", async () => {
    read.mockRejectedValueOnce(down).mockReturnValue(answerLater().promise);
    const { result, rerender } = readRun("a");
    await waitFor(() => expect(result.current.failure).toBe(down));

    rerender("b");

    expect(result.current).toMatchObject({
      failure: null,
      isLoading: true,
      isRetrying: false,
    });
  });

  it("fails without a connection, and reads when it is back", async () => {
    read
      .mockRejectedValueOnce(new Error(NO_CONNECTION_MESSAGE))
      .mockResolvedValue("run a");
    onlineManager.setOnline(false);
    const { result } = readRun();

    await waitFor(() =>
      expect(result.current.failure?.message).toBe(NO_CONNECTION_MESSAGE)
    );

    act(() => onlineManager.setOnline(true));

    await waitFor(() => expect(result.current.data).toBe("run a"));
    expect(result.current.failure).toBeNull();
  });
});

describe("the parts of one run", () => {
  it("fail and are read again apart", async () => {
    service.getTestRunOverview.mockResolvedValue("run a");
    service.getTestRunSteps.mockRejectedValueOnce(down);
    service.getTestRunSteps.mockResolvedValue("steps");
    service.getTestRunDeficiencies.mockResolvedValue("deficiencies");
    const { result } = renderHook(
      () => ({
        run: useTestRunOverview("a"),
        steps: useTestRunSteps("a"),
        deficiencies: useTestRunDeficiencies("a"),
      }),
      { wrapper: wrapper() }
    );

    await waitFor(() => expect(result.current.steps.failure).toBe(down));
    await waitFor(() =>
      expect(result.current).toMatchObject({
        run: { data: "run a", failure: null },
        deficiencies: { data: "deficiencies", failure: null },
      })
    );

    act(() => result.current.steps.retry());

    await waitFor(() => expect(result.current.steps.data).toBe("steps"));
    expect(service.getTestRunOverview).toHaveBeenCalledTimes(1);
    expect(service.getTestRunDeficiencies).toHaveBeenCalledTimes(1);
  });

  it("are asked for once, however many parts of a page read them", async () => {
    service.getTestRunOverview.mockResolvedValue("run a");
    const { result } = renderHook(
      () => [useTestRunOverview("a"), useTestRunOverview("a")],
      { wrapper: wrapper() }
    );

    await waitFor(() =>
      expect(result.current.map(({ data }) => data)).toEqual(["run a", "run a"])
    );
    expect(service.getTestRunOverview).toHaveBeenCalledTimes(1);
  });
});

describe("following a run", () => {
  const run = (status: string, steps = 1, deficiencies = 0) => ({
    status,
    total_transitions: steps,
    successful_transitions: steps,
    deficiencies_found: deficiencies,
  });
  const wait = (seconds: number) =>
    act(() => vi.advanceTimersByTimeAsync(seconds * 1000));
  const later = (milliseconds: number) =>
    new Promise((resolve) => setTimeout(resolve, milliseconds));
  const follow = async (id = "a", retry?: number) => {
    const hook = renderHook((runId: string) => useTestRun(runId), {
      initialProps: id,
      wrapper: wrapper(retry),
    });
    await wait(1);
    return hook;
  };
  const times = () => [
    service.getTestRunOverview.mock.calls.length,
    service.getTestRunSteps.mock.calls.length,
    service.getTestRunDeficiencies.mock.calls.length,
  ];

  beforeEach(() => {
    vi.useFakeTimers();
    service.getTestRunSteps.mockResolvedValue("steps");
    service.getTestRunDeficiencies.mockResolvedValue("deficiencies");
  });
  afterEach(() => {
    focusManager.setFocused(undefined);
    vi.useRealTimers();
  });

  it.each(["running", "paused", "pending"])(
    "reads one that is %s every ten seconds, and its lists once",
    async (status) => {
      service.getTestRunOverview.mockResolvedValue(run(status));
      await follow();
      expect(times()).toEqual([1, 1, 1]);

      await wait(30);

      expect(times()).toEqual([4, 1, 1]);
    }
  );

  it.each(["completed", "failed", "timeout", "cancelled"])(
    "reads one that is %s once",
    async (status) => {
      service.getTestRunOverview.mockResolvedValue(run(status));
      await follow();
      await wait(60);

      expect(times()).toEqual([1, 1, 1]);
    }
  );

  it.each([
    ["a step more", run("running", 2)],
    ["a deficiency more", run("running", 1, 1)],
    ["another status", run("paused")],
  ])("reads its lists again once for %s", async (_what, next) => {
    service.getTestRunOverview
      .mockResolvedValueOnce(run("running"))
      .mockResolvedValue(next);
    await follow();

    await wait(30);

    expect(times()).toEqual([4, 2, 2]);
  });

  it("reads its lists once more after its end, and then nothing", async () => {
    service.getTestRunOverview
      .mockResolvedValueOnce(run("running"))
      .mockResolvedValue(run("completed", 2));
    await follow();

    await wait(60);

    expect(times()).toEqual([2, 2, 2]);
  });

  it("waits for a slow list, and then reads what came meanwhile", async () => {
    const slow = answerLater();
    service.getTestRunSteps.mockReturnValueOnce(slow.promise);
    service.getTestRunOverview
      .mockResolvedValueOnce(run("running"))
      .mockResolvedValue(run("completed", 2));
    await follow();
    await wait(15);
    expect(times()).toEqual([2, 1, 2]);

    await act(async () => slow.arrive("first steps"));
    await wait(1);

    expect(times()).toEqual([2, 2, 2]);
  });

  it("does not read the lists of another run twice", async () => {
    service.getTestRunOverview.mockImplementation(async (id: string) =>
      run("completed", id === "a" ? 1 : 5)
    );
    const { rerender } = await follow("a");

    rerender("b");
    await wait(5);

    expect(service.getTestRunSteps.mock.calls).toEqual([["a"], ["b"]]);
  });

  it("reads the lists of an ended run once that answers after them", async () => {
    service.getTestRunOverview.mockImplementation(() =>
      later(300).then(() => run("completed", 40))
    );
    await follow();

    await wait(60);

    expect(times()).toEqual([1, 1, 1]);
  });

  it("asks again for every part that failed, and for no other", async () => {
    service.getTestRunOverview.mockRejectedValueOnce(down);
    service.getTestRunOverview.mockResolvedValue(run("running"));
    service.getTestRunSteps.mockRejectedValueOnce(down);
    const { result } = await follow();

    act(() => result.current.run.retry());
    await wait(1);

    expect(times()).toEqual([2, 2, 1]);
  });

  it("reads lists again that are older than the first answer after its end", async () => {
    // The steps were read while it was going, and it could not be read itself.
    service.getTestRunOverview.mockRejectedValueOnce(down);
    service.getTestRunOverview.mockResolvedValue(run("completed", 40));
    service.getTestRunSteps
      .mockResolvedValueOnce("10 steps")
      .mockResolvedValue("40 steps");
    const { result } = await follow();
    expect(result.current.steps.data).toBe("10 steps");

    act(() => result.current.run.retry());
    await wait(60);

    expect(result.current.steps.data).toBe("40 steps");
    expect(times()).toEqual([2, 2, 2]);
  });

  it("does so as well when it is tried again without a press", async () => {
    service.getTestRunOverview.mockRejectedValueOnce(down);
    service.getTestRunOverview.mockRejectedValueOnce(down);
    service.getTestRunOverview.mockResolvedValue(run("completed", 40));
    service.getTestRunSteps
      .mockResolvedValueOnce("10 steps")
      .mockResolvedValue("40 steps");
    const { result } = await follow("a", 3);

    await wait(60);

    expect(result.current.steps.data).toBe("40 steps");
    expect(times()).toEqual([3, 2, 2]);
  });

  it("reads a list again that was asked for before the end and came after it", async () => {
    // It ends while its first read, which failed, waits for the next try.
    service.getTestRunOverview.mockRejectedValueOnce(down);
    service.getTestRunOverview.mockResolvedValue(run("completed", 40));
    service.getTestRunSteps
      .mockImplementationOnce(() => later(1600).then(() => "10 steps"))
      .mockImplementation(() => later(200).then(() => "40 steps"));
    const { result } = await follow("a", 3);

    await wait(120);

    expect(result.current.steps.data).toBe("40 steps");
    expect(times()).toEqual([2, 2, 2]);
  });

  it("asks once for a list that cannot be read after the end", async () => {
    service.getTestRunOverview.mockRejectedValueOnce(down);
    service.getTestRunOverview.mockResolvedValue(run("completed", 40));
    service.getTestRunSteps
      .mockResolvedValueOnce("10 steps")
      .mockImplementation(() =>
        later(200).then(() => {
          throw down;
        })
      );
    const { result } = await follow();

    act(() => result.current.run.retry());
    await wait(60);

    expect(result.current.steps.failure).toBe(down);
    expect(times()).toEqual([2, 2, 2]);
  });
});

describe("comparing two runs", () => {
  const run = (id: string) => ({
    id,
    workflow_id: "flow-1",
    start_time: `2026-12-2${id === "a" ? 7 : 8}T08:00:00Z`,
    transitions: [],
  });
  const compare = () =>
    renderHook(
      ({ run1, run2 }: { run1: string; run2: string }) =>
        useTestRunComparison(run1, run2),
      { initialProps: { run1: "a", run2: "b" }, wrapper: wrapper() }
    );

  it("is loading, without the pair before, when another pair is chosen", async () => {
    service.getRunWithSteps.mockImplementation(async (id: string) => run(id));
    const { result, rerender } = compare();
    await waitFor(() =>
      expect(result.current.data).toMatchObject({
        earlier: { id: "a" },
        later: { id: "b" },
      })
    );

    service.getRunWithSteps.mockReturnValue(answerLater().promise);
    rerender({ run1: "a", run2: "c" });

    expect(service.getRunWithSteps).toHaveBeenLastCalledWith("c");
    expect(result.current).toMatchObject({ data: undefined, isLoading: true });
  });

  it("keeps the failure while the pair is read again", async () => {
    service.getRunWithSteps.mockRejectedValue(down);
    const { result } = compare();
    await waitFor(() => expect(result.current.failure).toBe(down));

    service.getRunWithSteps.mockReturnValue(answerLater().promise);
    act(() => result.current.retry());

    await waitFor(() => expect(result.current.isRetrying).toBe(true));
    expect(result.current.failure).toBe(down);
  });

  it("asks for nothing until both runs are chosen", () => {
    const { result } = renderHook(() => useTestRunComparison("a", ""), {
      wrapper: wrapper(),
    });

    expect(service.getRunWithSteps).not.toHaveBeenCalled();
    expect(result.current.isLoading).toBe(false);
  });
});

describe("an export that fails", () => {
  const CAUSE = {
    description:
      "The service that holds this information isn't responding right now. Try again in a few minutes.",
  };

  it("says so for a run", async () => {
    service.exportTestRun.mockRejectedValue(down);
    const { result } = renderHook(() => useExportTestRun(), {
      wrapper: wrapper(),
    });

    act(() => result.current.mutate({ id: "a", format: "json" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith("Couldn't export the run.", CAUSE);
  });

  it("says so for the deficiencies", async () => {
    service.exportDeficiencies.mockRejectedValue(down);
    const { result } = renderHook(() => useExportDeficiencies(), {
      wrapper: wrapper(),
    });

    act(() => result.current.mutate({ filters: {}, format: "csv" }));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
    expect(toast.error).toHaveBeenCalledWith(
      "Couldn't export the deficiencies.",
      CAUSE
    );
  });

  it("does not wait for a connection that is not there", async () => {
    service.exportTestRun.mockRejectedValue(new Error(NO_CONNECTION_MESSAGE));
    onlineManager.setOnline(false);
    const { result } = renderHook(() => useExportTestRun(), {
      wrapper: wrapper(),
    });

    act(() => result.current.mutate({ id: "a", format: "json" }));

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't export the run.", {
        description:
          "This device has no internet connection. Check the connection, then try again.",
      })
    );
    expect(result.current.isPending).toBe(false);
  });

  it("says so when the page it was started on is gone", async () => {
    const file = answerLater();
    service.exportTestRun.mockReturnValue(file.promise);
    const { result, unmount } = renderHook(() => useExportTestRun(), {
      wrapper: wrapper(),
    });
    act(() => result.current.mutate({ id: "a", format: "json" }));
    await waitFor(() => expect(service.exportTestRun).toHaveBeenCalled());

    unmount();
    await act(async () => file.fail(down));

    await waitFor(() => expect(toast.error).toHaveBeenCalledTimes(1));
  });
});

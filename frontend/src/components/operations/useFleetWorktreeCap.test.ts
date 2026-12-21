/**
 * useFleetWorktreeCap — the poll's 404 backoff (finding c044ae04: every 30 s
 * tick was a guaranteed 404 that cost the proxy ~535 ms).
 *
 * Pinned: a 404 skips interval ticks until the re-probe interval passes and
 * keeps UNKNOWN on screen; a non-404 failure keeps the normal cadence; an
 * explicit refresh always asks.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";

const fetchMock = vi.fn();
vi.mock("@/lib/api/operations/coordFleet", () => ({
  fetchFleetWorktreeCap: (...args: unknown[]) => fetchMock(...args),
  postFleetWorktreeCap: vi.fn(),
  postFleetWorktreeCapClear: vi.fn(),
}));

import {
  FLEET_WORKTREE_CAP_POLL_MS,
  FLEET_WORKTREE_CAP_ROUTE_ABSENT_REPROBE_MS,
  useFleetWorktreeCap,
} from "./useFleetWorktreeCap";

const URL = "/api/v1/operations/fleet/worktree-cap";
const notFound = () =>
  Promise.reject(new Error(`GET ${URL} failed: 404 - not found`));
const badGateway = () =>
  Promise.reject(new Error(`GET ${URL} failed: 502 - bad gateway`));

async function advance(ms: number) {
  await act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
}

beforeEach(() => {
  vi.useFakeTimers();
  fetchMock.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("useFleetWorktreeCap", () => {
  it("after a 404, skips ticks until the re-probe interval, keeping UNKNOWN", async () => {
    fetchMock.mockImplementation(notFound);
    const { result } = renderHook(() => useFleetWorktreeCap());
    await advance(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.read.state).toBe("unknown");

    // Every 30 s tick inside the re-probe window sends nothing.
    await advance(FLEET_WORKTREE_CAP_ROUTE_ABSENT_REPROBE_MS - 1_000);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    expect(result.current.read.state).toBe("unknown");

    // The first tick past it asks again.
    await advance(FLEET_WORKTREE_CAP_POLL_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("keeps the normal cadence on a non-404 failure", async () => {
    fetchMock.mockImplementation(badGateway);
    renderHook(() => useFleetWorktreeCap());
    await advance(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await advance(FLEET_WORKTREE_CAP_POLL_MS * 3);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("an explicit refresh asks at once even inside the 404 backoff", async () => {
    fetchMock.mockImplementation(notFound);
    const { result } = renderHook(() => useFleetWorktreeCap());
    await advance(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.refresh();
    });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it("a refresh during an in-flight 404 still asks once that flight settles", async () => {
    fetchMock.mockImplementation(notFound);
    const { result } = renderHook(() => useFleetWorktreeCap());
    await advance(0);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // The re-probe tick's 404 is held open; a refresh lands during it.
    let rejectFlight!: (err: Error) => void;
    fetchMock.mockImplementationOnce(
      () =>
        new Promise((_resolve, reject) => {
          rejectFlight = reject;
        })
    );
    await advance(FLEET_WORKTREE_CAP_ROUTE_ABSENT_REPROBE_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    let refreshed!: Promise<void>;
    act(() => {
      refreshed = result.current.refresh();
    });
    await act(async () => {
      rejectFlight(new Error(`GET ${URL} failed: 404 - not found`));
      await refreshed;
    });
    // The in-flight 404 re-armed the backoff; the refresh asked anyway.
    expect(fetchMock).toHaveBeenCalledTimes(3);
  });

  it("resumes the normal cadence once the route answers", async () => {
    fetchMock.mockImplementationOnce(notFound);
    fetchMock.mockImplementation(() =>
      Promise.resolve({ state: "known", count: 0, overrides: [], detail: null })
    );
    const { result } = renderHook(() => useFleetWorktreeCap());
    await advance(0);
    // The re-probe interval is a whole number of ticks, so the tick landing
    // on its boundary is the one that asks again.
    await advance(FLEET_WORKTREE_CAP_ROUTE_ABSENT_REPROBE_MS);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(result.current.read.state).toBe("known");
    await advance(FLEET_WORKTREE_CAP_POLL_MS * 2);
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });
});

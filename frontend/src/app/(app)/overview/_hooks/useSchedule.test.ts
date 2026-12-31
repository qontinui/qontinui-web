/**
 * `useSchedule` — a failed refresh keeps the last schedule (a failed read is
 * evidence about the network, not the schedule), a malformed body is a failed
 * read rather than an empty schedule, and a project change drops the previous
 * project's schedule before the next one lands (plan
 * `2026-11-25-overview-timeline-and-milestones-derive-from-coord`, Phase 3).
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { createElement } from "react";
import {
  act,
  renderHook,
  waitFor,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { envelope } from "../_lib/schedule-fixtures";

const fetchSchedule = vi.fn();
vi.mock("../_lib/schedule-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchSchedule: () => fetchSchedule(),
}));

import { SharedReadsBoundary } from "@/components/overview/editing/sharedReads";
import { useSchedule } from "./useSchedule";

describe("useSchedule", () => {
  beforeEach(() => fetchSchedule.mockReset());

  it("holds: reads nothing while the project list has not resolved", () => {
    const { result } = renderHook(() => useSchedule("t-1", true));
    expect(result.current.loading).toBe(true);
    expect(fetchSchedule).not.toHaveBeenCalled();
  });

  it("returns the envelope, with its reasons intact", async () => {
    fetchSchedule.mockResolvedValue(envelope());
    const { result } = renderHook(() => useSchedule("t-1", false));
    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(result.current.error).toBeNull();
    expect(result.current.data?.forecast.unknown_reason).toBe(
      "phase_dates_missing"
    );
  });

  it("a failed refresh keeps the previous envelope and reports the failure", async () => {
    fetchSchedule.mockResolvedValueOnce(envelope());
    const { result } = renderHook(() => useSchedule("t-1", false));
    await waitFor(() => expect(result.current.data).not.toBeNull());
    fetchSchedule.mockRejectedValueOnce(new Error("GET failed: 502"));
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current.error).toBe("GET failed: 502");
    expect(result.current.data).not.toBeNull();
  });

  it("a malformed body is an error, never a schedule", async () => {
    fetchSchedule.mockResolvedValue({ phases: [] });
    const { result } = renderHook(() => useSchedule("t-1", false));
    await waitFor(() =>
      expect(result.current.error).toBe(
        "the service answered without a schedule"
      )
    );
    expect(result.current.data).toBeNull();
  });

  it("a project change drops the previous project's schedule at once", async () => {
    fetchSchedule.mockResolvedValue(envelope());
    const { result, rerender } = renderHook(
      ({ tenant }) => useSchedule(tenant, false),
      { initialProps: { tenant: "t-1" } }
    );
    await waitFor(() => expect(result.current.data).not.toBeNull());
    // The next project's read is still out: the old data must not linger.
    let release: (v: unknown) => void = () => {};
    fetchSchedule.mockReturnValue(
      new Promise((resolve) => {
        release = resolve;
      })
    );
    rerender({ tenant: "t-2" });
    expect(result.current.data).toBeNull();
    expect(result.current.loading).toBe(true);
    await act(async () => {
      release(envelope());
    });
    await waitFor(() => expect(result.current.data).not.toBeNull());
  });

  it("inside a document's boundary, two blocks make one read between them", async () => {
    fetchSchedule.mockResolvedValue(envelope());
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      createElement(SharedReadsBoundary, null, children);
    const { result } = renderHook(
      () => ({ a: useSchedule("t-1", false), b: useSchedule("t-1", false) }),
      { wrapper }
    );
    await waitFor(() => expect(result.current.b.data).not.toBeNull());
    expect(result.current.a.data).toBe(result.current.b.data);
    expect(fetchSchedule).toHaveBeenCalledTimes(1);
  });

  it("an explicit refresh inside a boundary reads again rather than joining the window's read", async () => {
    fetchSchedule.mockResolvedValue(envelope());
    const wrapper = ({ children }: { children: React.ReactNode }) =>
      createElement(SharedReadsBoundary, null, children);
    const { result } = renderHook(() => useSchedule("t-1", false), {
      wrapper,
    });
    await waitFor(() => expect(result.current.data).not.toBeNull());
    expect(fetchSchedule).toHaveBeenCalledTimes(1);
    await act(async () => {
      await result.current.refresh();
    });
    expect(fetchSchedule).toHaveBeenCalledTimes(2);
  });
});

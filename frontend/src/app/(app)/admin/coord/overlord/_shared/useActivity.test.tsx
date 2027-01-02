import type { ReactNode } from "react";
import { act, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  fetchOverlordActivity,
  type ActivityHours,
  type OverlordActivity,
} from "@/lib/api/operations/overlordActivity";
import {
  PINNED_PAGE,
  testPageGuard,
} from "../../prompt-documents/__fixtures__/pageWriteGuard";
import { PageWriteGuardContext } from "../../prompt-documents/_hooks/usePageWriteGuardContext";
import { activityLine, activityOf } from "../__fixtures__/activity";
import { useActivity, useThirtyDays } from "./useActivity";

vi.mock("@/lib/api/operations/overlordActivity", async (original) => ({
  ...(await original<object>()),
  fetchOverlordActivity: vi.fn(),
}));
const fetched = vi.mocked(fetchOverlordActivity);

const FIRST = activityOf([activityLine(1)]);
const SECOND = activityOf([activityLine(2)]);
const ASKED = { hours: 24 as ActivityHours, followUps: false };

let guard = PINNED_PAGE;
const wrapper = ({ children }: { children: ReactNode }) => (
  <PageWriteGuardContext.Provider value={guard}>
    {children}
  </PageWriteGuardContext.Provider>
);
const paused = { current: false };
const mount = () =>
  renderHook((asked) => useActivity(asked, { paused }), {
    wrapper,
    initialProps: ASKED,
  });

/** An answer that comes when the test says so. */
function later() {
  let give = (_activity: OverlordActivity) => {};
  let fail = (_error: Error) => {};
  fetched.mockImplementationOnce(
    () =>
      new Promise((resolve, reject) => {
        give = resolve;
        fail = reject;
      })
  );
  return {
    give: (activity: OverlordActivity) => act(async () => give(activity)),
    fail: (error: Error) => act(async () => fail(error)),
  };
}

beforeEach(() => {
  guard = PINNED_PAGE;
  paused.current = false;
  fetched.mockReset().mockResolvedValue(FIRST);
});
afterEach(() => vi.useRealTimers());

describe("useActivity", () => {
  it("reads the window in the page's project, and again when it or the follow-ups change", async () => {
    const { result, rerender } = mount();
    expect(result.current).toMatchObject({ activity: null, failed: false });
    await waitFor(() => expect(result.current.activity).toBe(FIRST));
    expect(fetched).toHaveBeenLastCalledWith(
      { hours: 24, lines: true, follow_ups: false, fresh: false },
      PINNED_PAGE.pin
    );

    fetched.mockResolvedValue(SECOND);
    rerender({ hours: 168, followUps: true });
    expect(result.current).toMatchObject({ activity: FIRST, followUps: false });
    await waitFor(() => expect(result.current.activity).toBe(SECOND));
    expect(result.current.followUps).toBe(true);
    expect(fetched).toHaveBeenLastCalledWith(
      { hours: 168, lines: true, follow_ups: true, fresh: false },
      PINNED_PAGE.pin
    );
  });

  it("says why the first read failed, and keeps the last answer when a later one fails", async () => {
    fetched.mockRejectedValueOnce(new Error("coord is busy"));
    const { result } = mount();
    await waitFor(() => expect(result.current.failed).toBe(true));
    expect(result.current).toMatchObject({
      activity: null,
      error: "coord is busy",
    });

    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({ activity: FIRST, error: null });

    fetched.mockRejectedValueOnce(new Error("coord is busy again"));
    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({
      activity: FIRST,
      failed: true,
      error: "coord is busy again",
    });
  });

  it("says what it means that no answer came, and keeps the browser's words apart", async () => {
    fetched.mockRejectedValueOnce(new TypeError("Failed to fetch"));
    const { result } = mount();
    await waitFor(() =>
      expect(result.current).toMatchObject({
        failed: true,
        error: "No connection to the server.",
        technical: "Failed to fetch",
      })
    );

    fetched.mockRejectedValueOnce(new Error("coord is busy"));
    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({
      error: "coord is busy",
      technical: null,
    });

    await act(() => result.current.refresh());
    expect(result.current).toMatchObject({ error: null, technical: null });
  });

  it("does not say that a read failed which has only begun", async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(result.current.activity).toBe(FIRST));
    fetched.mockRejectedValueOnce(new Error("coord is busy"));
    await act(() => result.current.refresh());
    expect(result.current.failed).toBe(true);

    const week = later();
    rerender({ hours: 168, followUps: false });
    expect(result.current).toMatchObject({ failed: false, error: null });
    await week.fail(new Error("coord is still busy"));
    expect(result.current.error).toBe("coord is still busy");

    later();
    rerender({ hours: 168, followUps: true });
    expect(result.current).toMatchObject({ failed: false, error: null });
  });

  it("does not let an older read undo what a newer one brought", async () => {
    const slow = later();
    const { result } = mount();
    fetched.mockResolvedValueOnce(SECOND);
    await act(() => result.current.refresh());
    await slow.give(FIRST);
    expect(result.current.activity).toBe(SECOND);

    const broken = later();
    void result.current.refresh();
    await act(() => result.current.refresh());
    await broken.fail(new Error("too late"));
    expect(result.current).toMatchObject({ activity: FIRST, failed: false });
  });

  it("still says that the newest read failed when an older one brings an answer", async () => {
    const slow = later();
    const { result } = mount();
    fetched.mockRejectedValueOnce(new Error("coord is busy"));
    await act(() => result.current.refresh());
    await slow.give(FIRST);
    expect(result.current).toMatchObject({ activity: FIRST, failed: true });
  });

  it("reads every minute, but not while you write, and past the kept answer when asked", async () => {
    vi.useFakeTimers();
    const { result } = mount();
    await act(() => vi.advanceTimersByTimeAsync(0));
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetched).toHaveBeenCalledTimes(2);

    paused.current = true;
    await act(() => vi.advanceTimersByTimeAsync(180_000));
    expect(fetched).toHaveBeenCalledTimes(2);

    await act(() => result.current.refresh());
    expect(fetched).toHaveBeenLastCalledWith(
      expect.objectContaining({ fresh: true }),
      PINNED_PAGE.pin
    );
  });

  it("waits for the project, and says so when there is none", () => {
    guard = testPageGuard();
    const { result, rerender } = mount();
    expect(result.current).toMatchObject({ failed: false, error: null });

    guard = testPageGuard({ tenantContext: PINNED_PAGE.tenantContext });
    rerender(ASKED);
    expect(result.current).toMatchObject({
      failed: true,
      error:
        "This page does not know which project to read. Select a project, or reload the page.",
    });
    expect(fetched).not.toHaveBeenCalled();
  });

  it("shows nothing before it is known whether you may change something", async () => {
    const reading = { ...PINNED_PAGE.tenantContext!, loading: true };
    guard = { ...PINNED_PAGE, tenantContext: { ...reading, tenants: [] } };
    const { result, rerender } = mount();
    await act(() => result.current.refresh());
    expect(fetched).toHaveBeenCalled();
    expect(result.current).toMatchObject({ activity: null, failed: false });

    guard = PINNED_PAGE;
    rerender(ASKED);
    expect(result.current.activity).toBe(FIRST);

    // It stays while the same list is read once more.
    guard = { ...PINNED_PAGE, tenantContext: reading };
    rerender(ASKED);
    expect(result.current.activity).toBe(FIRST);
  });

  it("drops the answer of one project when the page turns to another", async () => {
    const { result, rerender } = mount();
    await waitFor(() => expect(result.current.activity).toBe(FIRST));

    const other = later();
    guard = { ...PINNED_PAGE, pageTenant: "t-two", pin: { tenant: "t-two" } };
    rerender(ASKED);
    expect(result.current.activity).toBeNull();
    await other.give(SECOND);
    expect(result.current.activity).toBe(SECOND);
  });
});

describe("useThirtyDays", () => {
  it("asks for 30 days without their lines, and again every five minutes", async () => {
    vi.useFakeTimers();
    renderHook(useThirtyDays, { wrapper });
    await act(() => vi.advanceTimersByTimeAsync(0));
    expect(fetched.mock.calls).toEqual([
      [
        { hours: 720, lines: false, follow_ups: false, fresh: false },
        PINNED_PAGE.pin,
      ],
    ]);
    await act(() => vi.advanceTimersByTimeAsync(4 * 60_000));
    expect(fetched).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(60_000));
    expect(fetched).toHaveBeenCalledTimes(2);
  });
});

import { afterEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import { useGuardedPoll, type ReadGuard } from "./useGuardedPoll";

afterEach(() => vi.useRealTimers());

/** A read of many pages, each answered by hand; it stops like the callers do. */
function pagedRead() {
  const answers: (() => void)[] = [];
  const read = async (guard: ReadGuard) => {
    for (let page = 0; page < 5; page++) {
      await new Promise<void>((done) => answers.push(done));
      if (!guard.isCurrentQuestion()) return;
    }
  };
  const answer = () => act(async () => answers.at(-1)?.());
  return { read, answers, answer };
}

describe("useGuardedPoll", () => {
  it("stops a read of many pages once the page is left", async () => {
    const { read, answers, answer } = pagedRead();
    const { unmount } = renderHook(() =>
      useGuardedPoll({ read, intervalMs: 60_000 })
    );
    await answer();
    expect(answers).toHaveLength(2);
    unmount();
    await answer();
    expect(answers).toHaveLength(2);
  });

  it("asks nothing when a save is answered after the page was left", async () => {
    const read = vi.fn(async () => {});
    const also = vi.fn(async () => {});
    const { result, unmount } = renderHook(() =>
      useGuardedPoll({ read, intervalMs: 60_000 })
    );
    await act(() => result.current.refresh(also));
    expect(read).toHaveBeenCalledTimes(2);
    unmount();
    await result.current.refresh(also);
    expect(read).toHaveBeenCalledTimes(2);
    expect(also).toHaveBeenCalledTimes(1);
  });

  it("stops the read of the question before, and goes on with the new one", async () => {
    const old = pagedRead();
    const next = pagedRead();
    const { rerender } = renderHook(
      ({ read }) => useGuardedPoll({ read, intervalMs: 60_000 }),
      { initialProps: { read: old.read } }
    );
    rerender({ read: next.read });
    await old.answer();
    expect(old.answers).toHaveLength(1);
    await next.answer();
    expect(next.answers).toHaveLength(2);
  });

  it("polls again after a read ended, and never beside one that is out", async () => {
    vi.useFakeTimers();
    let end: () => void = () => {};
    const read = vi.fn(() => new Promise<void>((done) => (end = done)));
    renderHook(() => useGuardedPoll({ read, intervalMs: 1000 }));
    await act(() => vi.advanceTimersByTimeAsync(3000));
    expect(read).toHaveBeenCalledTimes(1);
    await act(async () => end());
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(read).toHaveBeenCalledTimes(2);
  });
});

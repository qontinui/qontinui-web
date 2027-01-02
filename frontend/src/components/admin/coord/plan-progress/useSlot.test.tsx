import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { SLOT_TICK_MS, useSlot } from "./useSlot";

const FIVE_TICKS = 5 * SLOT_TICK_MS;

/** Lets the answers arrive, and the clock go on. */
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("a read that keeps its last answer", () => {
  it("has nothing first, and then the answer", async () => {
    const { result } = renderHook(({ ask }) => useSlot(ask, FIVE_TICKS), {
      initialProps: { ask: vi.fn(async () => "one") },
    });
    expect(result.current).toMatchObject({ value: null, failed: false });
    await pass(0);
    expect(result.current).toMatchObject({ value: "one", failed: false });
    expect(result.current.at).toBe(Date.now());
  });

  it("reads again when its time has come, not at every tick", async () => {
    const ask = vi.fn(async () => "one");
    renderHook(() => useSlot(ask, FIVE_TICKS));
    await pass(4 * SLOT_TICK_MS);
    expect(ask).toHaveBeenCalledTimes(1);
    await pass(SLOT_TICK_MS);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("waits while nobody looks, and reads when somebody does again", async () => {
    const seen = vi.spyOn(document, "visibilityState", "get");
    try {
      const ask = vi.fn(async () => "one");
      renderHook(() => useSlot(ask, FIVE_TICKS));
      await pass(0);
      seen.mockReturnValue("hidden");
      await pass(4 * FIVE_TICKS);
      expect(ask).toHaveBeenCalledTimes(1);
      seen.mockReturnValue("visible");
      document.dispatchEvent(new Event("visibilitychange"));
      await pass(0);
      expect(ask).toHaveBeenCalledTimes(2);
    } finally {
      seen.mockRestore();
    }
  });

  it("counts from the start of a read, so that a slow one misses no tick", async () => {
    const ask = vi.fn(
      () => new Promise<string>((done) => setTimeout(() => done("one"), 500))
    );
    renderHook(() => useSlot(ask, FIVE_TICKS));
    await pass(5 * SLOT_TICK_MS);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("reads at every tick while the answer is not complete", async () => {
    let more = true;
    const ask = vi.fn(async () => ({ more }));
    const again = (value: { more: boolean }) => value.more;
    renderHook(() => useSlot(ask, FIVE_TICKS, again));
    await pass(2 * SLOT_TICK_MS);
    expect(ask).toHaveBeenCalledTimes(3);
    more = false;
    await pass(SLOT_TICK_MS);
    expect(ask).toHaveBeenCalledTimes(4);
    await pass(2 * SLOT_TICK_MS);
    expect(ask).toHaveBeenCalledTimes(4);
  });

  it("keeps the last answer when a refresh fails, and tries again soon", async () => {
    const ask = vi
      .fn<() => Promise<string>>()
      .mockResolvedValueOnce("one")
      .mockRejectedValueOnce(new Error("502"))
      .mockResolvedValueOnce("two");
    const { result } = renderHook(() => useSlot(ask, FIVE_TICKS));
    await pass(0);
    const at = result.current.at;
    await act(async () => {
      await result.current.refresh();
    });
    expect(result.current).toMatchObject({ value: "one", at, failed: true });
    await pass(SLOT_TICK_MS);
    expect(result.current).toMatchObject({ value: "two", failed: false });
  });

  it("says that the first read failed", async () => {
    const ask = vi.fn(async () => Promise.reject(new Error("502")));
    const { result } = renderHook(() => useSlot(ask, FIVE_TICKS));
    await pass(0);
    expect(result.current).toMatchObject({
      value: null,
      at: null,
      failed: true,
    });
  });

  it("asks nothing before it is wanted", async () => {
    const ask = vi.fn(async () => "one");
    const { result, rerender } = renderHook(
      ({ wanted }) => useSlot(wanted ? ask : null, FIVE_TICKS),
      { initialProps: { wanted: false } }
    );
    await pass(2 * SLOT_TICK_MS);
    expect(ask).not.toHaveBeenCalled();
    expect(result.current).toMatchObject({ value: null, failed: false });
    rerender({ wanted: true });
    await pass(0);
    expect(result.current.value).toBe("one");
  });

  it("is not read again when it is wanted again soon", async () => {
    const ask = vi.fn(async () => "one");
    const { result, rerender } = renderHook(
      ({ wanted }) => useSlot(wanted ? ask : null, FIVE_TICKS),
      { initialProps: { wanted: true } }
    );
    await pass(0);
    rerender({ wanted: false });
    await pass(FIVE_TICKS - SLOT_TICK_MS);
    rerender({ wanted: true });
    await pass(0);
    expect(ask).toHaveBeenCalledTimes(1);
    rerender({ wanted: false });
    await pass(SLOT_TICK_MS);
    expect(result.current.value).toBe("one");
    rerender({ wanted: true });
    await pass(0);
    expect(ask).toHaveBeenCalledTimes(2);
  });

  it("keeps an answer that arrives while it is not wanted", async () => {
    let arrive = (_: string) => {};
    const ask = vi.fn(() => new Promise<string>((r) => (arrive = r)));
    const { result, rerender } = renderHook(
      ({ wanted }) => useSlot(wanted ? ask : null, FIVE_TICKS),
      { initialProps: { wanted: true } }
    );
    await pass(0);
    rerender({ wanted: false });
    await pass(0);
    rerender({ wanted: true });
    await pass(2 * SLOT_TICK_MS);
    expect(ask).toHaveBeenCalledTimes(1);
    arrive("late");
    await pass(0);
    expect(result.current.value).toBe("late");
  });

  it("asks another question at once, and keeps the last answer until then", async () => {
    const first = vi.fn(async () => "seven plans");
    let arrive = (_: string) => {};
    const second = vi.fn(() => new Promise<string>((r) => (arrive = r)));
    const { result, rerender } = renderHook(
      ({ ask }) => useSlot<string>(ask, FIVE_TICKS),
      { initialProps: { ask: first as () => Promise<string> } }
    );
    await pass(0);
    rerender({ ask: second });
    await pass(0);
    expect(second).toHaveBeenCalledTimes(1);
    expect(result.current.value).toBe("seven plans");
    arrive("eight plans");
    await pass(0);
    expect(result.current.value).toBe("eight plans");
  });

  it("does not take the answer to the question before", async () => {
    let arrive = (_: string) => {};
    const first = vi.fn(() => new Promise<string>((r) => (arrive = r)));
    const second = vi.fn(async () => "eight plans");
    const { result, rerender } = renderHook(
      ({ ask }) => useSlot<string>(ask, FIVE_TICKS),
      { initialProps: { ask: first as () => Promise<string> } }
    );
    await pass(0);
    rerender({ ask: second });
    await pass(0);
    arrive("seven plans");
    await pass(0);
    expect(result.current.value).toBe("eight plans");
  });

  it("takes the newest answer when a press overtakes a slow read", async () => {
    const arrive: ((value: string) => void)[] = [];
    const ask = vi.fn(
      () => new Promise<string>((resolve) => arrive.push(resolve))
    );
    const { result } = renderHook(() => useSlot(ask, FIVE_TICKS));
    await pass(0);
    act(() => void result.current.refresh());
    expect(ask).toHaveBeenCalledTimes(2);
    arrive[1]?.("new");
    await pass(0);
    arrive[0]?.("old");
    await pass(0);
    expect(result.current.value).toBe("new");
  });
});

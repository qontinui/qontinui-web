import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { ResumeUnfinishedView } from "@/lib/api/operations/unfinished";

const fetchPolicy = vi.fn<() => Promise<ResumeUnfinishedView>>();
const patchPolicy = vi.fn();
vi.mock("@/lib/api/operations/unfinished", () => ({
  fetchResumeUnfinishedPolicy: () => fetchPolicy(),
  patchResumeUnfinishedPolicy: (enabled: boolean) => patchPolicy(enabled),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), error: vi.fn(), warning: vi.fn() },
}));

import {
  RESUME_POLICY_POLL_MS,
  useResumeUnfinishedPolicy,
} from "./useResumeUnfinishedPolicy";

const is = (enabled: boolean): ResumeUnfinishedView => ({
  resume_unfinished_enabled: enabled,
  can_edit: true,
});
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

beforeEach(() => {
  vi.useFakeTimers();
  fetchPolicy.mockReset();
  patchPolicy.mockReset();
});
afterEach(() => {
  vi.useRealTimers();
});

describe("whether closed sessions are resumed", () => {
  it("is read again every minute: somebody else can switch it", async () => {
    fetchPolicy.mockResolvedValueOnce(is(true)).mockResolvedValue(is(false));
    const { result } = renderHook(() => useResumeUnfinishedPolicy());
    expect(result.current.loading).toBe(true);
    await pass(0);
    expect(result.current).toMatchObject({ policy: is(true), loading: false });
    await pass(RESUME_POLICY_POLL_MS);
    expect(result.current.policy).toEqual(is(false));
  });

  it("says when reading it again failed, and takes that back", async () => {
    fetchPolicy
      .mockResolvedValueOnce(is(true))
      .mockRejectedValueOnce(new Error("down"))
      .mockResolvedValue(is(true));
    const { result } = renderHook(() => useResumeUnfinishedPolicy());
    await pass(RESUME_POLICY_POLL_MS);
    expect(result.current).toMatchObject({ policy: is(true), error: "down" });
    await pass(RESUME_POLICY_POLL_MS);
    expect(result.current.error).toBeNull();
  });

  it("is not set back by a read that began before it was switched", async () => {
    let answer: (view: ResumeUnfinishedView) => void = () => {};
    fetchPolicy.mockResolvedValueOnce(is(false)).mockReturnValueOnce(
      new Promise((resolve) => {
        answer = resolve;
      })
    );
    patchPolicy.mockResolvedValue({
      written: true,
      effective: is(true),
      readback_error: null,
    });
    const { result } = renderHook(() => useResumeUnfinishedPolicy());
    await pass(RESUME_POLICY_POLL_MS);
    await act(async () => {
      await result.current.setEnabled(true);
      answer(is(false));
    });
    await pass(0);
    expect(fetchPolicy).toHaveBeenCalledTimes(2);
    expect(result.current.policy).toEqual(is(true));
  });
});

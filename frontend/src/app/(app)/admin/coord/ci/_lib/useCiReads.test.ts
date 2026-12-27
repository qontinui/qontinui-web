import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

const answer = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async () => new Response(JSON.stringify(await answer())),
  },
}));

import { CI_ECONOMICS_POLL_MS, useCiEconomics } from "./useCiReads";

beforeEach(() => vi.useFakeTimers());
afterEach(() => vi.useRealTimers());

it("a body without a repos list is a failed reading: the last answer and its age stay", async () => {
  const as_of = "2026-12-27T12:00:00Z";
  answer.mockResolvedValue({
    as_of,
    repos: [{ repo: "a/one", candidate_ci_p90_secs: 600 }],
  });
  const { result } = renderHook(() => useCiEconomics());
  await act(() => vi.advanceTimersByTimeAsync(0));
  expect(result.current.failed).toBe(false);

  // The web backend's answer for a coord that did not answer in time.
  answer.mockResolvedValue({});
  await act(() => vi.advanceTimersByTimeAsync(CI_ECONOMICS_POLL_MS));
  expect(answer).toHaveBeenCalledTimes(2);
  expect(result.current).toEqual({
    byRepo: { "a/one": { repo: "a/one", candidate_ci_p90_secs: 600 } },
    asOf: as_of,
    failed: true,
  });
});

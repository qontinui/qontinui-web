import { act, renderHook, waitFor } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

const api = vi.hoisted(() => ({ fetchReportView: vi.fn() }));
vi.mock("@/components/overview/editing/api", async (original) => ({
  ...(await original<object>()),
  ...api,
}));

import { useReportView } from "./useReportPage";

/** A read whose answer the test lands when it chooses. */
function pending() {
  let land!: (view: unknown) => void;
  const answer = new Promise((resolve) => (land = resolve));
  return { answer, land };
}

beforeEach(() => vi.clearAllMocks());

describe("useReportView", () => {
  it("never lets an earlier read's late answer replace a later one", async () => {
    const [first, retried, refreshed] = [pending(), pending(), pending()];
    api.fetchReportView
      .mockReturnValueOnce(first.answer)
      .mockReturnValueOnce(retried.answer)
      .mockReturnValueOnce(refreshed.answer);
    const { result, rerender } = renderHook(
      ({ key }) => useReportView("r1", { hold: false, refreshKey: key }),
      { initialProps: { key: 1 } }
    );
    act(() => void result.current.retry());
    rerender({ key: 2 });
    expect(api.fetchReportView).toHaveBeenCalledTimes(3);
    await act(async () => refreshed.land("newest"));
    await waitFor(() =>
      expect(result.current.state).toEqual({ state: "ready", view: "newest" })
    );
    await act(async () => {
      retried.land("older");
      first.land("oldest");
    });
    expect(result.current.state).toEqual({ state: "ready", view: "newest" });
  });
});

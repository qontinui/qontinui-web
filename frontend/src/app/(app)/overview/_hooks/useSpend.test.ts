import {
  renderHook,
  waitFor,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * A project change drops the previous project's figures at once — even while
 * reads are held for the project list — so one project's costs are never
 * shown under another's name. A write on the Costs page re-reads in place.
 */

const mocks = vi.hoisted(() => ({
  fetchSpendSummary: vi.fn(),
  fetchRenewals: vi.fn(),
}));

vi.mock("../_lib/spend-api", () => ({
  fetchSpendSummary: mocks.fetchSpendSummary,
  fetchRenewals: mocks.fetchRenewals,
}));

import { useSpend } from "./useSpend";

type Props = { projectId: string | null; hold: boolean; token: number };

function hook(initialProps: Props) {
  return renderHook(
    ({ projectId, hold, token }: Props) =>
      useSpend({
        projectId,
        hold,
        refreshToken: token,
        breakdownBy: "scope",
        breakdownVendor: null,
      }),
    { initialProps }
  );
}

describe("useSpend", () => {
  beforeEach(() => {
    mocks.fetchSpendSummary.mockReset();
    mocks.fetchRenewals.mockReset();
    mocks.fetchSpendSummary.mockResolvedValue({ marker: "project-a" });
    mocks.fetchRenewals.mockResolvedValue([]);
  });

  it("clears the old project's data while the new project is held", async () => {
    const { result, rerender } = hook({
      projectId: "a",
      hold: false,
      token: 0,
    });
    await waitFor(() => expect(result.current.summary.state).toBe("ready"));

    rerender({ projectId: "b", hold: true, token: 0 });

    expect(result.current.summary.state).toBe("loading");
    expect(result.current.breakdown.state).toBe("loading");
    expect(result.current.renewals.state).toBe("loading");
  });

  it("re-reads in place, keeping the old answer, when the ledger changes", async () => {
    const { result, rerender } = hook({
      projectId: "a",
      hold: false,
      token: 0,
    });
    await waitFor(() => expect(result.current.summary.state).toBe("ready"));
    expect(mocks.fetchSpendSummary).toHaveBeenCalledTimes(2);
    expect(mocks.fetchRenewals).toHaveBeenCalledTimes(1);

    let resolve: (v: unknown) => void = () => {};
    mocks.fetchSpendSummary.mockReturnValue(
      new Promise((r) => {
        resolve = r;
      })
    );
    rerender({ projectId: "a", hold: false, token: 1 });
    expect(result.current.summary).toMatchObject({
      state: "ready",
      refreshing: true,
    });
    expect(mocks.fetchRenewals).toHaveBeenCalledTimes(2);
    resolve({ marker: "after-write" });
    await waitFor(() =>
      expect(result.current.summary).toEqual({
        state: "ready",
        data: { marker: "after-write" },
      })
    );
  });

  it("asks for the summary with no view parameter", async () => {
    hook({ projectId: "a", hold: false, token: 0 });
    await waitFor(() =>
      expect(mocks.fetchSpendSummary).toHaveBeenCalledWith(
        { groupBy: "day" },
        { pin: undefined }
      )
    );
  });
});

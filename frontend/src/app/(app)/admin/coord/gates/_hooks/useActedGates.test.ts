/**
 * A gate acted on is withheld until a fresh read, without the page around it
 * (`page.reach.test.tsx` and `page.acted.test.tsx` cover the same rules through
 * the page).
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, renderHook } from "@testing-library/react";
import type {
  DevOverview,
  DevOverviewQuery,
} from "@/services/admin-dev-service";
import { RECONNECTING, answer, gate } from "../__fixtures__/gates";

const getOverview = vi.hoisted(() => vi.fn());
vi.mock("@/services/admin-dev-service", () => ({
  adminDevService: { getOverview },
}));

import {
  ACTED_REREAD_CAP,
  ACTED_REREAD_MS,
  AWAITING_GAVE_UP_REASON,
  AWAITING_REASON,
  useActedGates,
} from "./useActedGates";
import { useConfirmedRows } from "./useConfirmedRows";

const DECIDED = gate(1, { verdict: "cleared" });
const ID = DECIDED.gate_id;

/** What a by-id read answers besides the decided gate's row. */
let extra: Partial<DevOverview> = {};
const confirm = vi.fn();
const patchList = vi.fn();
const patchLinked = vi.fn();
const refreshReads = vi.fn();
let listSeq = 1;
const newestSeq = () => listSeq;

beforeEach(() => {
  vi.useFakeTimers();
  vi.clearAllMocks();
  extra = {};
  listSeq = 1;
  getOverview.mockImplementation(async (q: DevOverviewQuery) =>
    answer([DECIDED], q, extra)
  );
});
afterEach(() => vi.useRealTimers());

function mount() {
  return renderHook(
    ({ freshRefreshSeq }: { freshRefreshSeq: number | null }) =>
      useActedGates({
        confirm,
        newestSeq,
        freshRefreshSeq,
        patchList,
        patchLinked,
        refreshReads,
      }),
    { initialProps: { freshRefreshSeq: null as number | null } }
  );
}
type Mounted = ReturnType<typeof mount>["result"];
const actOn = (r: Mounted) => act(() => r.current.act(ID));
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

describe("useActedGates", () => {
  it("withholds the gate until a re-read answers fresh, then confirms and patches its row", async () => {
    // Break: settle on a reconnecting answer.
    extra = RECONNECTING;
    const { result } = mount();
    await actOn(result);
    expect(result.current.disabledReason(ID)).toBe(AWAITING_REASON);
    expect(result.current.disabledReason(gate(2).gate_id)).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    expect(patchList).not.toHaveBeenCalled();
    expect(patchLinked).toHaveBeenLastCalledWith(DECIDED, true);

    extra = {};
    await pass(ACTED_REREAD_MS);
    expect(result.current.disabledReason(ID)).toBeUndefined();
    expect(confirm).toHaveBeenCalledExactlyOnceWith(
      ID,
      DECIDED,
      answer([]).generated_at
    );
    expect(patchList).toHaveBeenCalledExactlyOnceWith(
      DECIDED,
      answer([DECIDED]).counts
    );
    expect(patchLinked).toHaveBeenLastCalledWith(DECIDED, false);
    expect(getOverview).toHaveBeenCalledWith({
      gateId: ID,
      includeArchived: true,
      refresh: true,
    });
    await pass(3 * ACTED_REREAD_MS);
    expect(getOverview).toHaveBeenCalledTimes(2);
  });

  it("gives up after its cap of tries, and retryGivenUp starts again", async () => {
    // Break: re-read for ever; or leave `tries` alone in retryGivenUp.
    getOverview.mockRejectedValue(new Error("GET overview failed: 502 - x"));
    const { result } = mount();
    await actOn(result);
    // One tick per `pass`: the hook reads the count of tries it last drew.
    for (let i = 0; i < 30; i++) await pass(ACTED_REREAD_MS);
    expect(getOverview).toHaveBeenCalledTimes(ACTED_REREAD_CAP);
    expect(result.current.disabledReason(ID)).toBe(AWAITING_GAVE_UP_REASON);

    act(() => result.current.retryGivenUp());
    expect(result.current.disabledReason(ID)).toBe(AWAITING_REASON);
    await pass(ACTED_REREAD_MS);
    expect(getOverview).toHaveBeenCalledTimes(ACTED_REREAD_CAP + 1);
  });

  it("only a fresh Refresh begun after the action releases the gate, and ends its re-reads", async () => {
    // Break: compare with `>` (a Refresh begun before the action releases), or
    // let the interval read the entries a Refresh released.
    extra = RECONNECTING;
    listSeq = 4;
    const { result, rerender } = mount();
    await actOn(result);
    // Refresh number 4 was under way when the action was taken.
    rerender({ freshRefreshSeq: 4 });
    expect(result.current.disabledReason(ID)).toBe(AWAITING_REASON);
    rerender({ freshRefreshSeq: 5 });
    expect(result.current.disabledReason(ID)).toBeUndefined();
    const reads = getOverview.mock.calls.length;
    await pass(3 * ACTED_REREAD_MS);
    expect(getOverview).toHaveBeenCalledTimes(reads);
    // Another gate acted on after that Refresh: its re-reads are its own.
    listSeq = 5;
    await act(() => result.current.act(gate(2).gate_id));
    await pass(ACTED_REREAD_MS);
    const readIds = () =>
      getOverview.mock.calls.slice(reads).map(([q]) => q.gateId);
    expect(readIds()).toEqual([gate(2).gate_id, gate(2).gate_id]);
    // A second action on the first withholds it again.
    await actOn(result);
    expect(result.current.disabledReason(ID)).toBe(AWAITING_REASON);
  });

  it("falls back to a full reload when the server cannot read one gate", async () => {
    // Break: keep the gate withheld on an answer without the gate_id echo; or
    // reload without trying again the re-reads the page had given up on.
    getOverview.mockRejectedValue(new Error("GET overview failed: 502 - x"));
    const { result } = mount();
    const OTHER = gate(2).gate_id;
    await act(() => result.current.act(OTHER));
    for (let i = 0; i < 30; i++) await pass(ACTED_REREAD_MS);
    expect(result.current.disabledReason(OTHER)).toBe(AWAITING_GAVE_UP_REASON);

    getOverview.mockImplementation(async () =>
      answer([DECIDED], {}, { filters_applied: undefined })
    );
    await actOn(result);
    expect(result.current.disabledReason(OTHER)).toBe(AWAITING_REASON);
    expect(refreshReads).toHaveBeenCalledOnce();
    expect(result.current.disabledReason(ID)).toBeUndefined();
    expect(confirm).not.toHaveBeenCalled();
    expect(patchList).not.toHaveBeenCalled();
    expect(patchLinked).not.toHaveBeenCalled();
  });
});

describe("useConfirmedRows", () => {
  it("lays a confirmed row over an older answer only, and keeps its functions across redraws", () => {
    // Break: lay it over an answer read later; or make `overlay` anew on every
    // draw, which would send the list request again each time.
    const { result, rerender } = renderHook(() => useConfirmedRows());
    const first = result.current;
    first.confirm(ID, DECIDED, "2026-12-07T12:00:30Z");
    const open = gate(1);
    const at = (t: string) => answer([open], {}, { generated_at: t });
    expect(first.overlay([open], at("2026-12-07T12:00:00Z"))).toEqual([
      DECIDED,
    ]);
    expect(first.overlay([open], at("2026-12-07T12:01:00Z"))).toEqual([open]);
    rerender();
    expect(result.current.overlay).toBe(first.overlay);
    expect(result.current.confirm).toBe(first.confirm);
  });
});

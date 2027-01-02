import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { readPlansByName } from "@/components/admin/coord/plan-progress/planRows";
import type {
  NamedPlan,
  NamedPlans,
} from "@/components/admin/coord/plan-progress/planRows";
import { row } from "@/components/admin/coord/plan-progress/testData";
import { SLOT_TICK_MS } from "@/components/admin/coord/plan-progress/useSlot";
import { useGroupPlans } from "./useGroupPlans";

vi.mock(
  "@/components/admin/coord/plan-progress/planRows",
  async (original) => ({
    ...(await original<object>()),
    readPlansByName: vi.fn(),
  })
);
const asked = vi.mocked(readPlansByName);

const answer = (
  names: readonly string[],
  state: "read" | "not_read" = "read",
  reading = false
): NamedPlans => ({
  plans: new Map(
    names.map((slug): [string, NamedPlan] => [
      slug,
      state === "read" ? { state, row: row({ slug }) } : { state },
    ])
  ),
  reading,
  served: true,
});
const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });
const open = (names: readonly string[] | null) =>
  renderHook((props) => useGroupPlans(props.names), {
    initialProps: { names },
  });
type Shown = ReturnType<typeof open>["result"];
const states = ({ current: { plans } }: Shown) =>
  plans === "reading"
    ? plans
    : [...plans.plans].map(([slug, plan]) => `${slug} ${plan.state}`);

beforeEach(() => {
  vi.useFakeTimers();
  asked.mockReset();
  asked.mockImplementation(async (names) => answer(names));
});
afterEach(() => {
  vi.useRealTimers();
});

describe("how far the plans of a group got", () => {
  it("is asked for once the plans are known, all in one call", async () => {
    const { result, rerender } = open(null);
    await pass(0);
    expect(asked).not.toHaveBeenCalled();
    expect(states(result)).toBe("reading");
    rerender({ names: ["a", "b"] });
    expect(states(result)).toBe("reading");
    await pass(0);
    expect(asked.mock.calls.map(([names]) => names)).toEqual([["a", "b"]]);
    expect(states(result)).toEqual(["a read", "b read"]);
  });

  it("is asked for again after a minute, not with each reread of the group", async () => {
    const { rerender } = open(["a", "b"]);
    await pass(0);
    rerender({ names: ["a", "b"] });
    await pass(SLOT_TICK_MS);
    expect(asked).toHaveBeenCalledTimes(1);
    await pass(SLOT_TICK_MS);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("is asked for sooner while coord still reads some of them", async () => {
    asked.mockImplementation(async (names) => answer(names, "read", true));
    open(["a"]);
    await pass(0);
    await pass(SLOT_TICK_MS);
    expect(asked).toHaveBeenCalledTimes(2);
  });

  it("stays as it was read when a later read fails, and is late then", async () => {
    const { result } = open(["a"]);
    await pass(0);
    expect(result.current.late).toBe(false);
    asked.mockImplementation(async (names) => answer(names, "not_read"));
    await pass(2 * SLOT_TICK_MS);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(states(result)).toEqual(["a read"]);
    expect(result.current.late).toBe(true);
    asked.mockImplementation(async (names) => answer(names));
    await pass(2 * SLOT_TICK_MS);
    expect(result.current.late).toBe(false);
  });

  it("asks at once when a plan joins, and keeps the others until then", async () => {
    const { result, rerender } = open(["a"]);
    await pass(0);
    rerender({ names: ["a", "b"] });
    expect(states(result)).toEqual(["a read"]);
    await pass(0);
    expect(asked).toHaveBeenCalledTimes(2);
    expect(states(result)).toEqual(["a read", "b read"]);
  });

  it("asks nothing for a group without a plan", async () => {
    const { result } = open([]);
    await pass(4 * SLOT_TICK_MS);
    expect(asked).not.toHaveBeenCalled();
    expect(result.current.late).toBe(false);
  });
});

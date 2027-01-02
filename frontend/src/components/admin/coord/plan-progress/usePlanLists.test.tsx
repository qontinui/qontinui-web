import { act, renderHook } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { PlanListId } from "./planLists";
import { listOf, row } from "./testData";
import { Fails, httpClientOf, testServer } from "./testServer";
import { SLOT_TICK_MS } from "./useSlot";

let server = testServer();
vi.mock("@/services/service-factory", async () => ({
  httpClient: httpClientOf(() => server),
}));

import { usePlanLists } from "./usePlanLists";

const pass = (ms: number) =>
  act(async () => {
    await vi.advanceTimersByTimeAsync(ms);
  });

const reads = (part: string) =>
  server.asked.filter((address) => address.includes(part)).length;
const PARTS = [
  "view=stopped",
  "view=needs_operator",
  "view=ends_without_restart",
  "status=blocked",
];

const stopped = (reading: boolean) =>
  listOf("stopped", [row()], {
    progress_known: { plans: 1, known: reading ? 0 : 1, reading },
  });

beforeEach(() => {
  vi.useFakeTimers();
  server = testServer({
    lists: {
      stopped: stopped(false),
      needs_operator: listOf("needs_operator", []),
      ends_without_restart: listOf("ends_without_restart", []),
    },
  });
});
afterEach(() => {
  vi.useRealTimers();
});

describe("the lists of plans", () => {
  it("are read when they are shown; the stopped plans always", async () => {
    const wanted = (shown: PlanListId[]) => (list: PlanListId) =>
      shown.includes(list);
    const { rerender } = renderHook(
      ({ shown }) => usePlanLists(wanted(shown)),
      { initialProps: { shown: ["blocked"] as PlanListId[] } }
    );
    await pass(0);
    expect(PARTS.map(reads)).toEqual([1, 0, 0, 1]);
    rerender({ shown: ["needs_you"] });
    await pass(0);
    expect(PARTS.map(reads)).toEqual([1, 1, 0, 1]);
    rerender({ shown: ["ends_after_wait"] });
    await pass(0);
    expect(PARTS.map(reads)).toEqual([1, 1, 1, 1]);
  });

  it("are all read again on a press", async () => {
    const { result } = renderHook(() => usePlanLists(() => true));
    await pass(0);
    await act(async () => {
      await result.current.refresh();
    });
    expect(PARTS.map(reads)).toEqual([2, 2, 2, 2]);
  });

  it("are asked for again soon while coord still reads how far the plans are", async () => {
    server.lists.stopped = stopped(true);
    renderHook(() => usePlanLists(() => false));
    await pass(SLOT_TICK_MS);
    expect(reads("view=stopped")).toBe(2);
    server.lists.stopped = stopped(false);
    await pass(SLOT_TICK_MS);
    await pass(SLOT_TICK_MS);
    expect(reads("view=stopped")).toBe(3);
  });

  it.each(["needs_operator", "ends_without_restart"] as const)(
    "%s is asked for again soon too",
    async (view) => {
      server.lists[view] = listOf(view, [row()], {
        progress_known: { plans: 1, known: 0, reading: true },
      });
      renderHook(() => usePlanLists(() => true));
      await pass(SLOT_TICK_MS);
      expect(reads(`view=${view}`)).toBe(2);
    }
  );

  describe("of the blocked plans", () => {
    const unit = (slug: string) => ({ slug, title: slug, status: "blocked" });
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => unit(`p-${i + 1}`));
    const rows = (n: number) => many(n).map(({ slug }) => row({ slug }));
    const read = () =>
      renderHook(() => usePlanLists((list) => list === "blocked")).result;

    it("keeps the last good list when none of them can be read by name", async () => {
      server.blocked = many(2);
      server.byName = rows(2);
      const result = read();
      await pass(0);
      expect(result.current.blocked.value?.plans).toHaveLength(2);
      server.byName = new Fails(502);
      await act(async () => {
        await result.current.refresh();
      });
      expect(result.current.blocked.failed).toBe(true);
      expect(result.current.blocked.value?.plans).toHaveLength(2);
    });

    it("keeps what it knew of those that could not be read again", async () => {
      server.blocked = many(150);
      server.byName = rows(150);
      const result = read();
      await pass(0);
      expect(result.current.blocked.value).toMatchObject({ late: false });
      // The second hundred fails.
      server.fails = (address: string) => address.includes("p-101");
      await act(async () => {
        await result.current.refresh();
      });
      expect(result.current.blocked.value).toMatchObject({
        late: true,
        unknown: 0,
      });
      expect(result.current.blocked.value?.plans).toHaveLength(150);
    });

    it("says that there may be more than one answer names", async () => {
      server.blocked = many(500);
      server.byName = rows(500);
      const result = read();
      await pass(0);
      expect(result.current.blocked.value?.more).toBe(true);
    });
  });

  it("have no number when Home's answer has none", async () => {
    server = testServer({ projectState: { on_track: { state: "error" } } });
    const { result } = renderHook(() => usePlanLists(() => false));
    await pass(0);
    expect(reads("project-state")).toBe(1);
    expect(result.current.stopped).toMatchObject({ value: null, failed: true });
  });
});

/**
 * The walk that loads a decision view whole, without the page or the network:
 * each way it can end, and the rows a confirmed action lays over its pages.
 */
import { describe, expect, it, vi } from "vitest";
import type { DevOverview } from "@/services/admin-dev-service";
import { RECONNECTING, answer, gate } from "./__fixtures__/gates";
import { walkDecisionSet } from "./decisionWalk";
import { NEEDS_OPERATOR_FILTERS, WALK_CAP, queryFor } from "./gatesList";
import type { OverlayRows } from "./_hooks/useConfirmedRows";

const F = NEEDS_OPERATOR_FILTERS;
const rowsFrom = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => gate(from + i));
/** A page that names the next cursor, or the last page when `next` is null. */
const page = (
  rows: ReturnType<typeof rowsFrom>,
  next: string | null,
  extra: Partial<DevOverview> = {},
  cursor?: string
) =>
  answer(rows, queryFor(F, { cursor }), {
    next_cursor: next,
    truncated: next !== null,
    matching_total: 9_999,
    ...extra,
  });
const asRead: OverlayRows = (rows) => [...rows];

function walk(
  first: DevOverview,
  readPage: (cursor: string) => Promise<DevOverview>,
  over: { overlay?: OverlayRows; signal?: AbortSignal } = {}
) {
  return walkDecisionSet({
    first,
    filters: F,
    readPage,
    overlay: over.overlay ?? asRead,
    signal: over.signal ?? new AbortController().signal,
  });
}

describe("walkDecisionSet", () => {
  it("follows the cursor to the end of the set", async () => {
    // Break: read page 1 only.
    const readPage = vi.fn(async (cursor: string) =>
      cursor === "a"
        ? page(rowsFrom(3, 2), "b", {}, cursor)
        : page(rowsFrom(5, 1), null, { matching_total: null }, cursor)
    );
    const set = (await walk(page(rowsFrom(1, 2), "a"), readPage))!;
    expect(readPage.mock.calls).toEqual([["a"], ["b"]]);
    expect(set.rows.map((g) => g.age_secs / 60)).toEqual([1, 2, 3, 4, 5]);
    expect(set).toMatchObject({
      pages: 3,
      capped: false,
      stopped: false,
      interrupted: null,
    });
    // A last page whose count failed keeps the count an earlier page made.
    expect(set.data.matching_total).toBe(9_999);
  });

  it("stops at its cap", async () => {
    // Break: raise the cap, or test it with `>`.
    const readPage = vi.fn(async (cursor: string) =>
      page(rowsFrom(1 + WALK_CAP / 2, WALK_CAP / 2), "b", {}, cursor)
    );
    const set = (await walk(page(rowsFrom(1, WALK_CAP / 2), "a"), readPage))!;
    expect(readPage).toHaveBeenCalledOnce();
    expect(set).toMatchObject({ capped: true, stopped: false, pages: 2 });
    expect(set.rows).toHaveLength(WALK_CAP);
  });

  it("stops when the server drops the cursor and answers page 1 again", async () => {
    // Break: append whatever page comes back.
    const set = (await walk(page(rowsFrom(1, 2), "a"), async () =>
      page(rowsFrom(1, 2), "a")
    ))!;
    expect(set).toMatchObject({ stopped: true, pages: 1, interrupted: null });
    expect(set.rows).toHaveLength(2);
  });

  it("stops when the server refuses the cursor it issued, and keeps the pages read", async () => {
    // Break: let the refusal out as an error.
    const set = (await walk(page(rowsFrom(1, 2), "a"), async () => {
      throw new Error("GET overview failed: 400 - cursor_malformed");
    }))!;
    expect(set).toMatchObject({ stopped: true, pages: 1 });
    expect(set.rows).toHaveLength(2);
    // Any other failure is the read's own.
    await expect(
      walk(page(rowsFrom(1, 2), "a"), async () => {
        throw new Error("GET overview failed: 500 - x");
      })
    ).rejects.toThrow("500");
  });

  it("stops when the last page is marked truncated without a cursor", async () => {
    // Break: read that page as the end of the set.
    const set = (await walk(
      page(rowsFrom(1, 2), null, { truncated: true }),
      vi.fn()
    ))!;
    expect(set).toMatchObject({ stopped: true, capped: false });
  });

  it("names the outage when coord goes away in the middle", async () => {
    // Break: report a coord-down envelope as a dropped cursor.
    const set = (await walk(page(rowsFrom(1, 2), "a"), async () => ({
      ...page([], null),
      available: false,
      coord_error: "connect refused",
      filters_applied: undefined,
      next_cursor: undefined,
      matching_total: undefined,
    })))!;
    expect(set).toMatchObject({
      interrupted: "connect refused",
      stopped: false,
      pages: 1,
    });
    expect(set.rows).toHaveLength(2);
  });

  it("answers nothing once it is aborted, and reads no further page", async () => {
    // Break: drop either test of the signal.
    const before = new AbortController();
    before.abort();
    const readPage = vi.fn();
    expect(
      await walk(page(rowsFrom(1, 2), "a"), readPage, { signal: before.signal })
    ).toBeNull();
    expect(readPage).not.toHaveBeenCalled();

    for (const last of [
      async (cursor: string) => page(rowsFrom(3, 2), null, {}, cursor),
      async () => {
        throw new Error("GET overview failed: 400 - cursor_malformed");
      },
    ]) {
      const during = new AbortController();
      expect(
        await walk(
          page(rowsFrom(1, 2), "a"),
          async (cursor) => {
            during.abort();
            return last(cursor);
          },
          { signal: during.signal }
        )
      ).toBeNull();
    }
  });

  it("lays a row confirmed while a later page loads over the page read before it", async () => {
    // Break: leave out the second overlay, after the walk.
    const decided = gate(1, { verdict: "cleared" });
    const confirmed = new Map<string, typeof decided>();
    const set = (await walk(
      page(rowsFrom(1, 2), "a"),
      async (cursor) => {
        confirmed.set(decided.gate_id, decided);
        return page(rowsFrom(3, 1), null, {}, cursor);
      },
      { overlay: (rows) => rows.map((g) => confirmed.get(g.gate_id) ?? g) }
    ))!;
    expect(set.rows.map((g) => g.verdict)).toEqual(["cleared", "open", "open"]);
  });

  it("is as stale as its stalest page", async () => {
    // Break: take the staleness of the last page alone.
    const set = (await walk(
      page(rowsFrom(1, 2), "a", RECONNECTING),
      async (cursor) => page(rowsFrom(3, 1), null, {}, cursor)
    ))!;
    expect(set.data.coord_reconnecting).toBe(true);
    expect(set.data.last_good_generated_at).toBe(
      RECONNECTING.last_good_generated_at
    );
  });
});

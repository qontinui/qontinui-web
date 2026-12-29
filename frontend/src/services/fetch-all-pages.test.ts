import { describe, expect, it, vi } from "vitest";

import { fetchAllPages } from "./fetch-all-pages";

const row = (id: string) => ({ id });
const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

/** Draws that look random and are the same for the same seed. */
function dice(seed: number) {
  let state = seed;
  return (sides: number) => {
    state = (state * 48271) % 2147483647;
    return state % sides;
  };
}

/**
 * A list as the API serves it: the rows are counted, then the page is read.
 * Up to six rows come or go before the first, between the two, and after.
 */
function changingList(seed: number) {
  const roll = dice(seed);
  const rows = Array.from({ length: roll(30) }, (_, n) => row(`row ${n}`));
  const staying = new Set(ids(rows));
  let changes = 0;
  const change = () => {
    if (changes === 6 || roll(2) === 0) return;
    changes++;
    const place = roll(rows.length + 1);
    if (roll(2) === 0) rows.splice(place, 0, row(`new ${changes}`));
    else for (const { id } of rows.splice(place, 1)) staying.delete(id);
  };
  const fetchPage = async (limit: number, offset: number) => {
    change();
    const total = rows.length;
    change();
    const items = rows.slice(offset, offset + limit);
    return { items, hasMore: offset + limit < total };
  };
  return { staying, fetchPage };
}

describe("fetchAllPages", () => {
  it("returns each row that stays once and in order, whatever comes and goes", async () => {
    for (let seed = 1; seed <= 2000; seed++) {
      const { staying, fetchPage } = changingList(seed);

      const read = ids(await fetchAllPages(2 + (seed % 7), fetchPage));

      expect(
        read.filter((id) => staying.has(id)),
        `the list of seed ${seed}`
      ).toEqual([...staying]);
      expect(new Set(read).size, `the list of seed ${seed}`).toBe(read.length);
    }
  });

  it("finds the rows again when many left at once", async () => {
    let rows = Array.from({ length: 90 }, (_, n) => row(`row ${n}`));
    const fetchPage = async (limit: number, offset: number) => {
      const items = rows.slice(offset, offset + limit);
      const hasMore = offset + limit < rows.length;
      if (offset > 40) rows = rows.filter(({ id }) => !/ [1-3]?\d$/.test(id));
      return { items, hasMore };
    };

    const read = ids(await fetchAllPages(10, fetchPage));

    expect(read).toHaveLength(90);
    expect(new Set(read).size).toBe(90);
  });

  it("reads on while a row that was read leaves after every second page", async () => {
    const all = Array.from({ length: 80 }, (_, n) => row(`row ${n}`));
    let rows = all;
    let pages = 0;
    const fetchPage = async (limit: number, offset: number) => {
      const items = rows.slice(offset, offset + limit);
      const hasMore = offset + limit < rows.length;
      // More than forty rows are read before the first one leaves.
      if (++pages > 10 && pages % 2 === 1) rows = rows.slice(1);
      return { items, hasMore };
    };

    expect(await fetchAllPages(5, fetchPage)).toEqual(all);
  });

  it("gives up when the pages bring nothing new", async () => {
    const fetchPage = vi.fn(async () => ({
      items: [row("a"), row("b"), row("c")],
      hasMore: true,
    }));

    await expect(fetchAllPages(3, fetchPage)).rejects.toThrow(
      "brought nothing new"
    );
    expect(fetchPage).toHaveBeenCalledTimes(11);
  });
});

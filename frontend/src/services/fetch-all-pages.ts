/** So many pages in a row without a new row, and the reading gives up. */
const MOST_IDLE_PAGES = 10;

/**
 * Read a whole list from a route that serves it in pages of up to `pageSize`
 * rows (at least 2), always in the same order. The list may change meanwhile:
 * every row that is in it the whole time is returned, and no row twice.
 *
 * - Each page begins with the last row of the page before. When it is empty or
 *   begins with a row that was not read yet, the list has changed at that place
 *   or before it. Often rows have left, such as a deficiency that no longer fits
 *   the filter, and the ones behind them have moved up. The reading then goes
 *   back, so that the next page reaches up to that place.
 * - It ends at a page that is not full and that the API calls the last one. A
 *   full one is not enough: a row can come after the API counted the rows and
 *   push the last one out. It also ends when nothing follows the first row of a
 *   page, whatever `hasMore` says.
 * - A page that fails makes the call fail, and so do ten pages in a row that
 *   bring nothing new: part of a list returned as the list would be a false
 *   statement. The HTTP client already repeats what is worth repeating.
 */
export async function fetchAllPages<T extends { id: string }>(
  pageSize: number,
  fetchPage: (
    limit: number,
    offset: number
  ) => Promise<{ items: T[]; hasMore: boolean }>
): Promise<T[]> {
  const byId = new Map<string, T>();
  let offset = 0;
  let idle = 0;
  while (idle < MOST_IDLE_PAGES) {
    const { items, hasMore } = await fetchPage(pageSize, offset);
    const read = byId.size;
    const [first] = items;
    if (offset === 0 || (first && byId.has(first.id))) {
      for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item);
      const isLast = !hasMore && items.length < pageSize;
      if (isLast || items.length < 2) return [...byId.values()];
      offset += items.length - 1;
    } else {
      offset = Math.max(0, offset - pageSize + 1);
    }
    idle = byId.size > read ? 0 : idle + 1;
  }
  throw new Error("The pages of the list brought nothing new any more");
}

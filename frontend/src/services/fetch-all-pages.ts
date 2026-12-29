/**
 * Read a whole list from a route that serves it in pages.
 *
 * - It ends when the API says there is no more, and at an empty page, whatever
 *   `hasMore` says then.
 * - A page that fails makes the call fail: part of a list returned as the list
 *   would be a false statement. The HTTP client already repeats what is worth
 *   repeating, so nothing is repeated here.
 * - A row added while the pages are read can push one that was already read
 *   onto the next page. It is returned once. A row deleted meanwhile could hide
 *   another one, but no route deletes a single step or deficiency.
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
  for (;;) {
    const { items, hasMore } = await fetchPage(pageSize, offset);
    for (const item of items) if (!byId.has(item.id)) byId.set(item.id, item);
    offset += items.length;
    if (!hasMore || items.length === 0) return [...byId.values()];
  }
}

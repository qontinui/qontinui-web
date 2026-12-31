/**
 * What `browser-store.ts` does, on plain maps: jsdom has no IndexedDB. For
 * tests, as `vi.mock("./browser-store", …)`.
 */

import { vi } from "vitest";

const KEY_PATHS: Record<string, string> = {
  "unsaved-copies": "id",
  "unowned-work": "projectName",
  "dropped-versions": "id",
};

type Row = Record<string, unknown>;

export function createFakeDisk() {
  vi.stubGlobal("IDBKeyRange", {
    bound: (lower: string, upper: string) => ({ lower, upper }),
  });
  const stores: Record<string, Map<string, Row>> = {};
  for (const name of Object.keys(KEY_PATHS)) stores[name] = new Map();
  return {
    readable: true,
    writable: true,
    stores,
    copies: () => [...stores["unsaved-copies"]!.values()],
    clear() {
      this.readable = this.writable = true;
      for (const store of Object.values(stores)) store.clear();
    },
  };
}

export const fakeInStore =
  (disk: () => ReturnType<typeof createFakeDisk>) =>
  async (
    _connect: unknown,
    storeName: string,
    mode: IDBTransactionMode,
    _operationName: string,
    operation: (store: IDBObjectStore) => { result: unknown }
  ): Promise<unknown> => {
    const { readable, writable, stores } = disk();
    if (mode === "readonly" ? !readable : !writable) {
      throw new Error("storage unavailable");
    }
    const rows = stores[storeName]!;
    const requests: { result: unknown; onsuccess?: () => void }[] = [];
    const request = (result: unknown) => {
      const made = { result: structuredClone(result) };
      requests.push(made);
      return made;
    };
    const inRange = ({ lower, upper }: { lower: string; upper: string }) =>
      [...rows.keys()].filter((key) => key >= lower && key <= upper).sort();
    const store = {
      get: (key: string) => request(rows.get(key)),
      getAll: (range: never) => request(inRange(range).map((k) => rows.get(k))),
      getAllKeys: (range: never) => request(inRange(range)),
      count: (range: never) => request(inRange(range).length),
      put: (row: Row) => {
        const key = row[KEY_PATHS[storeName]!] as string;
        rows.set(key, structuredClone(row));
        return request(key);
      },
      delete: (key: string | { lower: string; upper: string }) => {
        for (const one of typeof key === "string" ? [key] : inRange(key)) {
          rows.delete(one);
        }
        return request(undefined);
      },
    };
    const made = operation(store as unknown as IDBObjectStore);
    for (const { onsuccess } of requests as { onsuccess?: () => void }[]) {
      onsuccess?.();
    }
    return made.result;
  };

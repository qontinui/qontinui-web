/** One operation on one IndexedDB store, tried again as `withRetry` does. */

import { withRetry } from "@/lib/db";
import { isStorageRefused } from "./storage-refusal";

/**
 * Resolves with the result of the request that `operation` returns, once the
 * transaction is committed and not merely requested.
 */
export async function inStore<T>(
  connect: () => Promise<IDBDatabase>,
  storeName: string,
  mode: IDBTransactionMode,
  operationName: string,
  operation: (store: IDBObjectStore) => IDBRequest<T>
): Promise<T> {
  if (await isStorageRefused()) throw new Error("The browser stores nothing");
  return withRetry(
    async () => {
      const db = await connect();
      return new Promise<T>((resolve, reject) => {
        const transaction = db.transaction(storeName, mode);
        const request = operation(transaction.objectStore(storeName));
        transaction.oncomplete = () => resolve(request.result);
        transaction.onerror = () => reject(transaction.error);
        transaction.onabort = () => reject(transaction.error);
      });
    },
    { operationName, storeName }
  );
}

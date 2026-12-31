/** What a damaged database costs: nothing that exists nowhere else. */

import { beforeEach, expect, it, vi } from "vitest";
import { screenshotDB } from "@/lib/screenshot-db";
import { syncQueue } from "@/lib/sync-queue";
import { connectionPool, DATABASE_CONFIGS } from "./connection-pool";

const open = vi.fn();
const deleteDatabase = vi.fn();
const answer = (event: "onsuccess" | "onerror", error?: Error) => () => {
  const request = { error } as Record<string, unknown>;
  queueMicrotask(() => (request[event] as () => void)?.());
  return request;
};

beforeEach(() => {
  open.mockReset().mockImplementation(
    answer(
      "onerror",
      // Chrome's words. A plain Error, as jsdom's DOMException is none.
      Object.assign(
        new Error("Internal error opening backing store for indexedDB.open."),
        { name: "UnknownError" }
      )
    )
  );
  deleteDatabase.mockReset().mockImplementation(answer("onsuccess"));
  vi.stubGlobal("indexedDB", { open, deleteDatabase });
});

it.each([
  "PROJECT",
  "SCREENSHOTS",
  "LOCAL_COPIES",
  "DROPPED_VERSIONS",
] as const)("%s can hold the only copy of work: not deleted", async (name) => {
  await expect(
    connectionPool.getConnection(DATABASE_CONFIGS[name])
  ).rejects.toThrow("backing store");
  expect(deleteDatabase).not.toHaveBeenCalled();
});

it("what is only a cache is deleted and made again", async () => {
  await expect(
    connectionPool.getConnection(DATABASE_CONFIGS.PAGE_STATE)
  ).rejects.toThrow();
  expect(deleteDatabase).toHaveBeenCalledWith("qontinui-page-state-db");
});

it("the screenshot rows are not deleted, and are tried again when asked", async () => {
  for (let tries = 1; tries <= 2; tries++) {
    await expect(screenshotDB.getByProject("P")).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(tries);
  }
  expect(deleteDatabase).not.toHaveBeenCalled();
});

it("uploads that wait to be sent are not deleted, and are tried again when asked", async () => {
  for (let tries = 1; tries <= 2; tries++) {
    await expect(syncQueue.getAll()).rejects.toThrow();
    expect(open).toHaveBeenCalledTimes(tries);
  }
  expect(deleteDatabase).not.toHaveBeenCalled();
});

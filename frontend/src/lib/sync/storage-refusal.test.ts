import { afterEach, beforeEach, expect, it, vi } from "vitest";

const open = vi.fn();
vi.mock("@/lib/db", () => ({
  getLocalCopiesDBConnection: open,
  withRetry: (operation: () => unknown) => operation(),
}));

beforeEach(() => {
  vi.resetModules();
  open.mockReset();
  vi.stubGlobal("indexedDB", {});
});
afterEach(() => {
  vi.unstubAllGlobals();
});

const answer = async () => {
  const { isStorageRefused, wasStorageRefused } =
    await import("./storage-refusal");
  const refused = await isStorageRefused();
  expect(wasStorageRefused()).toBe(refused);
  return refused;
};

it("no indexedDB at all is a refusal", async () => {
  vi.stubGlobal("indexedDB", undefined);
  expect(await answer()).toBe(true);
  expect(open).not.toHaveBeenCalled();
});

it.each(["SecurityError", "InvalidStateError", "NotAllowedError"])(
  "%s on opening is a refusal, and nothing is written then",
  async (name) => {
    open.mockRejectedValue(new DOMException("no", name));
    expect(await answer()).toBe(true);
    const { inStore } = await import("./browser-store");
    const connect = vi.fn();
    await expect(
      inStore(connect, "s", "readwrite", "write", vi.fn())
    ).rejects.toThrow();
    expect(connect).not.toHaveBeenCalled();
  }
);

it.each(["UnknownError", "VersionError", "AbortError"])(
  "%s on opening is not",
  async (name) => {
    open.mockRejectedValue(new DOMException("no", name));
    expect(await answer()).toBe(false);
  }
);

it("storage that opens is not refused", async () => {
  open.mockResolvedValue({});
  expect(await answer()).toBe(false);
});

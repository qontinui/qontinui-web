import { describe, expect, it, vi } from "vitest";
import { createKeptReads } from "./useKeptReads";

describe("createKeptReads", () => {
  it("asks once for a key, and again after five minutes", async () => {
    let now = 0;
    const { keep, forget } = createKeptReads(() => now);
    const read = vi.fn(async () => "a");
    await keep("s1", read);
    await keep("s1", read);
    expect(read).toHaveBeenCalledTimes(1);
    await keep("s2", read);
    expect(read).toHaveBeenCalledTimes(2);
    now = 5 * 60_000;
    await keep("s1", read);
    expect(read).toHaveBeenCalledTimes(3);
    forget();
    await keep("s1", read);
    expect(read).toHaveBeenCalledTimes(4);
  });

  it("does not keep a failure", async () => {
    const { keep } = createKeptReads();
    await expect(
      keep("s1", () => Promise.reject(new Error("504")))
    ).rejects.toThrow();
    await expect(keep("s1", async () => "a")).resolves.toBe("a");
  });
});

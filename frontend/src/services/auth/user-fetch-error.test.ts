import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { authService } from "@/services/service-factory";
import { retryAfterMs, UserFetchError } from "./user-fetch-error";

describe("retryAfterMs", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-29T12:00:00Z"));
  });
  afterEach(() => vi.useRealTimers());

  it.each([
    [null, 0],
    ["10", 10_000],
    ["0", 0],
    ["86400", 30_000],
    ["Tue, 29 Dec 2026 12:00:05 GMT", 5_000],
    ["Tue, 29 Dec 2026 11:00:00 GMT", 0],
    ["soon", 0],
  ])("reads %s as %d ms", (header, ms) => {
    expect(retryAfterMs(header)).toBe(ms);
  });
});

describe("AuthService.getCurrentUser", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("throws the status and the Retry-After of a refused answer", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValue(
          new Response("down", {
            status: 503,
            headers: { "Retry-After": "10" },
          })
        )
    );
    const error = await authService.getCurrentUser().catch((e) => e);
    expect(error).toBeInstanceOf(UserFetchError);
    expect(error).toMatchObject({
      status: 503,
      retryAfterMs: 10_000,
      isRefusal: false,
    });
  });
});

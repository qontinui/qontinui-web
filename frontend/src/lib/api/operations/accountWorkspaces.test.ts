/**
 * The choice is sent once through the REAL `HttpClient`: a 429 or a 5xx is not
 * re-issued, and a 401 on a stale token is refreshed and replayed exactly once.
 * The section's own tests replace `httpClient`, so they cannot see this.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { TokenManager } from "@/services/auth/token-manager";

const ID = "7d1e5b8a-3c2f-4a6e-9b0d-1f2e3a4b5c6d";
const WRITTEN = {
  tenant_id: ID,
  state: "live",
  unbound_device_ids: [],
  still_home_device_ids: [],
};

const token = vi.hoisted(() => ({ value: "stale", expired: false }));
const client = vi.hoisted(() => ({ current: null as unknown }));
vi.mock("@/services/service-factory", () => ({
  get httpClient() {
    return client.current;
  },
}));

import { HttpClient } from "@/services/http-client";
import { setAccountWorkspaceUse } from "./accountWorkspaces";

const tokenManager = {
  getAccessToken: () => token.value,
  getRefreshToken: () => "refresh",
  getAccessTokenExpiry: () => Date.now() + (token.expired ? -1 : 3_600_000),
  isAccessTokenExpired: () => token.expired,
  isAccessTokenExpiringSoon: () => false,
  isAuthenticated: () => true,
  clearTokens: () => {},
} as unknown as TokenManager;

/** Answer from `answers` in order, the last repeating; record each bearer. */
function scriptNetwork(...answers: [number, unknown][]) {
  const bearers: (string | undefined)[] = [];
  vi.stubGlobal(
    "fetch",
    vi.fn(async (_url: string, init?: RequestInit) => {
      const [status, body] =
        answers[Math.min(bearers.length, answers.length - 1)]!;
      bearers.push((init?.headers as Record<string, string>).Authorization);
      return new Response(JSON.stringify(body), { status });
    })
  );
  return bearers;
}

describe("setAccountWorkspaceUse", () => {
  beforeEach(() => {
    token.value = "stale";
    token.expired = false;
    client.current = new HttpClient(tokenManager);
    vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.useFakeTimers();
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  it.each([429, 503])("a %i is never re-sent", async (status) => {
    const sent = scriptNetwork([status, { error: "busy" }]);
    const outcome = Promise.allSettled([setAccountWorkspaceUse(ID, false)]);
    await vi.advanceTimersByTimeAsync(60_000);
    expect((await outcome)[0]!.status).toBe("rejected");
    expect(sent).toHaveLength(1);
  });

  it("an expired sign-in is renewed and the choice sent once more", async () => {
    token.expired = true;
    const http = client.current as HttpClient;
    vi.spyOn(
      http as unknown as { attemptRefresh: () => Promise<string> },
      "attemptRefresh"
    ).mockImplementation(async () => {
      token.value = "fresh";
      token.expired = false;
      return "refreshed";
    });
    const sent = scriptNetwork([401, { error: "expired" }], [200, WRITTEN]);
    await expect(setAccountWorkspaceUse(ID, true)).resolves.toMatchObject({
      state: "live",
    });
    expect(sent).toEqual(["Bearer stale", "Bearer fresh"]);
  });
});

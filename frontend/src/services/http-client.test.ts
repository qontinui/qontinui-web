/**
 * HttpClient auth-rejection halt tests.
 *
 * Locks the central fix for the dashboard polling retry-storm: when a poll
 * gets a 401/403 with an expired/absent bearer, the client fires the
 * session-expired path exactly once (which redirects to /login and unmounts
 * the polling dashboards) instead of returning the response so each polling
 * loop keeps hammering the endpoint every tick.
 *
 * A 401/403 with a *still-valid* token is a feature/permission/upstream
 * error and must NOT be treated as session expiry.
 */

import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import {
  HttpClient,
  isRetryableStatus,
  REQUEST_TIMEOUT_MESSAGE,
  type HttpOptions,
} from "./http-client";
import { httpBodyOf, httpStatusOf } from "@/components/admin/coord/httpStatus";
import { HttpError, wasAlreadyRepeated } from "@/lib/errors/http-error";
import { csrfService } from "./csrf-service";
import type { TokenManager } from "./auth/token-manager";
import {
  TokenRefreshService,
  type RefreshOutcome,
} from "./auth/token-refresh-service";

interface FakeTokenManager {
  getAccessToken: ReturnType<typeof vi.fn>;
  getRefreshToken: ReturnType<typeof vi.fn>;
  getAccessTokenExpiry: ReturnType<typeof vi.fn>;
  isAccessTokenExpired: ReturnType<typeof vi.fn>;
  isAccessTokenExpiringSoon: ReturnType<typeof vi.fn>;
  isAuthenticated: ReturnType<typeof vi.fn>;
  clearTokens: ReturnType<typeof vi.fn>;
}

function makeTokenManager(
  overrides: Partial<Record<keyof FakeTokenManager, unknown>> = {}
): FakeTokenManager {
  return {
    getAccessToken: vi.fn(() => "tok"),
    getRefreshToken: vi.fn(() => "refresh"),
    // Default: an hour of life left, so the staleness predicate's "past `exp`"
    // clause is false unless a test says otherwise.
    getAccessTokenExpiry: vi.fn(() => Date.now() + 60 * 60 * 1000),
    isAccessTokenExpired: vi.fn(() => false),
    isAccessTokenExpiringSoon: vi.fn(() => false),
    isAuthenticated: vi.fn(() => true),
    clearTokens: vi.fn(),
    ...(overrides as object),
  } as FakeTokenManager;
}

function mockFetchOnce(status: number): void {
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async () =>
        new Response(JSON.stringify({}), {
          status,
          headers: { "Content-Type": "application/json" },
        })
    )
  );
}

/**
 * Count `session-expired` window events fired while `run` executes.
 *
 * The `onExpired` handler spy alone is not enough: the stub never dispatches
 * the window event, so an assertion that it was NOT called passes even if the
 * teardown were dropped entirely. Pairing every negative with a positive on the
 * REAL event is what makes those assertions load-bearing.
 */
async function countSessionExpired(run: () => Promise<void>): Promise<number> {
  let count = 0;
  const listener = () => {
    count++;
  };
  window.addEventListener("session-expired", listener);
  try {
    await run();
  } finally {
    window.removeEventListener("session-expired", listener);
  }
  return count;
}

describe("HttpClient noRetryStatuses", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  function countedFetch(status: number): { calls: () => number } {
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        return new Response(JSON.stringify({}), {
          status,
          headers: { "Content-Type": "application/json" },
        });
      })
    );
    return { calls: () => calls };
  }

  it("retries a 5xx by default", async () => {
    // The baseline the opt-out is measured against. MEASURED, not assumed:
    // `executeRequestWithRetry` makes the first request itself and THEN hands
    // a fresh `requestFn` to `executeWithRetry`, which runs it once more
    // before its own attempt counter applies — so `maxRetries: 3` costs FIVE
    // requests, not the four a reading of the config alone suggests. The
    // backoff between them is 1s + 2s + 4s (7s): the chain stops once the
    // attempt counter passes `maxRetries`, so a fourth wait never happens.
    const counter = countedFetch(503);
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );

    vi.useFakeTimers();
    const pending = client.fetch("https://api.test/api/v1/operations/x");
    await vi.advanceTimersByTimeAsync(30_000);
    const res = await pending;

    expect(res.status).toBe(503);
    expect(counter.calls()).toBe(5);
  });

  it("makes exactly one request for an opted-out status", async () => {
    // Coord's `503 schema_migration_pending` is deliberate and persistent for
    // the whole pre-migration window, so retrying it only multiplies the
    // request count and the time to first paint.
    const counter = countedFetch(503);
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );

    const res = await client.fetch("https://api.test/api/v1/operations/x", {
      noRetryStatuses: [503],
    });

    expect(res.status).toBe(503);
    expect(counter.calls()).toBe(1);
  });

  it("still retries OTHER 5xx on a request that opts 503 out", async () => {
    const counter = countedFetch(500);
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );

    vi.useFakeTimers();
    const pending = client.fetch("https://api.test/api/v1/operations/x", {
      noRetryStatuses: [503],
    });
    await vi.advanceTimersByTimeAsync(30_000);
    const res = await pending;

    expect(res.status).toBe(500);
    expect(counter.calls()).toBe(5);
  });

  it("does not leak the opt-out to other callers of the same client", async () => {
    // The reason this is an ARGUMENT rather than a `maxRetries` override:
    // `maxRetries` reassigns the client's SHARED retryStrategy, so using it
    // here would silently disable retries app-wide.
    const counter = countedFetch(503);
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );

    await client.fetch("https://api.test/a", { noRetryStatuses: [503] });
    expect(counter.calls()).toBe(1);

    vi.useFakeTimers();
    const pending = client.fetch("https://api.test/b");
    await vi.advanceTimersByTimeAsync(30_000);
    await pending;

    expect(counter.calls()).toBe(6); // 1 opted-out + 5 for the normal call
  });
});

/**
 * Method-aware retry (plan `2026-09-01-httpclient-retries-post-by-default`).
 *
 * Idempotent methods keep the original policy (429 + every 5xx retry).
 * POST/PATCH retry a 429 only, unless the request declares `idempotent:
 * true`; `noRetryStatuses` always narrows. The same predicate is applied
 * INSIDE the retry chain, so a 429 cannot be a side door into retrying a 5xx.
 *
 * Fake-clock sizing: a 5xx chain needs 7s (1s + 2s + 4s); a 429 chain waits
 * the `Retry-After` value per retry, so every 429 here sends `Retry-After: 1`
 * — without it the default is 60s per retry and the test times out instead of
 * failing on a count.
 */
describe("HttpClient method-aware retry", () => {
  const FIVE_XX_CHAIN_MS = 30_000;

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  interface ScriptedResponse {
    status: number;
    headers?: Record<string, string>;
  }

  /**
   * Answer each call from `script` in order; the last entry repeats forever.
   * Records the `RequestInit` of every call so headers can be asserted.
   */
  function scriptedFetch(script: ScriptedResponse[]): {
    calls: () => number;
    inits: RequestInit[];
  } {
    const inits: RequestInit[] = [];
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        const step = script[Math.min(inits.length, script.length - 1)]!;
        inits.push(init ?? {});
        return new Response(JSON.stringify({}), {
          status: step.status,
          headers: { "Content-Type": "application/json", ...step.headers },
        });
      })
    );
    return { calls: () => inits.length, inits };
  }

  function makeClient(): HttpClient {
    return new HttpClient(makeTokenManager() as unknown as TokenManager);
  }

  /** Run one request under fake timers, advancing far past any 5xx chain. */
  async function run(
    client: HttpClient,
    url: string,
    options: HttpOptions
  ): Promise<Response> {
    vi.useFakeTimers();
    const pending = client.fetch(url, options);
    await vi.advanceTimersByTimeAsync(FIVE_XX_CHAIN_MS);
    return pending;
  }

  function methodRuleWarns(): number {
    return (console.warn as ReturnType<typeof vi.fn>).mock.calls.filter(
      (args: unknown[]) =>
        typeof args[0] === "string" &&
        args[0].includes("not retried because the method is non-idempotent")
    ).length;
  }

  it("V1: POST -> 500 makes exactly one request, and warns once", async () => {
    const counter = scriptedFetch([{ status: 500 }]);
    const res = await run(makeClient(), "https://api.test/things", {
      method: "POST",
      body: "{}",
    });

    expect(res.status).toBe(500);
    expect(counter.calls()).toBe(1);
    expect(methodRuleWarns()).toBe(1);
    expect(console.warn).toHaveBeenCalledWith(
      expect.stringContaining(
        "[HttpClient] POST https://api.test/things answered 500"
      )
    );
  });

  it("V2: GET, PUT and DELETE -> 500 still retry (5 requests each)", async () => {
    for (const method of ["GET", "PUT", "DELETE"]) {
      vi.unstubAllGlobals();
      vi.useRealTimers();
      const counter = scriptedFetch([{ status: 500 }]);
      const res = await run(makeClient(), "https://api.test/things", {
        method,
      });

      expect(res.status, method).toBe(500);
      expect(counter.calls(), method).toBe(5);
    }
    expect(methodRuleWarns()).toBe(0);
  });

  it("V3: POST + idempotent: true -> 500 retries", async () => {
    const counter = scriptedFetch([{ status: 500 }]);
    const res = await run(makeClient(), "https://api.test/search", {
      method: "POST",
      body: "{}",
      idempotent: true,
    });

    expect(res.status).toBe(500);
    expect(counter.calls()).toBe(5);
    expect(methodRuleWarns()).toBe(0);
  });

  it("V4: POST -> 429 retries for a non-idempotent method", async () => {
    const counter = scriptedFetch([
      { status: 429, headers: { "Retry-After": "1" } },
    ]);
    const res = await run(makeClient(), "https://api.test/things", {
      method: "POST",
      body: "{}",
    });

    expect(res.status).toBe(429);
    expect(counter.calls()).toBe(5);
  });

  it("V5: POST -> 429 -> 500 does NOT retry the 500 inside the chain", async () => {
    // The in-chain predicate: the 429 legitimately enters the chain, and the
    // next response is a 500. Without the predicate inside `executeWithRetry`
    // that 500 is judged by status alone and retried three more times.
    const counter = scriptedFetch([
      { status: 429, headers: { "Retry-After": "1" } },
      { status: 500 },
    ]);
    const res = await run(makeClient(), "https://api.test/things", {
      method: "POST",
      body: "{}",
    });

    expect(res.status).toBe(500);
    expect(counter.calls()).toBe(2);
    expect(methodRuleWarns()).toBe(1);
  });

  it("V6: PATCH -> 500 makes one request", async () => {
    const counter = scriptedFetch([{ status: 500 }]);
    const res = await run(makeClient(), "https://api.test/things/1", {
      method: "PATCH",
      body: "{}",
    });

    expect(res.status).toBe(500);
    expect(counter.calls()).toBe(1);
  });

  it("V6/V10: a lowercase `patch` is treated as PATCH (one request)", async () => {
    const counter = scriptedFetch([{ status: 500 }]);
    const res = await run(makeClient(), "https://api.test/things/1", {
      method: "patch",
      body: "{}",
    });

    expect(res.status).toBe(500);
    expect(counter.calls()).toBe(1);
  });

  it("V10: a lowercase `patch` still gets the X-CSRF-Token header", async () => {
    // The CSRF check is a case-sensitive membership test on the method; it
    // inherits the normalization `fetch()` does once at the top.
    vi.spyOn(csrfService, "getToken").mockReturnValue("csrf-tok");
    const counter = scriptedFetch([{ status: 200 }]);

    await run(makeClient(), "https://api.test/things/1", {
      method: "patch",
      body: "{}",
    });

    expect(counter.calls()).toBe(1);
    const headers = counter.inits[0]!.headers as Record<string, string>;
    expect(headers["X-CSRF-Token"]).toBe("csrf-tok");
    expect(counter.inits[0]!.method).toBe("PATCH");
  });

  it("V8: idempotent: true + noRetryStatuses narrows — 503 once, 502 retries", async () => {
    const client = makeClient();

    const opted = scriptedFetch([{ status: 503 }]);
    const res503 = await run(client, "https://api.test/search", {
      method: "POST",
      body: "{}",
      idempotent: true,
      noRetryStatuses: [503],
    });
    expect(res503.status).toBe(503);
    expect(opted.calls()).toBe(1);
    // A `noRetryStatuses` suppression is the caller's choice: no warn.
    expect(methodRuleWarns()).toBe(0);

    vi.unstubAllGlobals();
    vi.useRealTimers();
    const other = scriptedFetch([{ status: 502 }]);
    const res502 = await run(client, "https://api.test/search", {
      method: "POST",
      body: "{}",
      idempotent: true,
      noRetryStatuses: [503],
    });
    expect(res502.status).toBe(502);
    expect(other.calls()).toBe(5);
  });
});

describe("HttpClient maxRetries is per-request", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  it("V7: maxRetries: 0 on one call does not zero retries for the next default call", async () => {
    // Four production callers pass `maxRetries: 0`; before this fix the
    // option REPLACED the client's shared strategy, so every later request on
    // the singleton — GETs included — silently ran with zero retries.
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls += 1;
        return new Response(JSON.stringify({}), {
          status: 503,
          headers: { "Content-Type": "application/json" },
        });
      })
    );
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );

    const first = await client.fetch("https://api.test/a", { maxRetries: 0 });
    expect(first.status).toBe(503);
    expect(calls).toBe(1);

    vi.useFakeTimers();
    const pending = client.fetch("https://api.test/b");
    await vi.advanceTimersByTimeAsync(30_000);
    const second = await pending;

    expect(second.status).toBe(503);
    expect(calls).toBe(6); // 1 unretried + 5 for the default call
  });
});

describe("isRetryableStatus", () => {
  const IDEMPOTENT = ["GET", "HEAD", "PUT", "DELETE", "OPTIONS"];
  const NON_IDEMPOTENT = ["POST", "PATCH"];

  it("retries 429 for every method", () => {
    for (const method of [...IDEMPOTENT, ...NON_IDEMPOTENT]) {
      expect(isRetryableStatus({ status: 429, method }), method).toBe(true);
    }
  });

  it("retries every 5xx on idempotent methods", () => {
    for (const method of IDEMPOTENT) {
      for (const status of [500, 502, 503, 504, 507, 520]) {
        expect(
          isRetryableStatus({ status, method }),
          `${method} ${status}`
        ).toBe(true);
      }
    }
  });

  it("does not retry a 5xx on POST/PATCH without idempotent: true", () => {
    for (const method of NON_IDEMPOTENT) {
      for (const status of [500, 502, 503, 504, 507, 520]) {
        expect(
          isRetryableStatus({ status, method }),
          `${method} ${status}`
        ).toBe(false);
        expect(
          isRetryableStatus({ status, method, idempotent: false }),
          `${method} ${status} idempotent:false`
        ).toBe(false);
      }
    }
  });

  it("idempotent: true widens the 5xx arm for POST/PATCH", () => {
    for (const method of NON_IDEMPOTENT) {
      for (const status of [500, 502, 503, 504, 507, 520]) {
        expect(
          isRetryableStatus({ status, method, idempotent: true }),
          `${method} ${status}`
        ).toBe(true);
      }
    }
  });

  it("noRetryStatuses always narrows, winning over both idempotent and the method", () => {
    expect(
      isRetryableStatus({
        status: 503,
        method: "POST",
        idempotent: true,
        noRetryStatuses: [503],
      })
    ).toBe(false);
    expect(
      isRetryableStatus({
        status: 502,
        method: "POST",
        idempotent: true,
        noRetryStatuses: [503],
      })
    ).toBe(true);
    expect(
      isRetryableStatus({ status: 503, method: "GET", noRetryStatuses: [503] })
    ).toBe(false);
    expect(
      isRetryableStatus({ status: 429, method: "GET", noRetryStatuses: [429] })
    ).toBe(false);
    expect(
      isRetryableStatus({ status: 429, method: "POST", noRetryStatuses: [429] })
    ).toBe(false);
  });

  it("never retries a non-429 status below 500", () => {
    for (const method of [...IDEMPOTENT, ...NON_IDEMPOTENT]) {
      for (const status of [200, 204, 400, 401, 403, 404, 409, 422]) {
        expect(
          isRetryableStatus({ status, method, idempotent: true }),
          `${method} ${status}`
        ).toBe(false);
      }
    }
  });

  it("compares the method case-insensitively and defaults an empty method to GET", () => {
    expect(isRetryableStatus({ status: 500, method: "get" })).toBe(true);
    expect(isRetryableStatus({ status: 500, method: "post" })).toBe(false);
    expect(isRetryableStatus({ status: 500, method: "patch" })).toBe(false);
    expect(isRetryableStatus({ status: 500, method: "" })).toBe(true);
  });
});

describe("HttpClient auth-rejection halt", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  it("fires session-expired once on a 403 with an expired token", async () => {
    mockFetchOnce(403);
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const client = new HttpClient(tm as unknown as TokenManager);
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const r1 = await client.fetch(
      "https://api.test/api/v1/operations/device-status"
    );
    expect(r1.status).toBe(403);
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(tm.clearTokens).toHaveBeenCalled();

    // A second poll that also 403s must NOT re-fire the handler (debounced).
    const r2 = await client.fetch(
      "https://api.test/api/v1/operations/merge/queue"
    );
    expect(r2.status).toBe(403);
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it("does NOT fire session-expired for a fully-anonymous visitor (no tokens, no marker)", async () => {
    // An anonymous visitor on a public page (e.g. /login, /auth/callback)
    // never had a session: no access token, no refresh token, and no
    // is_authenticated marker. The 401/403 such public-page calls produce by
    // design must be returned plainly, not treated as session expiry.
    mockFetchOnce(403);
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => null),
      getRefreshToken: vi.fn(() => null),
      isAccessTokenExpired: vi.fn(() => true),
      isAuthenticated: vi.fn(() => false),
    });
    const client = new HttpClient(tm as unknown as TokenManager);
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const r = await client.fetch("https://api.test/api/v1/operations/fleet");
    expect(r.status).toBe(403);
    expect(onExpired).not.toHaveBeenCalled();
    expect(tm.clearTokens).not.toHaveBeenCalled();
  });

  it("fires session-expired on a 403 with an expired access token (marker present) — #491 storm fix intact", async () => {
    mockFetchOnce(403);
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      getRefreshToken: vi.fn(() => null),
      isAccessTokenExpired: vi.fn(() => true),
      isAuthenticated: vi.fn(() => true),
    });
    const client = new HttpClient(tm as unknown as TokenManager);
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    await client.fetch("https://api.test/api/v1/operations/fleet");
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(tm.clearTokens).toHaveBeenCalled();
  });

  it("fires session-expired on a 403 with a refresh token only (access wiped)", async () => {
    mockFetchOnce(403);
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => null),
      getRefreshToken: vi.fn(() => "refresh"),
      isAccessTokenExpired: vi.fn(() => true),
      isAuthenticated: vi.fn(() => false),
    });
    const client = new HttpClient(tm as unknown as TokenManager);
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    await client.fetch("https://api.test/api/v1/operations/fleet");
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it("fires session-expired on a 403 with the is_authenticated marker only (tokens wiped post-restart)", async () => {
    // Browser-restart on the cookie/non-remote path: both tokens live in
    // tab-scoped sessionStorage and are wiped on close, but the
    // is_authenticated marker (localStorage) survives — so this is a real
    // expired session, not anonymous. The marker is the load-bearing clause.
    mockFetchOnce(403);
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => null),
      getRefreshToken: vi.fn(() => null),
      isAccessTokenExpired: vi.fn(() => true),
      isAuthenticated: vi.fn(() => true),
    });
    const client = new HttpClient(tm as unknown as TokenManager);
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    await client.fetch("https://api.test/api/v1/operations/fleet");
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  it("does NOT enter the 401-refresh branch for an anonymous visitor (no 'attempting token refresh' warn)", async () => {
    mockFetchOnce(401);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => null),
      getRefreshToken: vi.fn(() => null),
      isAccessTokenExpired: vi.fn(() => true),
      isAccessTokenExpiringSoon: vi.fn(() => true),
      isAuthenticated: vi.fn(() => false),
    });
    const client = new HttpClient(tm as unknown as TokenManager);
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const r = await client.fetch("https://api.test/api/v1/operations/fleet");
    expect(r.status).toBe(401);
    expect(onExpired).not.toHaveBeenCalled();
    expect(
      warnSpy.mock.calls.some((args) =>
        String(args[0]).includes("attempting token refresh")
      )
    ).toBe(false);
  });

  it("does NOT fire session-expired on a 403 with a still-valid token (feature/permission denial)", async () => {
    mockFetchOnce(403);
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "valid"),
      isAccessTokenExpired: vi.fn(() => false),
    });
    const client = new HttpClient(tm as unknown as TokenManager);
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const r = await client.fetch(
      "https://api.test/api/v1/operations/device-status"
    );
    expect(r.status).toBe(403);
    expect(onExpired).not.toHaveBeenCalled();
    expect(tm.clearTokens).not.toHaveBeenCalled();
  });

  it("does NOT fire session-expired on a 401 with a still-valid token", async () => {
    mockFetchOnce(401);
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "valid"),
      isAccessTokenExpired: vi.fn(() => false),
      isAccessTokenExpiringSoon: vi.fn(() => false),
    });
    const client = new HttpClient(tm as unknown as TokenManager);
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const r = await client.fetch(
      "https://api.test/api/v1/operations/device-status"
    );
    expect(r.status).toBe(401);
    expect(onExpired).not.toHaveBeenCalled();
  });

  it("does not fire for skipAuth requests", async () => {
    mockFetchOnce(403);
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => null),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const client = new HttpClient(tm as unknown as TokenManager);
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    await client.fetch("https://api.test/public", { skipAuth: true });
    expect(onExpired).not.toHaveBeenCalled();
  });
});

describe("HttpClient X-Qontinui-Active-Tenant forwarding", () => {
  const ACTIVE_TENANT_STORAGE_KEY = "qontinui.active_tenant_id";
  const TENANT = "11111111-2222-3333-4444-555555555555";

  /** Stub fetch to capture the outgoing headers of the first call. */
  function captureFetchHeaders(): { current: Record<string, string> } {
    const captured = { current: {} as Record<string, string> };
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        captured.current = (init?.headers as Record<string, string>) ?? {};
        return new Response(JSON.stringify({}), {
          status: 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );
    return captured;
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    localStorage.clear();
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    localStorage.clear();
  });

  // Every coord-proxy prefix the dashboard talks to must carry the selection.
  const SCOPED_URLS = [
    "https://api.test/api/v1/operations/fleet",
    "https://api.test/api/v1/admin-dev/overview",
    "https://api.test/api/v1/admin/agent-sessions",
    "https://api.test/api/v1/admin/sessions/census",
    "https://api.test/api/v1/admin/coord/overlord/labels",
    // Project Overview. Every `overview.*` row is keyed on the active tenant
    // and the backend resolves it from this header ALONE, so a missing entry
    // here silently serves (and writes) the operator's home project under
    // another project's name.
    "https://api.test/api/v1/overview/estimates",
    "https://api.test/api/v1/overview/settings",
    // Runner targeting: each forwards to coord's device resolver, which
    // scopes candidates to the active tenant.
    "https://api.test/api/v1/devices/resolve",
    "https://api.test/api/v1/dispatch/fresh-host?app_id=web&strategy=best_effort",
    // Regression Tests: condition groups live in one project, so a missing
    // entry shows (and edits) the home project's groups under another name.
    "https://api.test/api/v1/conditions/groups",
    // Listed in ACTIVE_TENANT_URL_PREFIXES long before they were tested here.
    "https://api.test/api/v1/helper-tasks",
    "https://api.test/api/v1/devices/pair-codes",
    "https://api.test/api/v1/agent-registry",
    "https://api.test/api/v1/spawn-launch-settings",
    "https://api.test/api/v1/spawn-launch-settings/post_merge",
    // Found by the backend drift guard
    // (backend/tests/test_active_tenant_prefix_drift_guard.py): each resolves
    // the caller's tenant, so a missing entry serves the home project.
    "https://api.test/api/v1/admin/prompt-injections?limit=50",
    "https://api.test/api/v1/digital-twin/subspaces",
    "https://api.test/api/v1/memory/records",
    // The image store: rows and object keys are the active tenant's.
    "https://api.test/api/v1/image-assets",
    "https://api.test/api/v1/image-assets/slot-candidates?repo=qontinui-web&slot_id=home.hero",
    `https://api.test/api/v1/image-assets/${"a".repeat(64)}`,
    // The taste inbox: its queue and labels are the active tenant's.
    "https://api.test/api/v1/taste/inbox?limit=5",
    "https://api.test/api/v1/taste/pairs/00000000-0000-0000-0000-000000000001/label",
    // The design reference library: its corpus and judgements are the active tenant's.
    "https://api.test/api/v1/design-refs/sites?limit=5",
    "https://api.test/api/v1/design-refs/principles/00000000-0000-0000-0000-000000000001/approve",
    "https://api.test/api/v1/plan-library/candidates",
    "https://api.test/api/v1/session-repository/unfinished",
    // Test-host designation writes: coord binding-checks the device against
    // the selected project, so the selection decides where it lands (or the
    // 409 that names the project it is not bound to).
    "https://api.test/api/v1/fleet/test-targets/dev-1/web",
    "https://api.test/api/v1/build-records/products",
    "https://api.test/api/v1/build-records/my-product/publish",
    // The presentation scope: its row is the selected project's, so a missing
    // entry would redact a presentation of one project by another's lists.
    "https://api.test/api/v1/presentation/scope",
    // The CI-node switch: its role read is the selected project's roster, so
    // a missing entry would read a multi-tenant operator's home roster.
    "https://api.test/api/v1/devenv/machines/00000000-0000-0000-0000-000000000001/ci-node",
  ];

  for (const url of SCOPED_URLS) {
    it(`attaches the active-tenant header on ${url}`, async () => {
      localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, TENANT);
      const captured = captureFetchHeaders();
      const client = new HttpClient(
        makeTokenManager() as unknown as TokenManager
      );
      await client.fetch(url);
      expect(captured.current["X-Qontinui-Active-Tenant"]).toBe(TENANT);
    });
  }

  it("omits the header when no tenant is selected", async () => {
    const captured = captureFetchHeaders();
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    await client.fetch("https://api.test/api/v1/operations/fleet");
    expect(captured.current["X-Qontinui-Active-Tenant"]).toBeUndefined();
  });

  it("does NOT attach the header on unrelated (non-proxy) URLs", async () => {
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, TENANT);
    const captured = captureFetchHeaders();
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    await client.fetch("https://api.test/api/v1/projects");
    expect(captured.current["X-Qontinui-Active-Tenant"]).toBeUndefined();
  });

  it.each([
    "https://api.test/api/v1/workflows/0b6c1f1e-1111-4111-8111-111111111111",
    "https://api.test/api/v1/devices/abc",
    // The unauthenticated build-record page resolves no tenant; the
    // `/api/v1/build-records/` prefix must not reach it.
    "https://api.test/api/v1/public/build-records/my-product",
  ])("does NOT attach the header on unscoped reads: %s", async (url) => {
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, TENANT);
    const captured = captureFetchHeaders();
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    await client.fetch(url);
    expect(captured.current["X-Qontinui-Active-Tenant"]).toBeUndefined();
  });

  // The narrow-prefix choices: siblings of a scoped family that ignore the
  // tenant must stay header-free (see the drift guard's _EXCLUSIONS).
  it.each([
    // `/fleet/test-targets` is scoped; its `/fleet` siblings are not.
    "https://api.test/api/v1/fleet/apps",
    "https://api.test/api/v1/users/me/preferences",
    "https://api.test/api/v1/auth/users/me",
    "https://api.test/api/v1/devices/abc/dispatch",
    "https://api.test/api/v1/devenv/environments/e1/canonical",
  ])(
    "does NOT attach the header on a header-free or excluded route: %s",
    async (url) => {
      localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, TENANT);
      const captured = captureFetchHeaders();
      const client = new HttpClient(
        makeTokenManager() as unknown as TokenManager
      );
      await client.fetch(url);
      expect(captured.current["X-Qontinui-Active-Tenant"]).toBeUndefined();
    }
  );

  it("does NOT attach the header on /constraints/ (runner proxy, not coord)", async () => {
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, TENANT);
    const captured = captureFetchHeaders();
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    await client.fetch("https://api.test/api/v1/constraints/active");
    expect(captured.current["X-Qontinui-Active-Tenant"]).toBeUndefined();
  });

  it("does NOT attach the header on skipAuth requests", async () => {
    localStorage.setItem(ACTIVE_TENANT_STORAGE_KEY, TENANT);
    const captured = captureFetchHeaders();
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    await client.fetch("https://api.test/api/v1/operations/fleet", {
      skipAuth: true,
    });
    expect(captured.current["X-Qontinui-Active-Tenant"]).toBeUndefined();
  });
});

/**
 * The reactive half of the silent-refresh fix: a 401 on a spent bearer must
 * delegate to the shared TokenRefreshService and, when it succeeds, replay the
 * request — instead of tearing the session down and bouncing to /login.
 */
describe("HttpClient reactive refresh on 401", () => {
  /** Stub fetch: 401 for the first call, 200 for every one after. */
  function mockUnauthorizedThenOk(): ReturnType<typeof vi.fn> {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls++;
      return new Response(JSON.stringify({}), {
        status: calls === 1 ? 401 : 200,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  /** Stub fetch: always 401 (a bearer the backend keeps rejecting). */
  function mockAlwaysUnauthorized(): ReturnType<typeof vi.fn> {
    const fetchMock = vi.fn(
      async () =>
        new Response(JSON.stringify({}), {
          status: 401,
          headers: { "Content-Type": "application/json" },
        })
    );
    vi.stubGlobal("fetch", fetchMock);
    return fetchMock;
  }

  /** A TokenRefreshService stand-in with a controllable outcome. */
  function makeRefreshService(outcome: RefreshOutcome) {
    return {
      refreshWithOutcome: vi.fn(async () => outcome),
      refreshAccessToken: vi.fn(async () => outcome === "refreshed"),
    };
  }

  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    // This block runs on real timers; restore explicitly so a fake-timer test
    // added here later cannot leak into the next one.
    vi.useRealTimers();
  });

  it("refreshes and replays the request when the bearer is expired", async () => {
    const fetchMock = mockUnauthorizedThenOk();
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const refreshService = makeRefreshService("refreshed");
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      refreshService as never
    );
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const r = await client.fetch("https://api.test/api/v1/operations/fleet");

    expect(refreshService.refreshWithOutcome).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2); // original + replay
    expect(r.status).toBe(200);
    expect(onExpired).not.toHaveBeenCalled();
  });

  // A replay rebuilds the request, including the tenant header. A caller that
  // named the tenant must keep it, or a write built for one project lands in
  // whichever project another tab selected while the token was refreshing.
  it("keeps a caller-named tenant on the replay when the selection moved", async () => {
    const STORAGE_KEY = "qontinui.active_tenant_id";
    localStorage.setItem(STORAGE_KEY, "selected-first");
    const sent: (string | undefined)[] = [];
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init?: RequestInit) => {
        calls++;
        sent.push(
          (init?.headers as Record<string, string>)["X-Qontinui-Active-Tenant"]
        );
        if (calls === 1) {
          localStorage.setItem(STORAGE_KEY, "selected-later");
          return new Response("", { status: 401 });
        }
        return new Response("{}", { status: 200 });
      })
    );
    const client = new HttpClient(
      makeTokenManager({
        getAccessToken: vi.fn(() => "expired"),
        isAccessTokenExpired: vi.fn(() => true),
      }) as unknown as TokenManager,
      undefined,
      makeRefreshService("refreshed") as never
    );

    try {
      const named = await client.fetch(
        "https://api.test/api/v1/operations/fleet",
        { headers: { "X-Qontinui-Active-Tenant": "the-page-project" } }
      );

      expect(named.status).toBe(200);
      expect(sent).toEqual(["the-page-project", "the-page-project"]);

      // Without one, the selection is still read per build, as before.
      localStorage.setItem(STORAGE_KEY, "selected-first");
      calls = 0;
      sent.length = 0;
      await client.fetch("https://api.test/api/v1/operations/fleet");
      expect(sent).toEqual(["selected-first", "selected-later"]);
    } finally {
      localStorage.removeItem(STORAGE_KEY);
    }
  });

  // The replay issued after a successful refresh is a response like any
  // other, so the request's retry policy must govern it too. It did not:
  // `replayAfterRefresh` returned `executeSingleRequest` straight to the
  // caller, so a request that happened to cross a token refresh silently lost
  // its whole retry budget. Measured before the fix: 2 requests, 503 returned
  // in 5ms, against 5 requests for the identical GET that did not 401 first.
  it("applies the retry policy to the replay after a refresh (GET, 503)", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls++;
      // 401 first (spent bearer), then a transient 503 for every replay.
      return new Response(JSON.stringify({}), {
        status: calls === 1 ? 401 : 503,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const refreshService = makeRefreshService("refreshed");
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      refreshService as never
    );

    // maxRetries: 1 keeps the wall clock at one 1s backoff. The door issues
    // the 401; the replay is the 503; the chain then costs two more.
    const r = await client.fetch("https://api.test/api/v1/thing", {
      maxRetries: 1,
    });

    expect(refreshService.refreshWithOutcome).toHaveBeenCalledTimes(1);
    expect(r.status).toBe(503);
    // 1 (401) + 1 (replay 503) + 2 (the chain the replay now enters).
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  // A 401 arriving INSIDE the chain reaches the dead-session backstop. The
  // chain re-issues through `executeSingleRequest`, which carries no auth
  // branch, and `isRetryable` is false for 401 — so before the fix this
  // returned a bare 401 with no teardown and no route back to re-auth, which
  // is the exact failure `replayAfterRefresh` was written to close.
  it("routes a 401 that arrives inside the retry chain to the auth backstop", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls++;
      // 401 (spent bearer) -> refresh -> 503 replay -> chain re-issue -> 401.
      const status = calls === 1 ? 401 : calls === 2 ? 503 : 401;
      return new Response(JSON.stringify({}), {
        status,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      makeRefreshService("refreshed") as never
    );
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const r = await client.fetch("https://api.test/api/v1/thing", {
      maxRetries: 1,
    });

    expect(r.status).toBe(401);
    expect(fetchMock).toHaveBeenCalledTimes(3);
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  // The method rule still governs the replay: a POST gains only the 429 arm,
  // never a 5xx re-issue, so routing the replay through the door cannot
  // reintroduce the duplication the whole change exists to prevent.
  it("does NOT retry a 5xx on the replay for a POST", async () => {
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls++;
      return new Response(JSON.stringify({}), {
        status: calls === 1 ? 401 : 503,
        headers: { "Content-Type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      makeRefreshService("refreshed") as never
    );

    const r = await client.fetch("https://api.test/api/v1/thing", {
      method: "POST",
    });

    expect(r.status).toBe(503);
    expect(fetchMock).toHaveBeenCalledTimes(2); // 401 + replay, no re-issue
  });

  it("refreshes inside the clock-skew window, where neither staleness predicate fires", async () => {
    // Past `exp` but within TokenValidator's 5-minute grace: isAccessTokenExpired()
    // is false and isAccessTokenExpiringSoon() needs time REMAINING, so without
    // the explicit past-`exp` clause this 401 was misread as a still-valid-token
    // feature error and never refreshed.
    const fetchMock = mockUnauthorizedThenOk();
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "just-lapsed"),
      getAccessTokenExpiry: vi.fn(() => Date.now() - 60 * 1000),
      isAccessTokenExpired: vi.fn(() => false),
      isAccessTokenExpiringSoon: vi.fn(() => false),
    });
    const refreshService = makeRefreshService("refreshed");
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      refreshService as never
    );

    const r = await client.fetch("https://api.test/api/v1/operations/fleet");

    expect(refreshService.refreshWithOutcome).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(r.status).toBe(200);
  });

  it("does not double-fire session-expiry when the refresh is rejected", async () => {
    // TokenRefreshService already cleared the tokens and dispatched
    // `session-expired`; HttpClient must not fan the same teardown out again.
    mockUnauthorizedThenOk();
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const refreshService = makeRefreshService("expired");
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      refreshService as never
    );
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const r = await client.fetch("https://api.test/api/v1/operations/fleet");

    expect(r.status).toBe(401);
    expect(onExpired).not.toHaveBeenCalled();

    // And a subsequent 401/403 poll stays debounced too.
    await client.fetch("https://api.test/api/v1/operations/merge/queue");
    expect(onExpired).not.toHaveBeenCalled();
  });

  it("does not refresh a 401 while the bearer is genuinely still valid", async () => {
    mockUnauthorizedThenOk();
    const tm = makeTokenManager({ getAccessToken: vi.fn(() => "valid") });
    const refreshService = makeRefreshService("refreshed");
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      refreshService as never
    );

    const r = await client.fetch("https://api.test/api/v1/operations/fleet");

    expect(refreshService.refreshWithOutcome).not.toHaveBeenCalled();
    expect(r.status).toBe(401);
  });

  /**
   * The paired POSITIVE for the "does not double-fire" assertion above: with a
   * REAL TokenRefreshService the teardown reaches the window exactly once. The
   * stub never dispatches the event, so on its own that negative assertion
   * would pass even if the teardown had been dropped entirely.
   */
  it("lets exactly ONE session-expired reach the window when the refresh grant is rejected", async () => {
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    // Real service: a 401'd request, then Cognito authoritatively rejecting the
    // refresh token, is the whole teardown path end to end.
    const refreshService = new TokenRefreshService(
      tm as unknown as TokenManager
    );
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      refreshService
    );
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        String(url).includes("/oauth2/token")
          ? new Response(
              JSON.stringify({
                error: "invalid_grant",
                error_description: "Refresh Token has been revoked",
              }),
              { status: 400, headers: { "Content-Type": "application/json" } }
            )
          : new Response(JSON.stringify({}), {
              status: 401,
              headers: { "Content-Type": "application/json" },
            })
      )
    );

    const events = await countSessionExpired(async () => {
      await client.fetch("https://api.test/api/v1/operations/fleet");
      // Three more polling ticks, all 401ing on the same dead session.
      await client.fetch("https://api.test/api/v1/operations/merge/queue");
      await client.fetch("https://api.test/api/v1/operations/fleet");
    });

    expect(events).toBe(1);
    // HttpClient defers to the service's dispatch rather than fanning its own
    // handler out on top of it.
    expect(onExpired).not.toHaveBeenCalled();
  });

  /**
   * C2 — `sessionExpiryHandled` used to be set for ANY falsy refresh result,
   * INCLUDING the `!isAuthenticated()` early return where nothing was cleared
   * and no `session-expired` was dispatched. The flag is never reset, so the
   * client dead-ended into "401ing forever, no teardown, no recovery" for the
   * life of the page — a regression against origin/main, where the equivalent
   * early return fell through to `maybeHandleAuthRejection`.
   */
  it("still tears down once when the refresh is SKIPPED because isAuthenticated() is false", async () => {
    mockAlwaysUnauthorized();
    const tm = makeTokenManager({
      // A session existed (a bearer is in hand) but the marker is gone, so no
      // refresh is attempted at all.
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
      isAuthenticated: vi.fn(() => false),
    });
    const refreshService = makeRefreshService("refreshed");
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      refreshService as never
    );
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const r = await client.fetch("https://api.test/api/v1/operations/fleet");

    expect(refreshService.refreshWithOutcome).not.toHaveBeenCalled();
    expect(r.status).toBe(401);
    // The teardown fires — the user is routed to re-auth instead of stranded.
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(tm.clearTokens).toHaveBeenCalledTimes(1);

    // ...and exactly once: later polling ticks stay debounced.
    await client.fetch("https://api.test/api/v1/operations/merge/queue");
    expect(onExpired).toHaveBeenCalledTimes(1);
  });

  /**
   * C1, reactive half — a transient token-endpoint failure must surface the 401
   * to the caller WITHOUT tearing a live session down.
   */
  it("surfaces the 401 and keeps the session when the refresh fails transiently", async () => {
    mockAlwaysUnauthorized();
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const refreshService = makeRefreshService("transient");
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      refreshService as never
    );
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    const events = await countSessionExpired(async () => {
      const r = await client.fetch("https://api.test/api/v1/operations/fleet");
      expect(r.status).toBe(401);
      // A later tick can still recover — nothing was latched shut.
      await client.fetch("https://api.test/api/v1/operations/merge/queue");
    });

    expect(events).toBe(0);
    expect(onExpired).not.toHaveBeenCalled();
    expect(tm.clearTokens).not.toHaveBeenCalled();
    expect(refreshService.refreshWithOutcome).toHaveBeenCalledTimes(2);
  });

  /**
   * M2 — the post-refresh replay returns straight to the caller, bypassing the
   * auth-rejection block. Without a bound, a freshly minted bearer the backend
   * keeps rejecting leaves every caller with a bare 401 forever.
   */
  it("tears down after two consecutive 401s on a freshly refreshed bearer", async () => {
    const fetchMock = mockAlwaysUnauthorized();
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const refreshService = makeRefreshService("refreshed");
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      refreshService as never
    );
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    // First round: original 401 -> refresh -> replay 401. One strike; a single
    // racing/late-propagating token is still forgiven.
    const r1 = await client.fetch("https://api.test/api/v1/operations/fleet");
    expect(r1.status).toBe(401);
    expect(onExpired).not.toHaveBeenCalled();

    // Second round: replay 401 again -> the session is declared dead.
    const r2 = await client.fetch(
      "https://api.test/api/v1/operations/merge/queue"
    );
    expect(r2.status).toBe(401);
    expect(onExpired).toHaveBeenCalledTimes(1);
    expect(tm.clearTokens).toHaveBeenCalled();
    expect(fetchMock).toHaveBeenCalledTimes(4); // 2 originals + 2 replays
  });

  it("resets the post-refresh counter when the replay succeeds", async () => {
    // A one-off 401 that the refresh genuinely fixes must not accumulate
    // toward the teardown bound.
    let calls = 0;
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => {
        calls++;
        // 401 on every original request, 200 on every replay.
        return new Response(JSON.stringify({}), {
          status: calls % 2 === 1 ? 401 : 200,
          headers: { "Content-Type": "application/json" },
        });
      })
    );
    const tm = makeTokenManager({
      getAccessToken: vi.fn(() => "expired"),
      isAccessTokenExpired: vi.fn(() => true),
    });
    const client = new HttpClient(
      tm as unknown as TokenManager,
      undefined,
      makeRefreshService("refreshed") as never
    );
    const onExpired = vi.fn();
    client.setSessionExpiredHandler(onExpired);

    for (let i = 0; i < 4; i++) {
      const r = await client.fetch("https://api.test/api/v1/operations/fleet");
      expect(r.status).toBe(200);
    }
    expect(onExpired).not.toHaveBeenCalled();
  });
});

/**
 * A caller `AbortSignal` (plan `2026-09-14-credential-posture-second-residuals`
 * Phase 5, W2). `fetch` used to spread `options` and then overwrite `signal`
 * with its own controller's, so a caller could abandon a stalled body but
 * never cancel it. The caller's signal is now linked into that controller,
 * and stays linked after the headers resolve.
 */
describe("HttpClient honours a caller AbortSignal", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  /**
   * A `fetch` stub that behaves like the platform's on abort: the request
   * signal erroring the body stream (after headers) or rejecting the fetch
   * (before them). It records the signal the client actually passed down.
   */
  function stallingBodyFetch(): { signal: () => AbortSignal | undefined } {
    let seen: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        const signal = init.signal ?? undefined;
        seen = signal;
        if (signal?.aborted) {
          throw new DOMException("The operation was aborted.", "AbortError");
        }
        const body = new ReadableStream<Uint8Array>({
          start(controller) {
            // Headers arrive; the body never does — until the signal aborts.
            signal?.addEventListener("abort", () =>
              controller.error(
                new DOMException("The operation was aborted.", "AbortError")
              )
            );
          },
        });
        return new Response(body, { status: 200 });
      })
    );
    return { signal: () => seen };
  }

  it("cancels the in-flight body read when the caller aborts after the headers", async () => {
    const stub = stallingBodyFetch();
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    const caller = new AbortController();

    const response = await client.fetch("https://api.test/api/v1/x", {
      signal: caller.signal,
    });
    expect(response.status).toBe(200);
    // The client ran the request on its own signal, not the caller's…
    expect(stub.signal()).toBeDefined();
    expect(stub.signal()).not.toBe(caller.signal);
    expect(stub.signal()?.aborted).toBe(false);

    const body = response.text();
    caller.abort();

    // …but the caller's abort reached it, so the body read is cancelled
    // rather than left holding its connection.
    expect(stub.signal()?.aborted).toBe(true);
    await expect(body).rejects.toThrow(/aborted/i);
  });

  it("aborts at once, and says so, for a signal that is already aborted", async () => {
    const stub = stallingBodyFetch();
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    const caller = new AbortController();
    caller.abort();

    const pending = client.fetch("https://api.test/api/v1/x", {
      signal: caller.signal,
      maxRetries: 0,
    });
    await expect(pending).rejects.toThrow(/aborted/i);
    // A caller's abort is not reported as the header timeout.
    await expect(pending).rejects.not.toThrow(/Request timeout/);
    expect(stub.signal()?.aborted).toBe(true);
  });

  it("keeps the header timeout for a caller signal that never aborts", async () => {
    let seen: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            seen = init.signal ?? undefined;
            seen?.addEventListener("abort", () =>
              reject(new DOMException("aborted", "AbortError"))
            );
          })
      )
    );
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    const caller = new AbortController();

    vi.useFakeTimers();
    const pending = client.fetch("https://api.test/api/v1/x", {
      signal: caller.signal,
      timeoutMs: 1_000,
    });
    const settled = expect(pending).rejects.toThrow(/Request timeout/);
    await vi.advanceTimersByTimeAsync(1_000);
    await settled;
    expect(seen?.aborted).toBe(true);
    expect(caller.signal.aborted).toBe(false);
  });

  it("aborts the header timeout with a TimeoutError reason, and still reads as a timeout", async () => {
    // Platform behaviour: an aborted fetch rejects with the signal's reason.
    // The typed reason is what lets the telemetry beacon tell a timeout (an
    // incident) from a caller or navigation abort (not one).
    let seen: AbortSignal | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(
        (_url: string, init: RequestInit) =>
          new Promise<Response>((_resolve, reject) => {
            seen = init.signal ?? undefined;
            seen?.addEventListener("abort", () => reject(seen?.reason));
          })
      )
    );
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );

    vi.useFakeTimers();
    const pending = client.fetch("https://api.test/api/v1/x", {
      timeoutMs: 1_000,
    });
    const settled = expect(pending).rejects.toThrow(REQUEST_TIMEOUT_MESSAGE);
    await vi.advanceTimersByTimeAsync(1_000);
    await settled;
    expect((seen?.reason as { name?: string } | undefined)?.name).toBe(
      "TimeoutError"
    );
  });
});

describe("HttpClient request bodies", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
  });

  function capturedHeaders(): { headers: () => Headers } {
    let seen: HeadersInit | undefined;
    vi.stubGlobal(
      "fetch",
      vi.fn(async (_url: string, init: RequestInit) => {
        seen = init.headers;
        return new Response("{}", { status: 200 });
      })
    );
    return { headers: () => new Headers(seen) };
  }

  it("leaves a FormData body's Content-Type to the browser", async () => {
    // A JSON default would replace the multipart boundary and the server
    // could not parse the upload at all.
    const stub = capturedHeaders();
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    const form = new FormData();
    form.append("file", new Blob(["x"]), "a.txt");
    await client.fetch("https://api.test/api/v1/x", {
      method: "POST",
      body: form,
      maxRetries: 0,
    });
    expect(stub.headers().has("content-type")).toBe(false);
    expect(stub.headers().get("authorization")).toBe("Bearer tok");
  });

  it("still defaults a JSON body to application/json", async () => {
    const stub = capturedHeaders();
    const client = new HttpClient(
      makeTokenManager() as unknown as TokenManager
    );
    await client.fetch("https://api.test/api/v1/x", {
      method: "POST",
      body: "{}",
      maxRetries: 0,
    });
    expect(stub.headers().get("content-type")).toBe("application/json");
  });
});

describe("HttpClient typed HTTP error", () => {
  beforeEach(() => {
    vi.restoreAllMocks();
    vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.useRealTimers();
  });

  const URL = "https://api.test/api/v1/things?x=1";
  const VERBS = {
    GET: (c: HttpClient, o?: HttpOptions) => c.get(URL, o),
    POST: (c: HttpClient, o?: HttpOptions) => c.post(URL, { a: 1 }, o),
    PUT: (c: HttpClient, o?: HttpOptions) => c.put(URL, { a: 1 }, o),
    PATCH: (c: HttpClient, o?: HttpOptions) => c.patch(URL, { a: 1 }, o),
    DELETE: (c: HttpClient, o?: HttpOptions) => c.delete(URL, o),
  } as const;
  const ALL_VERBS = Object.keys(VERBS) as (keyof typeof VERBS)[];

  const newClient = () =>
    new HttpClient(makeTokenManager() as unknown as TokenManager);

  /** Settle `request` under fake timers; what it rejected with. */
  async function rejectionOf(request: () => Promise<unknown>) {
    vi.useFakeTimers();
    const settled = request().then(
      () => {
        throw new Error("expected a rejection");
      },
      (err: unknown) => err
    );
    await vi.advanceTimersByTimeAsync(300_000);
    return settled;
  }

  it.each(ALL_VERBS)(
    "%s rejects with HttpError, its text readable by httpStatusOf and httpBodyOf",
    async (verb) => {
      const body = '{"detail":"no: failed: 404 - x"}';
      vi.stubGlobal(
        "fetch",
        vi.fn(
          async () =>
            new Response(body, {
              status: 409,
              headers: {
                "X-Request-ID": "req-7",
                "X-Qontinui-Refusal-Origin": "web",
              },
            })
        )
      );
      const err = await rejectionOf(() => VERBS[verb](newClient()));
      expect(err).toBeInstanceOf(HttpError);
      expect((err as Error).message).toBe(
        `${verb} ${URL} failed: 409 - ${body}`
      );
      expect(httpStatusOf(err)).toBe(409);
      expect(httpBodyOf(err)).toBe(body);
      expect(err).toMatchObject({
        status: 409,
        requestId: "req-7",
        answeredBy: "web",
        alreadyRepeated: false,
      });
    }
  );

  it("says unknown for an answer without the origin and request-id headers", async () => {
    mockFetchOnce(404);
    const err = await rejectionOf(() => newClient().get(URL));
    expect(err).toMatchObject({ requestId: null, answeredBy: null });
  });

  it.each([
    ["GET", 503, 5, true],
    ["PUT", 503, 5, true],
    ["DELETE", 503, 5, true],
    ["POST", 503, 1, false],
    ["PATCH", 503, 1, false],
  ] as const)(
    "%s -> %i costs %i request(s) and says whether it was repeated",
    async (verb, status, requests, alreadyRepeated) => {
      mockFetchOnce(status);
      const err = await rejectionOf(() => VERBS[verb](newClient()));
      expect(fetch).toHaveBeenCalledTimes(requests);
      expect(err).toMatchObject({ status, alreadyRepeated });
    }
  );

  it("does not call one request with maxRetries: 0 repeated", async () => {
    mockFetchOnce(503);
    const err = await rejectionOf(() =>
      newClient().get(URL, { maxRetries: 0 })
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ alreadyRepeated: false });
  });

  it("marks a network failure that ends the retry chain as repeated", async () => {
    const failure = new TypeError("Failed to fetch");
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("", { status: 503 }))
        .mockRejectedValue(failure)
    );
    const err = await rejectionOf(() => newClient().get(URL));
    expect(err).toBe(failure);
    expect(wasAlreadyRepeated(err)).toBe(true);
  });

  it("does not mark a network failure of the first request", async () => {
    const failure = new TypeError("Failed to fetch");
    vi.stubGlobal("fetch", vi.fn().mockRejectedValue(failure));
    const err = await rejectionOf(() => newClient().get(URL));
    expect(err).toBe(failure);
    expect(wasAlreadyRepeated(err)).toBe(false);
  });

  /** A 504 the way the backend sends it to a browser. */
  const hidden504 = () =>
    new Response('{"detail":"late"}', {
      status: 500,
      headers: { "X-Qontinui-Status": "504", "X-Request-ID": "req-8" },
    });

  it("restores a 504 that arrived as a marked 500, for fetch and the verbs", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => hidden504())
    );
    const response = await newClient().fetch(URL, { maxRetries: 0 });
    expect(response.status).toBe(504);
    expect(response.headers.get("X-Request-ID")).toBe("req-8");
    await expect(response.json()).resolves.toEqual({ detail: "late" });

    const err = await rejectionOf(() => newClient().post(URL, {}));
    expect((err as Error).message).toBe(
      `POST ${URL} failed: 504 - {"detail":"late"}`
    );
    expect(err).toMatchObject({ status: 504, requestId: "req-8" });
  });

  it("applies the retry rule to the restored status", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => hidden504())
    );
    // Opted out of 504, not of 500: one request only if the client sees a 504.
    const err = await rejectionOf(() =>
      newClient().get(URL, { noRetryStatuses: [504] })
    );
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ status: 504 });
  });

  it("restores the status inside the retry chain too", async () => {
    vi.stubGlobal(
      "fetch",
      vi
        .fn()
        .mockResolvedValueOnce(new Response("", { status: 503 }))
        .mockImplementation(async () => hidden504())
    );
    const err = await rejectionOf(() =>
      newClient().get(URL, { noRetryStatuses: [504] })
    );
    expect(fetch).toHaveBeenCalledTimes(2);
    expect(err).toMatchObject({ status: 504, alreadyRepeated: true });
  });

  it("does not re-send a POST answered with a hidden 504", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => hidden504())
    );
    const err = await rejectionOf(() => newClient().post(URL, {}));
    expect(fetch).toHaveBeenCalledTimes(1);
    expect(err).toMatchObject({ status: 504, alreadyRepeated: false });
  });
});

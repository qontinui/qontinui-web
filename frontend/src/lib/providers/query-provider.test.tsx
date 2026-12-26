import { useMutation, useQuery } from "@tanstack/react-query";
import { act, cleanup, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  RUNNER_NEEDS_LOCAL,
  RUNNER_NONE_ELIGIBLE,
  RUNNER_RELAY_FAILED,
  RunnerApiError,
} from "@/lib/runner/api-client";
import type { TokenManager } from "@/services/auth/token-manager";
import { HttpClient } from "@/services/http-client";

vi.mock("@tanstack/react-query-devtools", () => ({
  ReactQueryDevtools: () => <div data-testid="rq-devtools" />,
}));

import { QueryProvider } from "./query-provider";

// The CI style gate sets NEXT_PUBLIC_HIDE_DEV_OVERLAYS=1 so dev-only chrome
// stays out of its captured frames (qontinui-web#1879 saw the devtools toggle
// reported as a CRITICAL layout occlusion). Without the flag, dev keeps it.
describe("QueryProvider devtools", () => {
  afterEach(() => {
    vi.unstubAllEnvs();
  });

  it("renders the devtools toggle in development", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_HIDE_DEV_OVERLAYS", "");
    render(<QueryProvider>app</QueryProvider>);
    expect(screen.getByTestId("rq-devtools")).toBeTruthy();
  });

  it("omits the devtools toggle when NEXT_PUBLIC_HIDE_DEV_OVERLAYS=1", () => {
    vi.stubEnv("NODE_ENV", "development");
    vi.stubEnv("NEXT_PUBLIC_HIDE_DEV_OVERLAYS", "1");
    render(<QueryProvider>app</QueryProvider>);
    expect(screen.queryByTestId("rq-devtools")).toBeNull();
    expect(screen.getByText("app")).toBeTruthy();
  });

  it("omits the devtools toggle outside development", () => {
    vi.stubEnv("NODE_ENV", "production");
    render(<QueryProvider>app</QueryProvider>);
    expect(screen.queryByTestId("rq-devtools")).toBeNull();
  });
});

describe("QueryProvider repetition", () => {
  const URL = "https://api.test/api/v1/things";
  const fetchMock = vi.fn<() => Promise<Response>>();
  let client: HttpClient;

  beforeEach(() => {
    vi.useFakeTimers();
    vi.spyOn(console, "warn").mockImplementation(() => {});
    fetchMock.mockReset();
    vi.stubGlobal("fetch", fetchMock);
    client = new HttpClient({
      getAccessToken: () => "tok",
      getRefreshToken: () => "refresh",
      getAccessTokenExpiry: () => Date.now() + 24 * 3_600_000,
      isAccessTokenExpired: () => false,
      isAccessTokenExpiringSoon: () => false,
      isAuthenticated: () => true,
      clearTokens: () => {},
    } as unknown as TokenManager);
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  function Reads({ read }: { read: () => Promise<unknown> }) {
    const query = useQuery({ queryKey: ["repetition"], queryFn: read });
    return <div data-testid="state">{query.status}</div>;
  }

  /** Mount one query under the provider and let every repetition run out. */
  async function settle(read: () => Promise<unknown>): Promise<void> {
    render(
      <QueryProvider>
        <Reads read={read} />
      </QueryProvider>
    );
    await act(async () => {
      await vi.advanceTimersByTimeAsync(600_000);
    });
    expect(screen.getByTestId("state")).toHaveTextContent("error");
  }

  const answers = (status: number, headers: Record<string, string> = {}) =>
    fetchMock.mockImplementation(
      async () => new Response("{}", { status, headers })
    );

  it.each([
    // The client sends a GET that answers a 5xx or a 429 five times itself.
    ["503", 5, () => answers(503), {}],
    [
      "504 that arrived as a marked 500",
      5,
      () => answers(500, { "X-Qontinui-Status": "504" }),
      {},
    ],
    ["429", 5, () => answers(429, { "Retry-After": "1" }), {}],
    ["403", 1, () => answers(403), {}],
    ["404", 1, () => answers(404), {}],
    ["422", 1, () => answers(422), {}],
    ["408, which the client does not repeat", 2, () => answers(408), {}],
    [
      "503 the caller asked the client not to repeat",
      1,
      () => answers(503),
      { maxRetries: 0 },
    ],
    [
      "network failure",
      4,
      () => fetchMock.mockRejectedValue(new TypeError("Failed to fetch")),
      {},
    ],
    [
      "network failure after the client repeated a 503",
      2,
      () =>
        fetchMock
          .mockResolvedValueOnce(new Response("", { status: 503 }))
          .mockRejectedValue(new TypeError("Failed to fetch")),
      {},
    ],
  ])(
    "a read through the HTTP client that meets a %s costs %i request(s)",
    async (_name, requests, arrange, options) => {
      arrange();
      await settle(() => client.get(URL, options));
      expect(fetchMock).toHaveBeenCalledTimes(requests);
    }
  );

  it("a read that runs into the HTTP client's timeout costs 4 requests", async () => {
    fetchMock.mockImplementation(
      ((_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener("abort", () =>
            reject(init.signal?.reason)
          );
        })) as never
    );
    await settle(() => client.get(URL, { timeoutMs: 1000 }));
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  it("a read made while the browser loses its connection costs 4 requests", async () => {
    // Offline for the client only: react-query pauses on its own signal.
    vi.spyOn(navigator, "onLine", "get").mockReturnValue(false);
    fetchMock.mockRejectedValue(new Error("offline"));
    await settle(() => client.get(URL));
    expect(fetchMock).toHaveBeenCalledTimes(4);
  });

  const relay = (status: number, code?: string) =>
    new RunnerApiError(status, "x", undefined, { route: "relay", code });
  const direct = (status: number) =>
    new RunnerApiError(status, "x", undefined, { route: "loopback" });

  it.each([
    ["runner that did not answer", 4, direct(0)],
    [
      "runner that could not be asked",
      4,
      new RunnerApiError(0, "x", undefined, { code: RUNNER_NONE_ELIGIBLE }),
    ],
    ["relay 503", 2, relay(503, RUNNER_RELAY_FAILED)],
    ["relay 504", 2, relay(504, RUNNER_RELAY_FAILED)],
    ["500 from a relayed runner", 2, relay(500)],
    ["relay 404", 1, relay(404, RUNNER_RELAY_FAILED)],
    ["409 from a relayed runner", 1, relay(409)],
    ["500 from a runner reached directly", 2, direct(500)],
    ["404 from a runner reached directly", 1, direct(404)],
    [
      "path the runner does not accept over the relay",
      1,
      relay(403, RUNNER_NEEDS_LOCAL),
    ],
    [
      "page origin the runner refuses",
      1,
      new RunnerApiError(403, "x", { code: "CROSS_ORIGIN_REFUSED" } as never),
    ],
    [
      "network failure of a plain fetch in Firefox",
      4,
      new TypeError("NetworkError when attempting to fetch resource."),
    ],
    [
      "network failure of a plain fetch in Safari",
      4,
      new TypeError("Load failed"),
    ],
    [
      "programming mistake",
      1,
      new TypeError("Cannot read properties of undefined (reading 'x')"),
    ],
    ["answer that does not parse", 1, new SyntaxError("Unexpected token <")],
    ["service's own sentence", 1, new Error("Failed to list runners")],
  ])(
    "a read that meets a %s costs %i request(s)",
    async (_n, requests, err) => {
      const read = vi.fn(() => Promise.reject(err));
      await settle(read);
      expect(read).toHaveBeenCalledTimes(requests);
    }
  );

  it("sends a save once, even when nobody answered", async () => {
    const save = vi.fn(() => Promise.reject(new TypeError("Failed to fetch")));
    function Saves() {
      const { mutate, status } = useMutation({ mutationFn: save });
      return <button onClick={() => mutate()}>{status}</button>;
    }
    render(
      <QueryProvider>
        <Saves />
      </QueryProvider>
    );
    await act(async () => {
      screen.getByRole("button").click();
      await vi.advanceTimersByTimeAsync(60_000);
    });
    expect(screen.getByRole("button")).toHaveTextContent("error");
    expect(save).toHaveBeenCalledTimes(1);
  });
});

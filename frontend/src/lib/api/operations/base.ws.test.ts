import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * Pins `wsUrl` for each way the backend origin can be configured, plus
 * `withActiveTenant` and `statusOnlyErrorText`.
 */

const { withActiveTenant, readJson, statusOnlyErrorText, wsUrl } =
  await import("./base");

describe("wsUrl", () => {
  beforeEach(() => {
    vi.stubEnv("NEXT_PUBLIC_WS_URL", "");
    vi.stubEnv("NEXT_PUBLIC_API_URL", "");
  });
  afterEach(() => vi.unstubAllEnvs());

  it("translates an https:// base to wss://", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.qontinui.io");
    expect(wsUrl("/x/ws?subscribe=t")).toBe(
      "wss://api.qontinui.io/api/v1/operations/x/ws?subscribe=t"
    );
  });

  it("translates an http:// base to ws://", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "http://localhost:8000");
    expect(wsUrl("/x/ws")).toBe("ws://localhost:8000/api/v1/operations/x/ws");
  });

  // An empty base used to yield `ws:///api/v1/...`, which a browser parses as
  // host `api`, so the live-status socket could never connect.
  it("uses this page's origin when no API URL is configured", () => {
    const url = new URL(wsUrl("/x/ws?subscribe=t"));
    expect(url.protocol).toBe("ws:");
    expect(url.host).toBe(window.location.host);
    expect(url.pathname).toBe("/api/v1/operations/x/ws");
    expect(url.search).toBe("?subscribe=t");
  });

  it("prefers NEXT_PUBLIC_WS_URL over the API URL", () => {
    vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.qontinui.io");
    vi.stubEnv("NEXT_PUBLIC_WS_URL", "wss://ws.qontinui.io");
    expect(wsUrl("/x/ws")).toBe("wss://ws.qontinui.io/api/v1/operations/x/ws");
  });
});

describe("withActiveTenant", () => {
  afterEach(() => {
    window.localStorage.clear();
  });

  it("leaves the path alone with no selection", () => {
    expect(withActiveTenant("/x/ws")).toBe("/x/ws");
  });

  it("appends the encoded selection", () => {
    window.localStorage.setItem("qontinui.active_tenant_id", "a&b");
    expect(withActiveTenant("/x/ws")).toBe("/x/ws?active_tenant=a%26b");
    expect(withActiveTenant("/x/ws?subscribe=merge")).toBe(
      "/x/ws?subscribe=merge&active_tenant=a%26b"
    );
  });
});

describe("statusOnlyErrorText", () => {
  it("words a readJson status rejection as HTTP <status>", async () => {
    const err = await readJson(
      new Response("body", { status: 503 }),
      "GET /api/v1/operations/ci-status"
    ).catch((e: unknown) => e);
    expect(statusOnlyErrorText(err, "fetch failed")).toBe("HTTP 503");
  });

  it("keeps any other Error's own message", () => {
    expect(
      statusOnlyErrorText(new TypeError("Failed to fetch"), "fetch failed")
    ).toBe("Failed to fetch");
  });

  it("falls back for a non-Error throw", () => {
    expect(statusOnlyErrorText("nope", "fetch failed")).toBe("fetch failed");
  });
});

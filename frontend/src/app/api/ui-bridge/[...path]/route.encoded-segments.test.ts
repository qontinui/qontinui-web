/**
 * An element id may contain a `/`. Next decodes each catch-all segment, so
 * such an id reaches the route as ONE segment holding a `/`; the route must
 * neither split it nor refuse it, and must hand the SDK the segments as they
 * came: from ui-bridge#768 on, the SDK's adapter encodes them itself. The SDK
 * is mocked here, so these tests say nothing about the installed release.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";

/** The `params.path` of every request forwarded to the SDK's handler. */
const forwardedPaths = vi.hoisted(() => [] as unknown[]);

vi.mock("@/lib/ui-bridge/relay", () => ({
  relay: {
    hasCommandListeners: () => true,
    getWebSocketClientCount: () => 1,
  },
  handlers: {},
  getRelayBusStatus: () => "in-memory",
  getRelayBusDetail: () => null,
}));

vi.mock("@qontinui/ui-bridge/server", () => {
  const capture = async (
    _request: Request,
    context: { params: { path: unknown } }
  ) => {
    forwardedPaths.push(context.params.path);
    return Response.json({ success: true });
  };
  return {
    createNextRouteHandlers: () => ({
      GET: capture,
      POST: capture,
      PUT: capture,
      DELETE: capture,
    }),
    createRedisRelayBus: async () => null,
    CommandRelay: class {},
    createRelayHandlers: () => ({}),
    SSEManager: class {},
    UI_BRIDGE_ROUTES: [
      { method: "GET", path: "/control/element/:id" },
      { method: "GET", path: "/control/element/:id/state" },
      { method: "POST", path: "/control/element/:id/action" },
    ],
  };
});

// Import the route AFTER the mocks are declared so they take effect.
import * as route from "./route";

/** One request, with `segments` decoded the way Next hands them over. */
function call(method: "GET" | "POST", segments: string[]): Promise<Response> {
  const url = `http://localhost/api/ui-bridge/${segments.map(encodeURIComponent).join("/")}`;
  const request = new NextRequest(url, {
    method,
    ...(method === "POST" ? { body: '{"action":"click"}' } : {}),
  });
  return route[method](request, {
    params: Promise.resolve({ path: segments }),
  });
}

describe("route.ts: ids holding characters a URL path reserves", () => {
  beforeEach(() => {
    vi.stubEnv("UI_BRIDGE_REQUIRE_AUTH", "");
    forwardedPaths.length = 0;
  });

  it.each([
    ["GET", ["control", "element", "nav-/admin/coord/ci"]],
    ["GET", ["control", "element", "nav-/admin/coord/ci", "state"]],
    ["POST", ["control", "element", "nav-/admin/coord/ci", "action"]],
    ["GET", ["control", "element", "100%"]],
  ] as const)("%s %j reaches the SDK with its segments intact", async (method, segments) => {
    const response = await call(method, [...segments]);

    expect(response.status).toBe(200);
    expect(forwardedPaths).toEqual([segments]);
  });

  it("still refuses a path that is no route", async () => {
    const response = await call("GET", ["control", "nav-/admin/coord/ci"]);

    expect(response.status).toBe(404);
    expect(await response.json()).toMatchObject({ code: "UNKNOWN_ROUTE" });
    expect(forwardedPaths).toEqual([]);
  });
});

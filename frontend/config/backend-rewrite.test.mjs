import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  EndpointUnresolvedError,
  resolveEndpoint,
} from "../src/lib/errors/endpoint-unresolved";
import {
  DEV_DEFAULTS,
  isDeployBuild,
  resolveUpstream,
  rewriteDestination,
  unresolvedRoute,
} from "./backend-rewrite.mjs";

describe("resolveUpstream", () => {
  it("prefers BACKEND_URL, then NEXT_PUBLIC_API_URL, trimming a trailing slash", () => {
    expect(
      resolveUpstream("backend", {
        BACKEND_URL: "http://b.internal/",
        NEXT_PUBLIC_API_URL: "https://api.example.com",
      })
    ).toEqual({ kind: "url", url: "http://b.internal" });
    expect(
      resolveUpstream("backend", {
        NEXT_PUBLIC_API_URL: "https://api.example.com",
      })
    ).toEqual({ kind: "url", url: "https://api.example.com" });
    expect(
      resolveUpstream("coord", { COORD_URL: "https://coord.example" })
    ).toEqual({
      kind: "url",
      url: "https://coord.example",
    });
  });

  it.each([
    [{ VERCEL_ENV: "production" }],
    [{ QONTINUI_DEPLOY_BUILD: "1", NODE_ENV: "production" }],
    // A deploy build refuses even if something set NODE_ENV=development.
    [{ QONTINUI_DEPLOY_BUILD: "1", NODE_ENV: "development" }],
  ])("throws on a deploy build with the upstream unset (%o)", (env) => {
    expect(() => resolveUpstream("backend", env)).toThrow(
      /misconfigured.*Set BACKEND_URL \(or NEXT_PUBLIC_API_URL\)/
    );
    expect(() => resolveUpstream("coord", env)).toThrow(/Set COORD_URL/);
  });

  // A runner session exports COORD_URL=wss://coord.qontinui.io/ws, and Next
  // refuses the whole config over a rewrite destination that is not http(s).
  it.each([
    "wss://coord.qontinui.io/ws",
    "ws://localhost:9870/ws",
    "WSS://c/ws",
  ])("treats a websocket COORD_URL (%s) as unset", (COORD_URL) => {
    expect(
      resolveUpstream("coord", { COORD_URL, NODE_ENV: "development" })
    ).toEqual({ kind: "url", url: DEV_DEFAULTS.coord });
    expect(
      resolveUpstream("coord", { COORD_URL, NODE_ENV: "production" })
    ).toEqual({ kind: "unresolved", route: unresolvedRoute("coord") });
  });

  it("names the variable when a deploy build has only a websocket COORD_URL", () => {
    expect(() =>
      resolveUpstream("coord", {
        COORD_URL: "wss://coord.qontinui.io/ws",
        VERCEL_ENV: "production",
      })
    ).toThrow(/misconfigured.*Set COORD_URL/);
  });

  it("falls through a websocket BACKEND_URL to NEXT_PUBLIC_API_URL", () => {
    expect(
      resolveUpstream("backend", {
        BACKEND_URL: "wss://b.internal",
        NEXT_PUBLIC_API_URL: "https://api.example.com",
      })
    ).toEqual({ kind: "url", url: "https://api.example.com" });
  });

  it("treats a blank value as unset", () => {
    expect(() =>
      resolveUpstream("backend", {
        VERCEL_ENV: "production",
        BACKEND_URL: "  ",
      })
    ).toThrow(/BACKEND_URL/);
  });

  it("keeps the dev default only under NODE_ENV=development", () => {
    expect(resolveUpstream("backend", { NODE_ENV: "development" })).toEqual({
      kind: "url",
      url: DEV_DEFAULTS.backend,
    });
    expect(resolveUpstream("coord", { NODE_ENV: "development" })).toEqual({
      kind: "url",
      url: DEV_DEFAULTS.coord,
    });
  });

  it("rewrites to the internal 503 route on a non-deploy production build", () => {
    for (const env of [
      { NODE_ENV: "production" },
      { NODE_ENV: "test" },
      {},
      // A Vercel PREVIEW build degrades to the typed 503 instead of failing.
      { VERCEL_ENV: "preview", NODE_ENV: "production" },
    ]) {
      expect(resolveUpstream("backend", env)).toEqual({
        kind: "unresolved",
        route: "/api/endpoint-unresolved/backend",
      });
      expect(resolveUpstream("coord", env)).toEqual({
        kind: "unresolved",
        route: "/api/endpoint-unresolved/coord",
      });
    }
  });

  it("never yields a loopback destination outside development", () => {
    const r = resolveUpstream("backend", { NODE_ENV: "production" });
    expect(rewriteDestination(r, "/api/:path*")).not.toMatch(
      /localhost|127\.0\.0\.1/
    );
  });
});

// The in-house telemetry ingest (plan
// 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
// Phase 7, test 7). The beacon reports a wrong API address, so its own upstream
// must never be derived from one.
describe("resolveUpstream('telemetry')", () => {
  const OTHER_ADDRESSES = {
    BACKEND_URL: "https://backend.example",
    NEXT_PUBLIC_API_URL: "https://api.example",
    COORD_URL: "https://coord.example",
  };
  let warn;

  beforeEach(() => {
    warn = vi.spyOn(console, "warn").mockImplementation(() => {});
  });
  afterEach(() => vi.restoreAllMocks());

  it.each([
    [{ VERCEL_ENV: "production" }],
    [{ QONTINUI_DEPLOY_BUILD: "1", NODE_ENV: "production" }],
    [{ QONTINUI_DEPLOY_BUILD: "1", NODE_ENV: "development" }],
    // Next refuses a websocket destination, so it counts as unset here too.
    [{ VERCEL_ENV: "production", TELEMETRY_INGEST_UPSTREAM: "wss://i/ws" }],
  ])(
    "on a deploy build with only the other addresses set, is unresolved and warns once (%o)",
    (env) => {
      expect(
        resolveUpstream("telemetry", { ...OTHER_ADDRESSES, ...env })
      ).toEqual({
        kind: "unresolved",
        route: "/api/endpoint-unresolved/telemetry",
      });
      expect(warn).toHaveBeenCalledTimes(1);
      expect(warn.mock.calls[0].join(" ")).toContain(
        "TELEMETRY_INGEST_UPSTREAM"
      );
    }
  );

  it("resolves its own variable, and warns about nothing", () => {
    expect(
      resolveUpstream("telemetry", {
        ...OTHER_ADDRESSES,
        VERCEL_ENV: "production",
        TELEMETRY_INGEST_UPSTREAM: "https://ingest.example/",
      })
    ).toEqual({ kind: "url", url: "https://ingest.example" });
    expect(warn).not.toHaveBeenCalled();
  });

  it("is unresolved without a warning on a build that is not a deploy", () => {
    expect(
      resolveUpstream("telemetry", { ...OTHER_ADDRESSES, NODE_ENV: "test" })
    ).toEqual({
      kind: "unresolved",
      route: "/api/endpoint-unresolved/telemetry",
    });
    expect(warn).not.toHaveBeenCalled();
  });
});

describe("the runtime resolver that backend-rewrite.mjs mirrors", () => {
  it.each(Object.keys(DEV_DEFAULTS))(
    "agrees about %s: the variable and the development default",
    (name) => {
      expect(resolveEndpoint(name, undefined, "development")).toBe(
        DEV_DEFAULTS[name]
      );
      const { envVar } = new EndpointUnresolvedError(name);
      expect(
        resolveUpstream(name, { [envVar]: "https://configured.example" })
      ).toEqual({ kind: "url", url: "https://configured.example" });
    }
  );

  it("knows all three", () => {
    expect(Object.keys(DEV_DEFAULTS)).toEqual([
      "backend",
      "coord",
      "telemetry",
    ]);
  });
});

describe("helpers", () => {
  it("isDeployBuild", () => {
    expect(isDeployBuild({ VERCEL_ENV: "development" })).toBe(false);
    expect(isDeployBuild({ VERCEL_ENV: "preview" })).toBe(false);
    expect(isDeployBuild({ VERCEL_ENV: "production" })).toBe(true);
    expect(isDeployBuild({})).toBe(false);
    expect(isDeployBuild({ QONTINUI_DEPLOY_BUILD: "1" })).toBe(true);
  });

  it("rewriteDestination", () => {
    expect(
      rewriteDestination({ kind: "url", url: "http://b" }, "/api/:path*")
    ).toBe("http://b/api/:path*");
    expect(
      rewriteDestination(
        { kind: "unresolved", route: unresolvedRoute("backend") },
        "/x"
      )
    ).toBe("/api/endpoint-unresolved/backend");
  });
});

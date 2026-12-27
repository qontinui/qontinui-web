/**
 * The route against the REAL SDK handler, gate on: a caller the request body
 * names never reaches the relay, whatever the body's encoding.
 *
 * `route.caller-identity.test.ts` reads what the route forwards to a mocked
 * SDK. These tests leave `@qontinui/ui-bridge/server` unmocked and read what
 * the SDK itself does with the forwarded request, so a disagreement between
 * the route's body peek and the SDK's reader shows up here. The relay is a
 * real `CommandRelay` built by the real `createRelayHandlers`; only its
 * `queueCommand` is replaced by a recorder (so every dispatch the SDK makes,
 * with the `ownerCheck` it attaches, is observed without a browser) and it
 * reports a listener attached (so browser-required routes are reached).
 */

import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { NextRequest } from "next/server";
import { UI_BRIDGE_ROUTES } from "@qontinui/ui-bridge/server";
import { startRelayClient } from "@qontinui/ui-bridge/injected";

import { makeMockRedis } from "@/test/rate-limit-redis-mock";

import { __resetAuthCache } from "./_auth";
import { __setRedisClientForTest, laneFor } from "./_rate-limit";
import {
  HEALTHY_STREAM_MIN_MS,
  HEARTBEAT_INTERVAL_MS,
  HEARTBEATS_PER_TAB_PER_MIN,
  RELAY_COMMAND_STREAM_HEARTBEAT_MS,
  RELAY_RESULTS_PER_TAB_PER_MIN,
  RELAY_SNAPSHOTS_PER_STREAM_OPEN,
  SSE_RECONNECT_DELAY_MS,
  STREAM_LEASE_MS,
  STREAM_OPENS_PER_TAB_PER_MIN,
} from "./_transport";

/** Every command the SDK dispatched to the relay, in order. */
const dispatched = vi.hoisted(
  () => [] as Array<{ action: string; payload: unknown; options: unknown }>
);

vi.mock("@/lib/ui-bridge/relay", async () => {
  const sdk = await vi.importActual<
    typeof import("@qontinui/ui-bridge/server")
  >("@qontinui/ui-bridge/server");
  const relay = new sdk.CommandRelay();
  vi.spyOn(relay, "hasCommandListeners").mockReturnValue(true);
  vi.spyOn(relay, "queueCommand").mockImplementation(
    async (action, payload, options) => {
      dispatched.push({ action, payload, options });
      return {} as never;
    }
  );
  return {
    relay,
    handlers: sdk.createRelayHandlers(relay, { version: "test" }),
    getRelayBusStatus: () => "in-memory",
    getRelayBusDetail: () => null,
  };
});

vi.mock("./_audit", async (importOriginal) => {
  const actual = await importOriginal<typeof import("./_audit")>();
  return { ...actual, recordAudit: async () => undefined };
});

// Import the route (and the relay it uses) AFTER the mocks are declared.
import * as route from "./route";
import { relay } from "@/lib/ui-bridge/relay";

const VERIFIED = "user-b";
const SPOOFED = "user-a";
const BOM = [0xef, 0xbb, 0xbf];

/** `json` as UTF-8 bytes behind `count` byte-order marks. */
function withBoms(count: number, json: string): Uint8Array {
  return new Uint8Array([
    ...Array.from({ length: count }, () => BOM).flat(),
    ...new TextEncoder().encode(json),
  ]);
}

/**
 * One request through the route, on a fresh rate-limit store. The sweeps
 * below send far more requests than any lane admits (the GET sweep installs
 * its own fresh store per request), and none of them may be refused.
 */
function send(
  method: BodyMethod,
  path: string,
  body: Uint8Array | string | ReadableStream<Uint8Array>,
  contentType: string
): Promise<Response> {
  __resetAuthCache();
  __setRedisClientForTest(makeMockRedis().client);
  const request = new NextRequest(`http://localhost/api/ui-bridge${path}`, {
    method,
    headers: {
      authorization: "Bearer a-good-token",
      origin: "https://qontinui.io",
      "content-type": contentType,
    },
    body,
    // A streamed body (chunked, no Content-Length) needs a half-duplex request.
    ...(body instanceof ReadableStream ? { duplex: "half" } : {}),
  });
  const context = {
    params: Promise.resolve({ path: path.slice(1).split("/") }),
  };
  return route[method](request, context);
}

/** The methods the route forwards a request body on. */
type BodyMethod = "POST" | "PUT" | "DELETE";

/** The `ownerCheck.userId` of a recorded dispatch, or null when it has none. */
function ownerOf(options: unknown): string | null {
  const owner = (options as { ownerCheck?: { userId?: unknown } } | undefined)
    ?.ownerCheck?.userId;
  return typeof owner === "string" ? owner : null;
}

describe("route.ts + the real SDK, gate on: a body cannot name its caller", () => {
  beforeEach(() => {
    dispatched.length = 0;
    vi.stubEnv("BACKEND_URL", "http://backend.test");
    vi.stubEnv("UI_BRIDGE_REQUIRE_AUTH", "1");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/api/v1/auth/users/me")
          ? new Response(JSON.stringify({ id: VERIFIED }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          : new Response(null, { status: 201 })
      )
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    __setRedisClientForTest(undefined);
  });

  const SPOOFED_ACTION = `{"action":"click","callerUserId":"${SPOOFED}","__callerUserId":"${SPOOFED}","request":{"__callerUserId":"${SPOOFED}"}}`;

  it("dispatches an action whose body names another caller behind a byte-order mark under the verified owner", async () => {
    const res = await send(
      "POST",
      "/control/element/save/action",
      withBoms(1, SPOOFED_ACTION),
      "application/json"
    );
    expect(res.status).toBe(200);
    expect(dispatched.length).toBeGreaterThan(0);
    expect(dispatched.map(({ options }) => ownerOf(options))).toEqual(
      dispatched.map(() => VERIFIED)
    );
  });

  it("refuses an action body behind two byte-order marks, which the SDK's reader refuses, and dispatches nothing", async () => {
    const res = await send(
      "POST",
      "/control/element/save/action",
      withBoms(2, SPOOFED_ACTION),
      "application/json"
    );
    expect(res.status).toBe(400);
    expect(dispatched).toEqual([]);
  });

  it("registers a tab a byte-order-mark heartbeat claims for another user to the verified caller", async () => {
    const res = await send(
      "POST",
      "/heartbeat",
      withBoms(
        1,
        `{"tabId":"tab-heartbeat","registrationMetadata":{"userId":"${SPOOFED}","sessionId":"s1"}}`
      ),
      "text/plain"
    );
    expect(res.status).toBe(200);
    expect(relay.getOwnership("tab-heartbeat")?.userId).toBe(VERIFIED);
  });

  it("never dispatches under a caller the body names, on any body route, in any encoding", async () => {
    // The caller is named at the top level, in the nested `request` (the two
    // positions the SDK reads one from), and also in every other nested
    // object a handler might forward, so a read position the route does not
    // strip would surface here as a dispatch under the spoofed owner.
    const named = { callerUserId: SPOOFED, __callerUserId: SPOOFED };
    const body = JSON.stringify({
      text: "Save",
      action: "click",
      url: "https://qontinui.io/",
      instruction: "open settings",
      query: "settings",
      name: "settings",
      ...named,
      request: { action: "click", ...named, params: { ...named } },
      params: { ...named },
      options: { ...named },
      payload: { ...named },
      context: { ...named },
      criteria: { ...named },
      config: { ...named },
      steps: [{ action: "click", ...named }],
    });
    // The SDK's reader drops ONE leading byte-order mark, so a body behind
    // two or more does not parse: declared JSON it is refused, by the route
    // under the gate as by the SDK; declared `text/plain` it is no body.
    const encodings = [
      {
        label: "JSON",
        bytes: withBoms(0, body),
        type: "application/json",
        refused: false,
      },
      {
        label: "text/plain",
        bytes: withBoms(0, body),
        type: "text/plain",
        refused: false,
      },
      {
        label: "one mark",
        bytes: withBoms(1, body),
        type: "application/json",
        refused: false,
      },
      {
        label: "one mark, text/plain",
        bytes: withBoms(1, body),
        type: "text/plain",
        refused: false,
      },
      {
        label: "two marks",
        bytes: withBoms(2, body),
        type: "application/json",
        refused: true,
      },
      {
        label: "two marks, text/plain",
        bytes: withBoms(2, body),
        type: "text/plain",
        refused: false,
      },
      {
        label: "three marks",
        bytes: withBoms(3, body),
        type: "application/json",
        refused: true,
      },
    ];
    const isBodyMethod = (method: string): method is BodyMethod =>
      method === "POST" || method === "PUT" || method === "DELETE";
    const routes = [
      // Every SDK route a body can ride on, DELETE included: the SDK reads
      // the body of `DELETE /control/media/override`.
      ...UI_BRIDGE_ROUTES.flatMap((r) =>
        isBodyMethod(r.method) ? [{ method: r.method, path: r.path }] : []
      ),
      // The relay-transport POST routes this route forwards, outside
      // UI_BRIDGE_ROUTES (`_browser-required.ts`); only /commands reads a body.
      { method: "POST" as const, path: "/commands" },
      { method: "POST" as const, path: "/tabs/:id/activate" },
      { method: "POST" as const, path: "/tabs/:id/close" },
    ];

    const spoofedCells: string[] = [];
    const unrefusedCells: string[] = [];
    for (const r of routes) {
      const path = r.path.replace(/:[^/]+/g, "x1");
      for (const encoding of encodings) {
        const before = dispatched.length;
        const res = await send(r.method, path, encoding.bytes, encoding.type);
        const cell = `${r.method} ${r.path} (${encoding.label})`;
        if (
          dispatched
            .slice(before)
            .some(
              ({ options }) =>
                ownerOf(options) !== null && ownerOf(options) !== VERIFIED
            )
        ) {
          spoofedCells.push(cell);
        }
        if (encoding.refused && res.status !== 400) {
          unrefusedCells.push(`${cell} -> ${res.status}`);
        }
      }
    }

    expect(spoofedCells).toEqual([]);
    expect(unrefusedCells).toEqual([]);
    // Not vacuous: the sweep reached the relay under the verified owner, so
    // its silence about a spoofed owner is evidence rather than an empty run.
    expect(routes.length).toBeGreaterThan(100);
    expect(routes).toContainEqual({
      method: "DELETE",
      path: "/control/media/override",
    });
    expect(
      dispatched.filter(({ options }) => ownerOf(options) === VERIFIED).length
    ).toBeGreaterThan(100);
  }, 120_000);

  it("never dispatches under a caller the query names, on any GET route", async () => {
    // Both names, repeated, and percent-encoded, beside a parameter the
    // route keeps, so the query still reaches the handler as an argument.
    const query =
      `?recency=any&__callerUserId=${SPOOFED}&callerUserId=${SPOOFED}` +
      `&%5F%5FcallerUserId=${SPOOFED}&caller%55serId=${SPOOFED}`;
    // Streams and the blocking tab wait never return on their own.
    const unending = new Set([
      "/commands/stream",
      "/control/events/stream",
      "/control/changes/stream",
      "/tabs/wait",
    ]);
    const routes = [
      ...UI_BRIDGE_ROUTES.filter((r) => r.method === "GET").map((r) => r.path),
      "/health",
      "/status",
      "/tabs",
    ].filter((path) => !unending.has(path));

    const spoofedCells: string[] = [];
    for (const routePath of routes) {
      const path = routePath.replace(/:[^/]+/g, "x1");
      __resetAuthCache();
      __setRedisClientForTest(makeMockRedis().client);
      const before = dispatched.length;
      const request = new NextRequest(
        `http://localhost/api/ui-bridge${path}${query}`,
        {
          method: "GET",
          headers: {
            authorization: "Bearer a-good-token",
            origin: "https://qontinui.io",
          },
        }
      );
      await route.GET(request, {
        params: Promise.resolve({ path: path.slice(1).split("/") }),
      });
      if (
        dispatched
          .slice(before)
          .some(
            ({ options }) =>
              ownerOf(options) !== null && ownerOf(options) !== VERIFIED
          )
      ) {
        spoofedCells.push(`GET ${routePath}`);
      }
    }

    expect(spoofedCells).toEqual([]);
    // Not vacuous: the sweep covered the GET routes and reached the relay
    // under the verified owner (a floor, not a count: the dispatch total
    // moves with the installed SDK's route table).
    expect(routes.length).toBeGreaterThan(80);
    expect(
      dispatched.filter(({ options }) => ownerOf(options) === VERIFIED).length
    ).toBeGreaterThan(10);
  }, 120_000);
});

describe("route.ts + the real SDK: empty and over-cap bodies, gate off and on", () => {
  // Next gives every non-GET/HEAD request a body stream, a zero-byte one
  // included. The route reads it to learn it is empty, and the SDK's reader
  // refuses a body something already read (400 "Request body could not be
  // read"), so an empty POST must reach the SDK as a request with no body —
  // which its handler reads as `{}`, as it did before the SDK's 0.46 reader.
  beforeEach(() => {
    dispatched.length = 0;
    vi.stubEnv("BACKEND_URL", "http://backend.test");
    vi.stubGlobal(
      "fetch",
      vi.fn(async (url: string) =>
        url.endsWith("/api/v1/auth/users/me")
          ? new Response(JSON.stringify({ id: VERIFIED }), {
              status: 200,
              headers: { "Content-Type": "application/json" },
            })
          : new Response(null, { status: 201 })
      )
    );
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    vi.unstubAllGlobals();
    __setRedisClientForTest(undefined);
  });

  it.each([
    ["off", "0", null],
    ["on", "1", VERIFIED],
  ] as const)(
    "gate %s: an empty POST /control/find reaches the handler",
    async (_gate, flag, owner) => {
      vi.stubEnv("UI_BRIDGE_REQUIRE_AUTH", flag);
      const res = await send("POST", "/control/find", "", "application/json");
      expect(res.status, await res.clone().text()).toBe(200);
      expect(dispatched).toHaveLength(1);
      expect(ownerOf(dispatched[0].options)).toBe(owner);
    }
  );

  // The SDK refuses (413) a body that runs past its 10 MiB cap before it
  // reads what the body means, so a blank body or a non-JSON-declared one
  // over the cap is refused there, not read as none. Streamed with no
  // Content-Length, only reading the body finds its size.
  it.each([
    ["off", "0", "a blank body", 0x20, "application/json"],
    ["on", "1", "a blank body", 0x20, "application/json"],
    ["off", "0", "a non-JSON body", 0x78, "text/plain"],
    ["on", "1", "a non-JSON body", 0x78, "text/plain"],
  ] as const)(
    "gate %s (UI_BRIDGE_REQUIRE_AUTH=%s): %s over the SDK's cap, streamed, is refused 413 and dispatches nothing",
    async (_gate, flag, _what, fill, contentType) => {
      vi.stubEnv("UI_BRIDGE_REQUIRE_AUTH", flag);
      const CHUNK = 1024 * 1024;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          for (let i = 0; i < 11; i++) {
            controller.enqueue(new Uint8Array(CHUNK).fill(fill));
          }
          controller.close();
        },
      });
      const res = await send("POST", "/control/find", body, contentType);
      expect(res.status, await res.clone().text()).toBe(413);
      expect(dispatched).toEqual([]);
    },
    60_000
  );
});

describe("route.ts + the real SDK: GET query values are typed, and a repeated key is refused", () => {
  beforeEach(() => {
    dispatched.length = 0;
    vi.stubEnv("UI_BRIDGE_REQUIRE_AUTH", "0");
    __resetAuthCache();
    __setRedisClientForTest(makeMockRedis().client);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    __setRedisClientForTest(undefined);
  });

  const readConsoleErrors = (query: string) =>
    route.GET(
      new NextRequest(
        `http://localhost/api/ui-bridge/control/console-errors${query}`
      ),
      { params: Promise.resolve({ path: ["control", "console-errors"] }) }
    );

  it("hands the page `limit` as a number", async () => {
    const response = await readConsoleErrors("?limit=5");
    expect(response.status).toBe(200);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]?.payload).toMatchObject({ limit: 5 });
  });

  it.each(["?limit=5&limit=6", "?limit=0", "?limit=-1", "?limit=abc"])(
    "refuses %s with a 400 that names the key, and dispatches nothing",
    async (query) => {
      const response = await readConsoleErrors(query);
      expect(response.status).toBe(400);
      expect(JSON.stringify(await response.json())).toContain("limit");
      expect(dispatched).toEqual([]);
    }
  );
});

describe("route.ts + the real SDK, gate off: an element id holding a slash", () => {
  beforeEach(() => {
    dispatched.length = 0;
    vi.stubEnv("UI_BRIDGE_REQUIRE_AUTH", "");
    __setRedisClientForTest(makeMockRedis().client);
  });

  afterEach(() => {
    vi.unstubAllEnvs();
    __setRedisClientForTest(undefined);
  });

  it("dispatches the action under the whole id", async () => {
    // Next decodes each segment, so the id arrives as ONE segment holding its
    // slashes. `send()` splits its path on `/` and cannot express that.
    const res = await route.POST(
      new NextRequest(
        "http://localhost/api/ui-bridge/control/element/nav-%2Fadmin%2Fcoord%2Fci/action",
        {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: '{"action":"click"}',
        }
      ),
      {
        params: Promise.resolve({
          path: ["control", "element", "nav-/admin/coord/ci", "action"],
        }),
      }
    );
    expect(res.status).toBe(200);
    expect(dispatched).toHaveLength(1);
    expect(dispatched[0]).toMatchObject({
      action: "executeElementAction",
      payload: { id: "nav-/admin/coord/ci" },
    });
  });
});

describe("the installed SDK's Next handler reads request bodies only through its JSON body reader", () => {
  // `route.ts` refuses, under the gate, a body the SDK's reader would refuse,
  // exempting no route, because the SDK reads no body any other way. Since
  // 0.46 every body the Next adapter reads — a `bodyRequired` route's, and
  // the hand-routed `/heartbeat`, `/commands` and `/tabs/cdp/new` ones — goes
  // through ONE reader, `readJsonBody` (ui-bridge `src/server/request-body.ts`).
  // The peek applies that reader's rule, and
  // `body-passthrough.differential.test.ts` holds it to the installed SDK's
  // handler case by case, under every content type a client may declare;
  // this pins that the adapter has no OTHER reader the
  // differential would not see. A release whose Next adapter reads a body any
  // other way (as text, form data or bytes, or by `request.json()`) must
  // revisit the peek and the exemption list in `route.ts` before it ships.
  it("finds readJsonBody reads and no other request-body reader in the Next adapter", () => {
    const nextAdapter = bundleSection(
      "@qontinui/ui-bridge/server",
      "src/server/nextjs.ts"
    );

    expect(
      nextAdapter.match(/\breadJsonBody\(request\)/g)?.length ?? 0
    ).toBeGreaterThan(0);
    expect(
      nextAdapter.match(
        /\b(?:request|req)\.(?:json|text|formData|arrayBuffer|blob)\(|\b(?:request|req)\.body\b/g
      ) ?? []
    ).toEqual([]);
  });
});

/* -------------------------------------------------------------------- */
/* The SDK's own transport: what one tab really sends                   */
/* -------------------------------------------------------------------- */

/**
 * `_rate-limit.ts` sizes the three transport sub-lanes from the SDK cadences
 * `_transport.ts` restates (the SDK keeps them module-private). These tests
 * hold that restatement to the SDK `node_modules` resolves, two ways:
 *
 *   1. the constants themselves, read out of the installed bundles (sliced
 *      by source file, as the body-reader census above slices the Next
 *      adapter);
 *   2. the behaviour: the installed `startRelayClient`
 *      (`@qontinui/ui-bridge/injected`) is driven under fake timers for three
 *      minutes against a stub relay that answers the way the SDK server does:
 *      a `ping` every RELAY_COMMAND_STREAM_HEARTBEAT_MS, the proactive
 *      snapshot and its one retry after every connect, the lease's `rotate`
 *      frame at STREAM_LEASE_MS with the old stream ended (`replaced`) once
 *      the tab's next stream registers, and `tabRegistered` from whether it
 *      holds an open stream for the tab (the relay answers from the
 *      instance's open listeners, `connectedTabs`). Every request
 *      the client sends must be one of the three transport routes, billed to
 *      its own sub-lane, and within that route's per-tab cadence in EVERY
 *      60-s window — for a visible tab on a healthy stream, a hidden tab
 *      whose stream is refused, a tab whose heartbeat is once answered
 *      `tabRegistered: false`, and one answered it twice in a row. The SDK
 *      reopens at once (`heartbeat.ts` -> `forceReconnect`) only after
 *      `UNREGISTERED_BEFORE_RECONNECT` (2) consecutive `tabRegistered: false`
 *      answers (ui-bridge 82f00eda, in 0.69.0); a single one reopens nothing.
 *      That forced reopen is not floored by the reconnect cadence, and the
 *      envelope deliberately leaves it out (`_transport.ts`
 *      `STREAM_OPENS_PER_TAB_PER_MIN`); measured here, it never pushes a
 *      window past the cadence.
 */

/** The `// <sourceFile>` section of an installed SDK bundle. */
function bundleSection(specifier: string, sourceFile: string): string {
  const bundle = readFileSync(
    createRequire(import.meta.url).resolve(specifier),
    "utf8"
  );
  const start = bundle.indexOf(`// ${sourceFile}`);
  expect(start, `${specifier} has no ${sourceFile} section`).toBeGreaterThan(
    -1
  );
  const end = bundle.indexOf("\n// src/", start + 1);
  return bundle.slice(start, end === -1 ? undefined : end);
}

/** The number a bundle section assigns to `name` (the bundler prints 10_000 as 1e4). */
function bundledNumber(section: string, name: string): number | null {
  const match = new RegExp(`\\b${name}\\d* = ([0-9][0-9_.e]*);`).exec(section);
  const literal = match?.[1];
  return literal === undefined ? null : Number(literal.replace(/_/g, ""));
}

describe("the installed SDK's transport cadences are the ones _transport.ts restates", () => {
  it("relay client: HEARTBEAT_INTERVAL_MS", () => {
    const client = bundleSection(
      "@qontinui/ui-bridge/injected",
      "src/relay/relay-client.ts"
    );
    expect(bundledNumber(client, "HEARTBEAT_INTERVAL_MS")).toBe(
      HEARTBEAT_INTERVAL_MS
    );
  });

  it("relay client stream lifecycle: SSE_RECONNECT_DELAY_MS and HEALTHY_STREAM_MIN_MS", () => {
    const lifecycle = bundleSection(
      "@qontinui/ui-bridge/injected",
      "src/relay/stream-lifecycle.ts"
    );
    expect(bundledNumber(lifecycle, "SSE_RECONNECT_DELAY_MS")).toBe(
      SSE_RECONNECT_DELAY_MS
    );
    expect(bundledNumber(lifecycle, "HEALTHY_STREAM_MIN_MS")).toBe(
      HEALTHY_STREAM_MIN_MS
    );
  });

  it("stream lease: STREAM_LEASE_MS", () => {
    const lease = bundleSection(
      "@qontinui/ui-bridge/server",
      "src/server/stream-lease.ts"
    );
    expect(bundledNumber(lease, "STREAM_LEASE_MS")).toBe(STREAM_LEASE_MS);
    // The stub relay below restates the rotate grace its `rotate` frame names.
    expect(bundledNumber(lease, "ROTATE_GRACE_MS")).toBe(10_000);
  });

  it("Next adapter: RELAY_COMMAND_STREAM_HEARTBEAT_MS", () => {
    const adapter = bundleSection(
      "@qontinui/ui-bridge/server",
      "src/server/nextjs.ts"
    );
    expect(bundledNumber(adapter, "RELAY_COMMAND_STREAM_HEARTBEAT_MS")).toBe(
      RELAY_COMMAND_STREAM_HEARTBEAT_MS
    );
  });

  it("command relay: the proactive snapshot is on by default and captures at most twice per connect", () => {
    const relaySource = bundleSection(
      "@qontinui/ui-bridge/server",
      "src/server/command-relay.ts"
    );
    expect(relaySource).toContain("options?.proactiveSnapshot ?? true");
    expect(relaySource.match(/\bcaptureSnapshot\(\)/g)?.length ?? 0).toBe(
      RELAY_SNAPSHOTS_PER_STREAM_OPEN
    );
  });
});

describe("the installed SDK's relay client sends only transport, within its cadence", () => {
  const BASE = "https://qontinui.io/api/ui-bridge";
  const BASE_PATH = "/api/ui-bridge";
  const RUN_MS = 3 * 60_000;
  const MINUTE_MS = 60_000;
  /** The fake clock's start: every run begins here. */
  const T0 = Date.UTC(2026, 0, 1);
  /** The only routes a relay client may send, and the sub-lane each bills. */
  const LANE_OF: Readonly<Record<string, string>> = {
    "GET /commands/stream": "transport:stream",
    "POST /heartbeat": "transport:heartbeat",
    "POST /commands": "transport:result",
  };

  interface Sent {
    route: string;
    at: number;
  }

  /** One command stream the stub relay served: when it opened, and how and when it ended. */
  interface StreamLife {
    id: string;
    openedAt: number;
    endedAt?: number;
    reason?: "replaced" | "abort";
  }

  /** The SDK relay's default rotate grace (`stream-lease.ts` `ROTATE_GRACE_MS`). */
  const ROTATE_GRACE_MS = 10_000;

  afterEach(() => {
    Reflect.deleteProperty(document, "visibilityState");
    vi.useRealTimers();
    vi.unstubAllGlobals();
  });

  /**
   * Overrides the relay's answer to one heartbeat. `holdsStream` is the
   * relay's own answer: whether it holds an open stream for the tab.
   */
  type TabRegisteredAnswer = (beat: number, holdsStream: boolean) => boolean;

  /** A stub relay answering the SDK client the way the SDK server does. */
  function stubRelay(opts: {
    streamOk: boolean;
    tabRegistered?: TabRegisteredAnswer;
  }) {
    const sent: Sent[] = [];
    const streams: StreamLife[] = [];
    const encoder = new TextEncoder();
    let beats = 0;
    let opens = 0;
    /** Streams the relay currently holds open (its `connectedTabs`). */
    let openStreams = 0;
    /** The most streams the relay held open at once. */
    let peakOpenStreams = 0;
    /** The tab's registered stream: the one its next stream replaces. */
    let current: { end: (reason: "replaced" | "abort") => void } | null = null;

    const json = (body: unknown) =>
      new Response(JSON.stringify(body), {
        status: 200,
        headers: { "Content-Type": "application/json" },
      });

    function commandStream(
      streamId: string,
      signal: AbortSignal | null | undefined
    ): Response {
      let closed = false;
      const body = new ReadableStream<Uint8Array>({
        start(controller) {
          openStreams += 1;
          peakOpenStreams = Math.max(peakOpenStreams, openStreams);
          const life: StreamLife = { id: streamId, openedAt: Date.now() };
          streams.push(life);
          const push = (frame: unknown, event?: string) => {
            if (!closed) {
              const head = event === undefined ? "" : `event: ${event}\n`;
              controller.enqueue(
                encoder.encode(`${head}data: ${JSON.stringify(frame)}\n\n`)
              );
            }
          };
          const snapshot = (attempt: string) =>
            push({
              commandId: `${streamId}-${attempt}`,
              action: "getControlSnapshot",
              payload: {},
            });
          // The relay's proactive snapshot 500 ms after connect, and its one
          // retry 1.5 s after a failed capture (`command-relay.ts`).
          const timers = [
            setTimeout(() => snapshot("snapshot"), 500),
            setTimeout(() => snapshot("snapshot-retry"), 2000),
          ];
          // The lease (`stream-lease.ts`): a rotate-capable stream is sent a
          // `rotate` frame at STREAM_LEASE_MS and stays open until the tab's
          // next stream registers (make-before-break).
          timers.push(
            setTimeout(
              () =>
                push(
                  { type: "rotate", streamId, graceMs: ROTATE_GRACE_MS },
                  "rotate"
                ),
              STREAM_LEASE_MS
            )
          );
          const ping = setInterval(
            () => push({ type: "ping" }),
            RELAY_COMMAND_STREAM_HEARTBEAT_MS
          );
          const end = (reason: "replaced" | "abort") => {
            if (closed) {
              return;
            }
            // A server-made end tells the client why, as the relay's `end` frame does.
            if (reason === "replaced") {
              push({ type: "end", reason }, "end");
            }
            closed = true;
            openStreams -= 1;
            life.endedAt = Date.now();
            life.reason = reason;
            timers.forEach((timer) => clearTimeout(timer));
            clearInterval(ping);
            if (current?.end === end) {
              current = null;
            }
            try {
              controller.close();
            } catch {
              // already closed by the reader
            }
          };
          signal?.addEventListener("abort", () => end("abort"));
          // The new stream's listener registers, and the relay ends the
          // stream it replaces (`stream-lease.ts`, reason `replaced`) before
          // the new one writes `connected`, as `addCommandListener` does. The
          // real relay replaces only a rotated stream or one with the same
          // `cid`; one client with one stable `cid` is always that case.
          const previous = current;
          current = { end };
          previous?.end("replaced");
          push({ type: "connected", streamId });
        },
      });
      return new Response(body, {
        status: 200,
        headers: { "Content-Type": "text/event-stream" },
      });
    }

    const fetchStub = vi.fn(
      async (input: string | URL | Request, init?: RequestInit) => {
        const url = new URL(
          input instanceof Request ? input.url : String(input)
        );
        const route = `${(init?.method ?? "GET").toUpperCase()} ${url.pathname.slice(BASE_PATH.length)}`;
        sent.push({ route, at: Date.now() });
        if (route === "GET /commands/stream") {
          opens += 1;
          return opts.streamOk
            ? commandStream(`stream-${opens}`, init?.signal)
            : new Response("relay unavailable", { status: 503 });
        }
        if (route === "POST /heartbeat") {
          beats += 1;
          const holdsStream = openStreams > 0;
          return json({
            success: true,
            tabRegistered: opts.tabRegistered
              ? opts.tabRegistered(beats, holdsStream)
              : holdsStream,
          });
        }
        return json({ success: true });
      }
    );
    return {
      fetchStub,
      sent,
      streams,
      peakOpenStreams: () => peakOpenStreams,
    };
  }

  /** What one tab's run sent, and the streams the stub relay served it. */
  interface TabRun {
    sent: Sent[];
    streams: StreamLife[];
    peakOpenStreams: number;
  }

  /** Run one tab's relay client for RUN_MS of fake time; return what it sent. */
  async function runTab(opts: {
    visibility: "visible" | "hidden";
    streamOk: boolean;
    tabRegistered?: TabRegisteredAnswer;
  }): Promise<TabRun> {
    vi.useFakeTimers();
    vi.setSystemTime(T0);
    Object.defineProperty(document, "visibilityState", {
      configurable: true,
      get: () => opts.visibility,
    });
    const { fetchStub, sent, streams, peakOpenStreams } = stubRelay(opts);
    vi.stubGlobal("fetch", fetchStub);

    const client = startRelayClient({
      basePath: BASE,
      tabId: "census-tab",
      execute: async () => ({ success: true }),
      authHeader: () => "census-bearer",
      registrationMetadata: () => ({
        userId: "census-user",
        sessionId: "census-session",
      }),
      onError: () => undefined,
    });
    document.dispatchEvent(new Event("visibilitychange"));
    await vi.advanceTimersByTimeAsync(RUN_MS);
    client.stop();
    await vi.advanceTimersByTimeAsync(0);
    return { sent, streams, peakOpenStreams: peakOpenStreams() };
  }

  const count = (sent: readonly Sent[], route: string) =>
    sent.filter((s) => s.route === route).length;

  /**
   * The most requests to `route` in any 60-s window [t, t + 60 s) of the run
   * that starts at or after `from`.
   */
  function peakPerMinute(
    sent: readonly Sent[],
    route: string,
    from = T0
  ): number {
    const times = sent.filter((s) => s.route === route).map((s) => s.at);
    let peak = 0;
    for (const start of times.filter((t) => t >= from)) {
      const inWindow = times.filter(
        (t) => t >= start && t < start + MINUTE_MS
      ).length;
      peak = Math.max(peak, inWindow);
    }
    return peak;
  }

  /** Every request is transport, on its own lane, within its cadence in every window. */
  function expectTransportWithinCadence(sent: readonly Sent[]): void {
    for (const route of new Set(sent.map((s) => s.route))) {
      const [method = "", path = ""] = route.split(" ");
      expect(laneFor(path, method), route).toBe(LANE_OF[route]);
    }
    expect(peakPerMinute(sent, "GET /commands/stream")).toBeLessThanOrEqual(
      STREAM_OPENS_PER_TAB_PER_MIN
    );
    expect(peakPerMinute(sent, "POST /heartbeat")).toBeLessThanOrEqual(
      HEARTBEATS_PER_TAB_PER_MIN
    );
    expect(peakPerMinute(sent, "POST /commands")).toBeLessThanOrEqual(
      RELAY_RESULTS_PER_TAB_PER_MIN
    );
  }

  /**
   * The relay ends each stream at its lease, make-before-break: every stream
   * but the last got its `rotate` frame at STREAM_LEASE_MS, its replacement
   * opened then, and the relay ended it `replaced` as that replacement
   * registered, so two streams were open at once and none was ever missing.
   */
  function expectLeaseRotation(run: TabRun, rotated: readonly StreamLife[]) {
    expect(rotated.length).toBeGreaterThan(1);
    for (let i = 1; i < rotated.length; i += 1) {
      const previous = rotated[i - 1]!;
      const next = rotated[i]!;
      expect(next.openedAt - previous.openedAt, next.id).toBe(STREAM_LEASE_MS);
      expect(previous.reason, previous.id).toBe("replaced");
      expect(previous.endedAt, previous.id).toBe(next.openedAt);
    }
    expect(run.peakOpenStreams).toBe(2);
  }

  it("a visible tab on a healthy stream: one open per lease, each with its two snapshot results, heartbeats within cadence", async () => {
    const run = await runTab({ visibility: "visible", streamOk: true });
    const { sent, streams } = run;
    expectTransportWithinCadence(sent);
    // Read exactly: the boot open, then one rotation per STREAM_LEASE_MS
    // (50 s) in the 180-s run — at 50, 100 and 150 s. That is at most 2 in
    // any 60-s window, inside STREAM_OPENS_PER_TAB_PER_MIN (6).
    expect(count(sent, "GET /commands/stream")).toBe(4);
    expect(peakPerMinute(sent, "GET /commands/stream")).toBe(2);
    expect(count(sent, "POST /commands")).toBe(8);
    expectLeaseRotation(run, streams);
    // The run's end, not the relay, closed the last stream.
    expect(streams.at(-1)?.reason).toBe("abort");
    // Not vacuous: the timer beat all through the run.
    expect(peakPerMinute(sent, "POST /heartbeat")).toBeGreaterThanOrEqual(6);
  });

  it("a hidden tab whose stream is refused: the reconnect cadence and no faster, the forced reopens landing on its ticks", async () => {
    // The relay holds no stream for the tab, so it answers every heartbeat
    // `tabRegistered: false`. The refused boot open schedules a reconnect
    // SSE_RECONNECT_DELAY_MS (10 s) later; the second false answer in a row
    // (the 10-s beat, UNREGISTERED_BEFORE_RECONNECT = 2) forces a reopen at
    // that same moment, and forceReconnect clears the pending reconnect, so
    // the two are one open. The count then restarts, so every second beat
    // forces the open its tick would have made anyway: one open per 10 s.
    // Before ui-bridge 82f00eda (0.69.0) the boot beat's single false answer
    // forced a second open at 0 s, one over the cadence in the first minute.
    const { sent, streams } = await runTab({
      visibility: "hidden",
      streamOk: false,
    });
    expectTransportWithinCadence(sent);
    // Read exactly, so the bound is met rather than merely respected: opens
    // at 0, 10, ..., 180 s — 6 in every 60-s window, 19 in all.
    expect(peakPerMinute(sent, "GET /commands/stream")).toBe(6);
    expect(peakPerMinute(sent, "GET /commands/stream", T0 + MINUTE_MS)).toBe(6);
    expect(count(sent, "GET /commands/stream")).toBe(19);
    expect(streams).toEqual([]);
    expect(count(sent, "POST /commands")).toBe(0);
    expect(peakPerMinute(sent, "POST /heartbeat")).toBeGreaterThanOrEqual(6);
  });

  it("a tab once answered tabRegistered:false keeps its healthy stream: lease rotation only", async () => {
    const run = await runTab({
      visibility: "visible",
      streamOk: true,
      // One heartbeat lands on an instance that holds no stream for the tab
      // (or reads a moment-stale presence). Since ui-bridge 82f00eda (0.69.0)
      // one false answer reopens nothing (UNREGISTERED_BEFORE_RECONNECT = 2).
      tabRegistered: (beat, holdsStream) => (beat === 2 ? false : holdsStream),
    });
    const { sent, streams } = run;
    expectTransportWithinCadence(sent);
    // Read exactly: the same opens as the healthy tab — the boot open, then
    // one rotation per lease at 50, 100 and 150 s.
    expect(count(sent, "GET /commands/stream")).toBe(4);
    expect(peakPerMinute(sent, "GET /commands/stream")).toBe(2);
    expect(count(sent, "POST /commands")).toBe(8);
    expect(streams[0]).toMatchObject({
      reason: "replaced",
      endedAt: T0 + STREAM_LEASE_MS,
    });
    expectLeaseRotation(run, streams);
    expect(streams.at(-1)?.reason).toBe("abort");
  });

  it("a tab answered tabRegistered:false twice in a row: one forced reopen, then lease rotation, all within cadence", async () => {
    const run = await runTab({
      visibility: "visible",
      streamOk: true,
      // The per-instance recovery path: two heartbeats in a row land where
      // no instance holds a stream for the tab.
      tabRegistered: (beat, holdsStream) =>
        beat === 2 || beat === 3 ? false : holdsStream,
    });
    const { sent, streams } = run;
    expectTransportWithinCadence(sent);
    // Read exactly: the boot open; the forced reopen at the third heartbeat
    // (20 s), the second false answer in a row, which aborts the boot stream
    // first (`forceReconnect`); then one rotation per lease from it — at 70,
    // 120 and 170 s.
    expect(count(sent, "GET /commands/stream")).toBe(5);
    expect(peakPerMinute(sent, "GET /commands/stream")).toBe(2);
    expect(count(sent, "POST /commands")).toBe(10);
    expect(streams[0]).toMatchObject({ reason: "abort", endedAt: T0 + 20_000 });
    expectLeaseRotation(run, streams.slice(1));
    expect(streams.at(-1)?.reason).toBe("abort");
  });

  it("bills every UI_BRIDGE_ROUTES entry to a command lane except POST /heartbeat", () => {
    const lanes = UI_BRIDGE_ROUTES.map((r) => ({
      route: `${r.method} ${r.path}`,
      lane: laneFor(r.path.replace(/:[^/]+/g, "x1"), r.method),
    }));
    expect(lanes.filter(({ lane }) => lane.startsWith("transport:"))).toEqual([
      { route: "POST /heartbeat", lane: "transport:heartbeat" },
    ]);
    expect(
      lanes.filter(
        ({ route, lane }) =>
          route !== "POST /heartbeat" && lane !== "read" && lane !== "write"
      )
    ).toEqual([]);
    // Not vacuous: the installed table is the SDK's whole route contract.
    expect(UI_BRIDGE_ROUTES.length).toBeGreaterThan(80);
  });
});

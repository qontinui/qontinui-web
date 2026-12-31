/**
 * UI Bridge Relay Setup
 *
 * Instantiates the SDK's CommandRelay and creates handlers backed by it.
 * This replaces ~4000 lines of custom relay code with ~10 lines of SDK usage.
 *
 * When the browser is unresponsive (no listeners, timeout, empty snapshot),
 * the handlers fall back to the runner's xcap-based screenshot endpoint
 * so that callers still get visual context of what's on screen.
 */

import {
  CommandRelay,
  createRelayHandlers,
  createRedisRelayBus,
  type RedisRelayBus,
} from "@qontinui/ui-bridge/server";
// The Redis client class the relay bus is built from. The SDK imports no Redis
// client itself (ui-bridge >= 0.74): it used to load ioredis through a
// variable-specifier `import()`, which webpack — bundling the SDK into this
// route — turned into an unresolvable expression context ("Critical
// dependency: the request of a dependency is an expression"), so the deployed
// bus init threw `Cannot find module 'ioredis'` and never started, although
// ioredis was in the function all along. This static import is a dependency
// webpack and @vercel/nft both follow; it is passed to `createRedisRelayBus` as
// `Redis` below.
import IORedis from "ioredis";
import {
  redisHostOnly,
  safeRedisErrorText,
} from "@/lib/ui-bridge/redis-redact";
import {
  isParseableRedisUrl,
  REDIS_URL_UNPARSEABLE_MESSAGE,
} from "@/lib/ui-bridge/redis-url";
import type { DiscoveredSpec } from "@/lib/spec-prompt-builder";
import {
  resolveEndpoint,
  tryResolveEndpoint,
} from "@/lib/errors/endpoint-unresolved";

/**
 * Runner screenshot endpoint — used as fallback when the browser relay is
 * unresponsive. The SDK fetches it from THIS SERVER process, which has no
 * runner target and cannot use the browser's per-request resolver (the relay
 * needs the user's bearer), so it can only mean a runner this server is
 * configured to reach: `QONTINUI_RUNNER_URL`, or the local-dev runner in
 * development. Unset in a published build there is NO fallback (the SDK
 * treats the option as absent) rather than a fetch to this server's loopback.
 */
const runnerForFallback = tryResolveEndpoint(() =>
  resolveEndpoint("runner", process.env.QONTINUI_RUNNER_URL)
);
const RUNNER_SCREENSHOT_URL = runnerForFallback.ok
  ? `${runnerForFallback.url}/ui-bridge/sdk/screenshot`
  : undefined;

// Specs for `createRelayHandlers`. This module runs on the SERVER, which has
// no runner target: runners are addressed per request from the browser (the
// active runner, through the per-request transport resolver), and a server
// cannot reach the user's runner. So the handlers start with no specs —
// which is what the server-side load always produced (the old loopback gate
// returned an empty list whenever there was no browser window).
const initialSpecs: DiscoveredSpec[] = [];

/**
 * Relay-bus transport mode, surfaced via `GET /api/ui-bridge/health`.
 *
 *  - `"redis"`            — a Redis bus exists AND both of its connections
 *                           (publisher and subscriber) read `ready` right now:
 *                           cross-instance routing is on.
 *  - `"redis-not-ready"`  — a Redis bus exists, but a connection is not ready
 *                           (still connecting, reconnecting, or closed for
 *                           good). Every publish waits or fails, so routing is
 *                           effectively off; `getRelayBusDetail()` says why.
 *  - `"in-memory"`        — `UI_BRIDGE_RELAY_REDIS_URL` is unset; single-process
 *                           in-memory by design (correct for the always-on
 *                           runner / local-dev surfaces).
 *  - `"in-memory-degraded"` — a Redis URL WAS configured but the bus failed to
 *                           init, so we fell back to in-memory. On serverless
 *                           this silently disables cross-instance routing (the
 *                           "navigate returns 200 but the page never moves"
 *                           class), so it is reported distinctly for health
 *                           probes / alerting.
 *
 * `redis` versus `redis-not-ready` is read LIVE from the bus on every call
 * (`RedisRelayBus.readiness()`, which reads the connections' status and sends
 * no Redis command), because readiness is lost and regained over a process's
 * life: a bus that resolved at boot is not a bus that can publish now.
 */
export type RelayBusStatus =
  | "redis"
  | "redis-not-ready"
  | "in-memory"
  | "in-memory-degraded";

/** The bus's connection detail, surfaced as `relayBusDetail` on `/health`. */
export interface RelayBusDetail {
  /** The publisher connection's ioredis status (`ready`, `reconnecting`, …). */
  pub: string;
  /** The subscriber connection's ioredis status. */
  sub: string;
  /**
   * The bus's most recent connection, write or read error, in the SDK's closed
   * shape (a server reply's text, or a Node error's `<code> <syscall>`, never
   * the URL), or `null` before the first.
   */
  lastError: string | null;
}

/** Set once at init when the bus failed to build; never cleared. */
let relayBusInitFailed = false;

// Cross-instance relay bus (P0a). With more than one server instance, each
// request can hit a different one, so a tab's SSE stream (held on instance A) is
// invisible to a `/control/*` command POST that lands on instance B — commands
// time out / 404. Setting `UI_BRIDGE_RELAY_REDIS_URL` to a shared Redis bridges
// instances so commands reach the tab and responses route back. When unset, the
// relay is single-process in-memory exactly as before (correct for the always-on
// runner/local-dev surfaces).
//
// The bus is built from the statically imported `IORedis` above, injected as
// `Redis`: the SDK makes no import of a Redis client, because the one it used
// to make — a variable-specifier `import('ioredis')` — became an unresolvable
// webpack expression context once this route bundled the SDK, so the deployed
// init rejected with `Cannot find module 'ioredis'` on every instance.
//
// Init failure degrades to in-memory rather than breaking the relay entirely —
// UNLESS `UI_BRIDGE_RELAY_REQUIRE_REDIS=1`, in which case we fail fast so a
// multi-instance deploy never silently boots without cross-instance routing.
//
// Build-phase probe. `next build` evaluates this module while collecting page
// data, with `NEXT_PHASE=phase-production-build`. There the bus is built with
// `lazyConnect` (no socket is opened and no Redis command is sent, so a build
// never spends the provider's budget), and an init that rejects because the
// Redis client class could not be resolved — the SDK's
// `RELAY_BUS_REDIS_CONSTRUCTOR_REQUIRED`, or Node's `MODULE_NOT_FOUND` /
// `ERR_MODULE_NOT_FOUND` — FAILS THE BUILD whatever
// `UI_BRIDGE_RELAY_REQUIRE_REDIS` says: that is a code defect, and it is
// exactly the one that shipped. A connection failure never fails a build. A
// successful build-phase init logs `[ui-bridge] relay bus build probe: ok`
// once, which CI requires in the composed build's log.
const relayRedisUrl = process.env.UI_BRIDGE_RELAY_REDIS_URL;
const requireRedis = process.env.UI_BRIDGE_RELAY_REQUIRE_REDIS === "1";
const buildPhase = process.env.NEXT_PHASE === "phase-production-build";

/** Init rejections that mean the Redis client class could not be resolved. */
const MODULE_RESOLUTION_CODES: ReadonlySet<string> = new Set([
  "RELAY_BUS_REDIS_CONSTRUCTOR_REQUIRED",
  "MODULE_NOT_FOUND",
  "ERR_MODULE_NOT_FOUND",
]);

function errorCode(e: unknown): string | undefined {
  if (typeof e !== "object" || e === null || !("code" in e)) return undefined;
  const code = (e as { code: unknown }).code;
  return typeof code === "string" ? code : undefined;
}

// An unparseable URL is classified BEFORE any client is constructed: one fixed,
// value-free line, then the same degraded path as an init failure.
const relayUrlUnparseable =
  !!relayRedisUrl && !isParseableRedisUrl(relayRedisUrl);

/** Shared degrade path: flag, one host-only warning, optional fail-fast. */
function degradeRelayBus(host: string, ...detail: string[]): null {
  relayBusInitFailed = true;
  console.warn(
    `[ui-bridge] Redis relay bus init FAILED (host=${host}); cross-instance ` +
      `routing is DISABLED — relay degraded to single-process in-memory. ` +
      `On serverless this can cause control commands to return 200 but never ` +
      `reach the tab. Set UI_BRIDGE_RELAY_REQUIRE_REDIS=1 to fail fast instead.`,
    ...detail
  );
  if (requireRedis) {
    throw new Error(
      `[ui-bridge] UI_BRIDGE_RELAY_REQUIRE_REDIS=1 but Redis relay bus init ` +
        `failed (host=${host}); refusing to boot in degraded in-memory mode.`
    );
  }
  return null;
}

const RELAY_ERROR_THROTTLE_MS = 30_000;
const lastRelayErrorAt: Record<string, number> = {};

const relayBus = relayUrlUnparseable
  ? degradeRelayBus("<unparseable-url>", REDIS_URL_UNPARSEABLE_MESSAGE)
  : await createRedisRelayBus(relayRedisUrl, {
      Redis: IORedis,
      ...(buildPhase ? { redisOptions: { lazyConnect: true } } : {}),
      // The SDK hands over an already-sanitised summary; the extra pass through
      // `safeRedisErrorText` scrubs the known secret too (defence in depth).
      // Throttled per role: the SDK also reports every fire-and-forget command
      // rejection here, so an unthrottled warn would be one line per command.
      onError: (summary) => {
        const now = Date.now();
        if (
          now - (lastRelayErrorAt[summary.role] ?? 0) <
          RELAY_ERROR_THROTTLE_MS
        )
          return;
        lastRelayErrorAt[summary.role] = now;
        console.warn(
          `[ui-bridge] Redis relay bus ${summary.role} error:`,
          safeRedisErrorText(
            new Error(
              `${summary.name}${summary.code ? ` (${summary.code})` : ""}: ${summary.message}`
            ),
            [relayRedisUrl]
          )
        );
      },
    }).catch((e: unknown): RedisRelayBus | null => {
      // A Redis URL was configured (createRedisRelayBus only attempts a
      // connection when `url` is non-empty) but init threw. Warn with the HOST
      // ONLY (never creds / full URL).
      const host = relayRedisUrl ? redisHostOnly(relayRedisUrl) : "<unset>";
      const code = errorCode(e);
      if (buildPhase && code !== undefined && MODULE_RESOLUTION_CODES.has(code)) {
        // A module-resolution failure is a code defect: fail the build rather
        // than deploy a relay whose bus can never start.
        throw new Error(
          `[ui-bridge] relay bus build probe FAILED (host=${host}): the Redis ` +
            `client class could not be resolved (${code}); refusing to build a ` +
            `relay whose cross-instance bus can never start. ` +
            safeRedisErrorText(e, [relayRedisUrl])
        );
      }
      return degradeRelayBus(host, safeRedisErrorText(e, [relayRedisUrl]));
    });

if (buildPhase && relayBus) {
  // The build log's positive control, which CI requires: not a warning.
  // eslint-disable-next-line no-console -- an info line, deliberately on stdout
  console.log("[ui-bridge] relay bus build probe: ok");
}

/**
 * Current relay-bus transport mode. Read by the `/health` route on every
 * request; `redis` vs `redis-not-ready` is the bus's readiness NOW.
 */
export function getRelayBusStatus(): RelayBusStatus {
  if (relayBus) {
    return relayBus.readiness().state === "ready" ? "redis" : "redis-not-ready";
  }
  // No bus: the init failed (or the URL was unparseable), or no URL is set.
  return relayBusInitFailed ? "in-memory-degraded" : "in-memory";
}

/**
 * The bus's connection detail, read live, or `null` when no bus exists (no
 * URL, or a failed init). Read by the `/health` route as `relayBusDetail`.
 */
export function getRelayBusDetail(): RelayBusDetail | null {
  if (!relayBus) return null;
  const { pub, sub, lastError } = relayBus.readiness();
  return { pub, sub, lastError };
}

export const relay = new CommandRelay(relayBus ? { bus: relayBus } : undefined);
export const handlers = createRelayHandlers(relay, {
  version: "0.1.0",
  screenshotFallbackUrl: RUNNER_SCREENSHOT_URL,
  specs: initialSpecs,
});

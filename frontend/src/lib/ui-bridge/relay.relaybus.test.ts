/**
 * Unit contract for the relay-bus status `relay.ts` reports on `/health`.
 *
 * `relay.ts` builds the cross-instance relay bus from `UI_BRIDGE_RELAY_REDIS_URL`
 * at module load (top-level await), passing the SDK its OWN statically
 * imported ioredis constructor: the SDK imports no Redis client itself, because
 * webpack bundles the SDK and cannot resolve a variable-specifier
 * `import('ioredis')` (plan
 * 2026-11-09-webpack-bundles-the-relay-sdks-ioredis-import-so-the-deployed-relay-bus-never-starts).
 *
 * These tests pin:
 *  - the injected constructor, and `lazyConnect` at build only;
 *  - `redis` ONLY while the bus reads ready, re-read on every call
 *    (`redis-not-ready` otherwise), and `relayBusDetail`;
 *  - the build-phase probe: a module-resolution failure fails the build, a
 *    connection failure never does, and success logs one probe line;
 *  - the structured init warn (HOST ONLY, never creds) and the optional
 *    `UI_BRIDGE_RELAY_REQUIRE_REDIS=1` fail-fast.
 *
 * The module runs top-level await + reads env at load, so each case mocks the
 * SDK's `createRedisRelayBus`, stubs env, resets the module registry, and
 * dynamically re-imports for a clean module instance.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

// Stubs shared by every dynamic import below. `createRedisRelayBus` is
// overridden per-case via `createRedisRelayBusMock`, which records BOTH
// arguments.
const createRedisRelayBusMock = vi.fn();

const { FakeIORedis } = vi.hoisted(() => ({
  FakeIORedis: class FakeIORedis {},
}));

vi.mock("@qontinui/ui-bridge/server", () => ({
  CommandRelay: class {},
  createRelayHandlers: () => ({}),
  createRedisRelayBus: (url: string | undefined | null, options?: unknown) =>
    createRedisRelayBusMock(url, options),
}));

// The constructor relay.ts injects into the SDK. Its identity is asserted.
vi.mock("ioredis", () => ({ default: FakeIORedis }));

const BUILD_PHASE = "phase-production-build";
const PROBE_LINE = "[ui-bridge] relay bus build probe: ok";

type Readiness = {
  state: "ready" | "not-ready" | "closed";
  pub: string;
  sub: string;
  lastError: string | null;
};

const READY: Readiness = {
  state: "ready",
  pub: "ready",
  sub: "ready",
  lastError: null,
};
const RECONNECTING: Readiness = {
  state: "not-ready",
  pub: "reconnecting",
  sub: "reconnecting",
  lastError: "ERR Your database has been temporarily rate-limited",
};

/** A bus fake whose `readiness()` answers whatever `current` holds now. */
function fakeBus(initial: Readiness) {
  const holder = { current: initial };
  const readiness = vi.fn(() => holder.current);
  return {
    holder,
    readiness,
    bus: { readiness, close: async () => undefined },
  };
}

function codedError(code: string, message = code): Error {
  return Object.assign(new Error(message), { code });
}

async function importRelayFresh() {
  vi.resetModules();
  return import("./relay");
}

function lastOptions(): {
  Redis?: unknown;
  redisOptions?: Record<string, unknown>;
  onError?: unknown;
} {
  const call = createRedisRelayBusMock.mock.calls.at(-1);
  return (call?.[1] ?? {}) as ReturnType<typeof lastOptions>;
}

describe("relay-bus status surfacing", () => {
  let warnSpy: ReturnType<typeof vi.spyOn>;
  let logSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    createRedisRelayBusMock.mockReset();
    warnSpy = vi.spyOn(console, "warn").mockImplementation(() => undefined);
    logSpy = vi.spyOn(console, "log").mockImplementation(() => undefined);
    // Runtime by default; the build-phase cases stub it.
    vi.stubEnv("NEXT_PHASE", "");
    vi.stubEnv("UI_BRIDGE_RELAY_REQUIRE_REDIS", "");
  });

  afterEach(() => {
    warnSpy.mockRestore();
    logSpy.mockRestore();
    vi.unstubAllEnvs();
  });

  it("reports 'in-memory' and no detail when no Redis URL is configured", async () => {
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "");
    // SDK returns null for an unset/empty URL (in-memory by design).
    createRedisRelayBusMock.mockResolvedValue(null);

    const mod = await importRelayFresh();

    expect(mod.getRelayBusStatus()).toBe("in-memory");
    expect(mod.getRelayBusDetail()).toBeNull();
    expect(warnSpy).not.toHaveBeenCalled();
  });

  // (1) The consumer injects its own statically imported constructor.
  it("passes the statically imported ioredis constructor to createRedisRelayBus", async () => {
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://cache.internal:6379");
    createRedisRelayBusMock.mockResolvedValue(fakeBus(READY).bus);

    await importRelayFresh();

    expect(createRedisRelayBusMock).toHaveBeenCalledTimes(1);
    expect(createRedisRelayBusMock).toHaveBeenCalledWith(
      "redis://cache.internal:6379",
      expect.objectContaining({ Redis: FakeIORedis }),
    );
    // The existing onError handler is still passed alongside it.
    expect(typeof lastOptions().onError).toBe("function");
  });

  // (2)
  it("reports 'redis' when the bus reads ready", async () => {
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://cache.internal:6379");
    createRedisRelayBusMock.mockResolvedValue(fakeBus(READY).bus);

    const mod = await importRelayFresh();

    expect(mod.getRelayBusStatus()).toBe("redis");
    expect(warnSpy).not.toHaveBeenCalled();
  });

  // (3)
  it("reports 'redis-not-ready' when the bus exists but is not ready", async () => {
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://cache.internal:6379");
    createRedisRelayBusMock.mockResolvedValue(fakeBus(RECONNECTING).bus);

    const mod = await importRelayFresh();

    expect(mod.getRelayBusStatus()).toBe("redis-not-ready");
  });

  it("reports 'redis-not-ready' when the bus is closed", async () => {
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://cache.internal:6379");
    createRedisRelayBusMock.mockResolvedValue(
      fakeBus({ state: "closed", pub: "end", sub: "ready", lastError: null })
        .bus,
    );

    const mod = await importRelayFresh();

    expect(mod.getRelayBusStatus()).toBe("redis-not-ready");
  });

  // (4) Read live: the status follows readiness with no re-import.
  it("follows readiness ready -> not-ready -> ready across calls", async () => {
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://cache.internal:6379");
    const fake = fakeBus(READY);
    createRedisRelayBusMock.mockResolvedValue(fake.bus);

    const mod = await importRelayFresh();

    expect(mod.getRelayBusStatus()).toBe("redis");
    fake.holder.current = RECONNECTING;
    expect(mod.getRelayBusStatus()).toBe("redis-not-ready");
    fake.holder.current = READY;
    expect(mod.getRelayBusStatus()).toBe("redis");
    expect(createRedisRelayBusMock).toHaveBeenCalledTimes(1);
  });

  it("getRelayBusDetail returns the bus's pub, sub and lastError, read live", async () => {
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://cache.internal:6379");
    const fake = fakeBus(RECONNECTING);
    createRedisRelayBusMock.mockResolvedValue(fake.bus);

    const mod = await importRelayFresh();

    expect(mod.getRelayBusDetail()).toEqual({
      pub: "reconnecting",
      sub: "reconnecting",
      lastError: "ERR Your database has been temporarily rate-limited",
    });
    fake.holder.current = READY;
    expect(mod.getRelayBusDetail()).toEqual({
      pub: "ready",
      sub: "ready",
      lastError: null,
    });
  });

  it("reports 'in-memory-degraded' and warns when bus init fails", async () => {
    vi.stubEnv(
      "UI_BRIDGE_RELAY_REDIS_URL",
      "rediss://user:s3cr3t@cache.internal:6380/0",
    );
    createRedisRelayBusMock.mockRejectedValue(
      new Error("ECONNREFUSED 10.0.0.5:6380"),
    );

    const mod = await importRelayFresh();

    expect(mod.getRelayBusStatus()).toBe("in-memory-degraded");
    expect(mod.getRelayBusDetail()).toBeNull();
    expect(warnSpy).toHaveBeenCalledTimes(1);
  });

  it("logs the HOST ONLY on failure — never credentials or the full URL", async () => {
    vi.stubEnv(
      "UI_BRIDGE_RELAY_REDIS_URL",
      "rediss://user:s3cr3t@cache.internal:6380/0",
    );
    createRedisRelayBusMock.mockRejectedValue(new Error("boom"));

    await importRelayFresh();

    const logged = JSON.stringify(warnSpy.mock.calls);
    expect(logged).toContain("cache.internal:6380");
    expect(logged).not.toContain("s3cr3t");
    expect(logged).not.toContain("user:");
    expect(logged).not.toContain("/0");
  });

  it("fails fast when UI_BRIDGE_RELAY_REQUIRE_REDIS=1 and init fails", async () => {
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://cache.internal:6379");
    vi.stubEnv("UI_BRIDGE_RELAY_REQUIRE_REDIS", "1");
    createRedisRelayBusMock.mockRejectedValue(new Error("down"));

    await expect(importRelayFresh()).rejects.toThrow(
      /UI_BRIDGE_RELAY_REQUIRE_REDIS=1/,
    );
  });

  it("does NOT fail fast on success even when REQUIRE_REDIS=1", async () => {
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://cache.internal:6379");
    vi.stubEnv("UI_BRIDGE_RELAY_REQUIRE_REDIS", "1");
    createRedisRelayBusMock.mockResolvedValue(fakeBus(READY).bus);

    const mod = await importRelayFresh();

    expect(mod.getRelayBusStatus()).toBe("redis");
  });

  describe("build-phase probe (NEXT_PHASE=phase-production-build)", () => {
    const RESOLUTION_CODES = [
      "RELAY_BUS_REDIS_CONSTRUCTOR_REQUIRED",
      "MODULE_NOT_FOUND",
      "ERR_MODULE_NOT_FOUND",
    ];

    // (5) A module-resolution failure fails the build, whatever
    // UI_BRIDGE_RELAY_REQUIRE_REDIS says.
    it.each(RESOLUTION_CODES)(
      "rejects the module import at build on %s with no REQUIRE_REDIS",
      async (code) => {
        vi.stubEnv("NEXT_PHASE", BUILD_PHASE);
        vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://127.0.0.1:6399");
        createRedisRelayBusMock.mockRejectedValue(codedError(code));

        await expect(importRelayFresh()).rejects.toThrow(
          /relay bus build probe FAILED/,
        );
        // The build throws BEFORE the degrade path, which would warn first.
        expect(warnSpy).not.toHaveBeenCalled();
        expect(logSpy).not.toHaveBeenCalledWith(PROBE_LINE);
      },
    );

    // (6) The control: the same rejection at runtime degrades, never throws.
    it.each(RESOLUTION_CODES)(
      "at runtime, %s degrades to 'in-memory-degraded' with no throw",
      async (code) => {
        vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://127.0.0.1:6399");
        createRedisRelayBusMock.mockRejectedValue(codedError(code));

        const mod = await importRelayFresh();

        expect(mod.getRelayBusStatus()).toBe("in-memory-degraded");
      },
    );

    // (7) A connection failure is not a code defect: it never fails a build.
    it("does not throw at build on a connection error (ECONNREFUSED)", async () => {
      vi.stubEnv("NEXT_PHASE", BUILD_PHASE);
      vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://127.0.0.1:6399");
      createRedisRelayBusMock.mockRejectedValue(
        codedError("ECONNREFUSED", "connect ECONNREFUSED 127.0.0.1:6399"),
      );

      const mod = await importRelayFresh();

      expect(mod.getRelayBusStatus()).toBe("in-memory-degraded");
      expect(logSpy).not.toHaveBeenCalledWith(PROBE_LINE);
    });

    // (8) lazyConnect at build only: a build opens no socket.
    it("constructs with redisOptions.lazyConnect at build, and without it at runtime", async () => {
      vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://127.0.0.1:6399");
      createRedisRelayBusMock.mockResolvedValue(fakeBus(READY).bus);

      vi.stubEnv("NEXT_PHASE", BUILD_PHASE);
      await importRelayFresh();
      expect(lastOptions().redisOptions?.lazyConnect).toBe(true);
      expect(lastOptions().Redis).toBe(FakeIORedis);

      vi.stubEnv("NEXT_PHASE", "");
      await importRelayFresh();
      expect(lastOptions().redisOptions?.lazyConnect).toBeUndefined();
      expect(lastOptions().Redis).toBe(FakeIORedis);
    });

    // (9) The positive control CI requires in the build log.
    it("logs the probe line exactly once on a successful build-phase init", async () => {
      vi.stubEnv("NEXT_PHASE", BUILD_PHASE);
      vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://127.0.0.1:6399");
      // At build the lazy bus never connects, so it reads not-ready.
      createRedisRelayBusMock.mockResolvedValue(
        fakeBus({ state: "not-ready", pub: "wait", sub: "wait", lastError: null })
          .bus,
      );

      await importRelayFresh();

      const probeCalls = logSpy.mock.calls.filter(
        (c: unknown[]) => c.map(String).join(" ") === PROBE_LINE,
      );
      expect(probeCalls).toHaveLength(1);
    });

    it("logs no probe line at runtime", async () => {
      vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", "redis://127.0.0.1:6399");
      createRedisRelayBusMock.mockResolvedValue(fakeBus(READY).bus);

      await importRelayFresh();

      expect(logSpy).not.toHaveBeenCalledWith(PROBE_LINE);
    });
  });
});

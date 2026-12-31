/**
 * Tripwire: no emitter on the relay / rate-limiter Redis path may write the
 * Redis URL's password anywhere a log drain reads.
 *
 * Unlike the mocked redaction tests next to it, this runs the REAL `ioredis`
 * and the REAL `@qontinui/ui-bridge` SDK against a local TCP server that
 * answers every command with `-WRONGPASS`, which is the production failure
 * (finding 56d2bd32). It spies every output channel, including
 * `process.stdout/stderr.write` (what the container log captures, bypassing any
 * console spy) and the unhandled-rejection / uncaught-exception hooks, and
 * fails if a captured byte, including the `util.inspect` of any logged object,
 * carries the secret.
 *
 * Every case also asserts a CONTROL: the emitter produced at least one
 * captured line, so an empty capture can never read as "clean".
 *
 * Plan: 2026-11-15-relay-redis-password-leak-emitter-identified-and-fixed
 */
import net from "node:net";
import util from "node:util";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import { REDIS_URL_UNPARSEABLE_MESSAGE } from "./redis-url";

const SECRET = "SECRETPW123";

// Every real ioredis client the emitters construct, so each test can tear them
// down: a surviving client reconnects and emits into the NEXT test's capture.
const created = vi.hoisted(() => ({
  clients: [] as Array<{ disconnect(): void }>,
}));
vi.mock("ioredis", async (importOriginal) => {
  const real = await importOriginal<typeof import("ioredis")>();
  class Tracked extends real.default {
    constructor(...args: ConstructorParameters<typeof real.default>) {
      // @ts-expect-error forwarding an overloaded constructor
      super(...args);
      created.clients.push(this);
    }
    // ioredis builds a duplicate from its own base class, so without this the
    // relay bus's subscriber (`pub.duplicate()`) is never torn down: it retries
    // the closed port and its ECONNREFUSED takes a later test's one SDK warn.
    override duplicate(
      override?: Parameters<InstanceType<typeof real.default>["duplicate"]>[0]
    ) {
      return new Tracked({ ...this.options, ...override });
    }
  }
  return { ...real, default: Tracked };
});

type Server = { port: number; close: () => Promise<void> };

/** A TCP server that answers every RESP command with -WRONGPASS. */
async function startWrongPassServer(): Promise<Server> {
  const sockets = new Set<net.Socket>();
  const server = net.createServer((socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => undefined);
    socket.on("data", (buf) => {
      const commands = (buf.toString().match(/^\*\d+/gm) ?? []).length || 1;
      for (let i = 0; i < commands; i++) {
        socket.write(
          "-WRONGPASS invalid username-password pair or user is disabled.\r\n"
        );
      }
    });
  });
  await new Promise<void>((r) => server.listen(0, "127.0.0.1", r));
  const port = (server.address() as net.AddressInfo).port;
  return {
    port,
    close: () =>
      new Promise<void>((resolve) => {
        sockets.forEach((s) => s.destroy());
        server.close(() => resolve());
      }),
  };
}

/** Every output channel, recorded as text (inspect-expanded for objects). */
function installCapture() {
  const lines: string[] = [];
  const record = (...args: unknown[]) => {
    lines.push(
      args
        .map((a) =>
          typeof a === "string"
            ? a
            : util.inspect(a, { depth: 10, showHidden: true })
        )
        .join(" ")
    );
  };
  const restore: Array<() => void> = [];
  for (const m of ["log", "info", "warn", "error", "debug"] as const) {
    const spy = vi.spyOn(console, m).mockImplementation(record);
    restore.push(() => spy.mockRestore());
  }
  for (const stream of [process.stdout, process.stderr]) {
    const spy = vi.spyOn(stream, "write").mockImplementation(((
      chunk: unknown
    ) => {
      record(String(chunk));
      return true;
    }) as typeof stream.write);
    restore.push(() => spy.mockRestore());
  }
  const onRejection = (reason: unknown) => record("unhandledRejection", reason);
  const onUncaught = (err: unknown) => record("uncaughtException", err);
  process.on("unhandledRejection", onRejection);
  process.on("uncaughtException", onUncaught);
  restore.push(() => {
    process.off("unhandledRejection", onRejection);
    process.off("uncaughtException", onUncaught);
  });
  return {
    lines,
    text: () => lines.join("\n"),
    restore: () => restore.forEach((r) => r()),
  };
}

/** Wait until something was captured (or the budget runs out), then settle. */
async function settle(lines: string[], budgetMs = 6000) {
  const start = Date.now();
  while (lines.length === 0 && Date.now() - start < budgetMs) {
    await new Promise((r) => setTimeout(r, 50));
  }
  // Late emitters (retry storms, the second connection) land after the first.
  await new Promise((r) => setTimeout(r, 600));
}

type UrlCase = {
  name: string;
  make: (port: number) => string;
  parseable: boolean;
};
const URL_CASES: UrlCase[] = [
  {
    name: "scheme-less userinfo",
    make: (p) => `default:${SECRET}@127.0.0.1:${p}`,
    parseable: true,
  },
  {
    name: "redis:// userinfo",
    make: (p) => `redis://default:${SECRET}@127.0.0.1:${p}`,
    parseable: true,
  },
  {
    // Unencoded `/` in the password: ioredis/WHATWG mis-parse it (ERR_INVALID_URL).
    name: "unencoded / in the password",
    make: (p) => `default:SEC/RET@127.0.0.1:${p}`,
    parseable: false,
  },
];

function assertNoLeak(text: string) {
  expect(text).not.toContain(SECRET);
  expect(text).not.toContain("RET@");
  expect(text).not.toContain("SEC/RET");
}

/** How far the SDK-default-onError cases have moved `Date.now` (see there). */
let sdkClockShiftMs = 0;

describe.each(URL_CASES)("redis leak tripwire: $name", (urlCase) => {
  let server: Server;
  let capture: ReturnType<typeof installCapture>;

  beforeEach(async () => {
    vi.resetModules();
    server = await startWrongPassServer();
    vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", urlCase.make(server.port));
    vi.stubEnv("UI_BRIDGE_RELAY_REQUIRE_REDIS", "");
    capture = installCapture();
  });
  afterEach(async () => {
    created.clients.splice(0).forEach((c) => c.disconnect());
    capture.restore();
    vi.unstubAllEnvs();
    await server.close();
  });

  it("SDK createRedisRelayBus (default onError) never emits the password", async () => {
    // The SDK's default onError warns at most once a minute per PROCESS, from
    // module state that `vi.resetModules` does not reset (the SDK is an
    // external dependency), so a previous case's warn would silence this one
    // and leave the leak scan below with nothing to scan. Move this case's
    // clock past that window.
    sdkClockShiftMs += 120_000;
    const realNow = Date.now.bind(Date);
    const shift = sdkClockShiftMs;
    const nowSpy = vi.spyOn(Date, "now").mockImplementation(() => realNow() + shift);
    onTestFinished(() => nowSpy.mockRestore());
    const { createRedisRelayBus } = await import("@qontinui/ui-bridge/server");
    // The SDK imports no Redis client: the consumer injects its own (the
    // tracked real ioredis here, as relay.ts injects its static import).
    const { default: Redis } = await import("ioredis");
    const bus = await createRedisRelayBus(urlCase.make(server.port), {
      Redis,
    }).catch((e: unknown) => e);
    // The caller owns what it does with a rejection; the SDK must not have
    // logged the raw error either way. Let the failing AUTH replies arrive
    // (the bus resolves first, the SDK warns afterwards) before closing.
    await settle(capture.lines, urlCase.parseable ? 6000 : 300);
    if (bus && typeof (bus as { close?: unknown }).close === "function") {
      await (bus as { close: () => Promise<void> }).close();
    }
    if (urlCase.parseable) {
      // Teardown sees the publisher AND the subscriber the SDK duplicates off it.
      expect(created.clients).toHaveLength(2);
      // Control: a failing AUTH produced SDK output that is scanned below.
      expect(capture.text()).toMatch(/WRONGPASS/);
    } else {
      expect(bus).toBeInstanceOf(Error);
    }
    assertNoLeak(capture.text());
    if (bus instanceof Error) {
      // The rejection value itself is what relay.ts logs through safeRedisErrorText.
      const { safeRedisErrorText } = await import("./redis-redact");
      assertNoLeak(safeRedisErrorText(bus, [urlCase.make(server.port)]));
    }
  });

  it("frontend relay module import never emits the password", async () => {
    const mod = await import("./relay");
    await settle(capture.lines);
    // Control: the degraded/failure path wrote at least one line (an unparseable
    // URL writes the fixed message; a failing AUTH writes the init/onError line).
    // Control: the emitter's own marker, not merely "something was printed".
    expect(capture.text()).toMatch(
      urlCase.parseable ? /WRONGPASS/ : /not a parseable Redis URL/
    );
    if (!urlCase.parseable) {
      expect(mod.getRelayBusStatus()).toBe("in-memory-degraded");
      expect(capture.text()).toContain(REDIS_URL_UNPARSEABLE_MESSAGE);
    }
    assertNoLeak(capture.text());
  });

  it("rate limiter getClient never emits the password", async () => {
    const mod = await import("../../app/api/ui-bridge/[...path]/_rate-limit");
    const result = await mod.checkRateLimit("tripwire-user", "read");
    await settle(capture.lines);
    expect(result.redisOffline).toBe(true); // failed open
    expect(capture.text()).toMatch(
      urlCase.parseable ? /WRONGPASS/ : /not a parseable Redis URL/
    ); // control: the emitter's own marker
    if (!urlCase.parseable) {
      expect(capture.text()).toContain(REDIS_URL_UNPARSEABLE_MESSAGE);
    }
    assertNoLeak(capture.text());
  });
});

/**
 * Shapes ioredis 5.x reads as a UNIX SOCKET PATH (finding 57f04594, deployed
 * 8f90977): only `redis://` / `rediss://` count as a scheme, so anything else
 * gets `redis://` prepended and its pathname becomes `path`. Every failed
 * connect is then `connect ENOENT <path>`, with the password INSIDE the
 * message, and the limiter's `redis_error_failing_open` line carried it.
 *
 * Two independent layers are pinned, each on its own:
 *  - "refused up front": the classifier refuses the URL, so no client exists;
 *  - "classifier bypassed": the classifier is forced to accept, a real client
 *    produces the real ENOENT error, and the REDACTOR alone must hold.
 * The SDK's own default `onError` is not exercised here: qontinui-web always
 * passes its own (relay.ts), which routes through `safeRedisErrorText`.
 */
const SOCKET_SECRET = "SEC/RET123";
const SOCKET_PATH_CASES: Array<{
  name: string;
  make: (port: number) => string;
}> = [
  {
    name: "a KEY= prefix before the scheme",
    make: (p) =>
      `UI_BRIDGE_RELAY_REDIS_URL=rediss://default:${SECRET}@127.0.0.1:${p}`,
  },
  {
    name: "a quoted value",
    make: (p) => `"rediss://default:${SECRET}@127.0.0.1:${p}"`,
  },
  {
    name: "a non-redis scheme",
    make: (p) => `https://default:${SECRET}@127.0.0.1:${p}`,
  },
  {
    name: "a password whose first /-segment is a port",
    make: (p) => `default:1234/${SECRET}@127.0.0.1:${p}`,
  },
  {
    name: "a / password behind a KEY= prefix",
    make: (p) => `X=rediss://default:${SOCKET_SECRET}@127.0.0.1:${p}`,
  },
];

function assertNoSocketLeak(text: string) {
  assertNoLeak(text);
  expect(text).not.toContain("RET123");
}

describe.each(SOCKET_PATH_CASES)(
  "redis leak tripwire, socket-path shape: $name",
  (urlCase) => {
    let server: Server;
    let capture: ReturnType<typeof installCapture>;

    beforeEach(async () => {
      vi.resetModules();
      server = await startWrongPassServer();
      vi.stubEnv("UI_BRIDGE_RELAY_REDIS_URL", urlCase.make(server.port));
      vi.stubEnv("UI_BRIDGE_RELAY_REQUIRE_REDIS", "");
      capture = installCapture();
    });
    afterEach(async () => {
      created.clients.splice(0).forEach((c) => c.disconnect());
      capture.restore();
      vi.doUnmock("./redis-url");
      vi.unstubAllEnvs();
      await server.close();
    });

    it("refused up front: the limiter constructs no client and logs the fixed line", async () => {
      const mod = await import("../../app/api/ui-bridge/[...path]/_rate-limit");
      const result = await mod.checkRateLimit("tripwire-user", "read");
      await settle(capture.lines, 300);
      expect(result.redisOffline).toBe(true);
      expect(created.clients).toHaveLength(0);
      expect(capture.text()).toContain(REDIS_URL_UNPARSEABLE_MESSAGE); // control
      assertNoSocketLeak(capture.text());
    });

    it("refused up front: the relay degrades without constructing a client", async () => {
      const mod = await import("./relay");
      await settle(capture.lines, 300);
      expect(mod.getRelayBusStatus()).toBe("in-memory-degraded");
      expect(created.clients).toHaveLength(0);
      expect(capture.text()).toContain(REDIS_URL_UNPARSEABLE_MESSAGE); // control
      assertNoSocketLeak(capture.text());
    });

    it("classifier bypassed: the limiter's redis_error_failing_open line is redacted", async () => {
      vi.doMock("./redis-url", async (importOriginal) => ({
        ...(await importOriginal<typeof import("./redis-url")>()),
        isParseableRedisUrl: () => true,
      }));
      const mod = await import("../../app/api/ui-bridge/[...path]/_rate-limit");
      const result = await mod.checkRateLimit("tripwire-user", "read");
      await settle(capture.lines);
      expect(result.redisOffline).toBe(true);
      // Control: the real ioredis error reached the deployed log site.
      expect(capture.text()).toMatch(/redis_error_failing_open/);
      // ENOENT on Linux (production, CI); a `//x/y` socket path is a UNC path on
      // Windows, where the same failure reads `connect UNKNOWN`.
      expect(capture.text()).toMatch(/connect (ENOENT|UNKNOWN)/);
      assertNoSocketLeak(capture.text());
    });

    it("classifier bypassed: the relay's onError line is redacted", async () => {
      vi.doMock("./redis-url", async (importOriginal) => ({
        ...(await importOriginal<typeof import("./redis-url")>()),
        isParseableRedisUrl: () => true,
      }));
      await import("./relay");
      await settle(capture.lines);
      // Control: the real ioredis error reached relay.ts's onError site.
      expect(capture.text()).toMatch(/Redis relay bus (pub|sub) error/);
      expect(capture.text()).toMatch(/connect (ENOENT|UNKNOWN)/);
      assertNoSocketLeak(capture.text());
    });
  }
);

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { WS_BEARER_SUBPROTOCOL } from "@/lib/ws-bearer";
import { FakeWebSocket } from "./fake-web-socket";
import {
  createSyncWebSocketClient,
  type SyncWebSocketEvent,
} from "./sync-websocket";

const auth = vi.hoisted(() => ({
  accessToken: "token-1" as string | null,
  refreshToken: "refresh" as string | null,
  refresh: vi.fn(),
}));

vi.mock("@/services/service-factory", () => ({
  tokenManager: {
    getAccessToken: () => auth.accessToken,
    getRefreshToken: () => auth.refreshToken,
  },
  tokenRefreshService: { refreshWithOutcome: () => auth.refresh() },
}));

const PROJECT = "11111111-1111-4111-8111-111111111111";
const connected = {
  type: "CONNECTED",
  projectId: PROJECT,
  version: 4,
  activeLock: null,
};
/** Close reasons as the server words them: `<code>: <text>`. */
const REFUSED = "authentication_failed: Authentication failed";
const NO_PROJECT = "project_unavailable: Project not found or not accessible";
const wait = (ms: number) => vi.advanceTimersByTimeAsync(ms);
const dialled = () => FakeWebSocket.all.length;

function open() {
  const client = createSyncWebSocketClient();
  const events: SyncWebSocketEvent[] = [];
  client.onEvent((event) => events.push(event));
  client.connect(PROJECT);
  return { client, events };
}

beforeEach(() => {
  vi.useFakeTimers();
  FakeWebSocket.all = [];
  auth.accessToken = "token-1";
  auth.refreshToken = "refresh";
  auth.refresh.mockReset();
  auth.refresh.mockImplementation(async () => {
    auth.accessToken = "token-2";
    return "refreshed";
  });
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubEnv("NEXT_PUBLIC_WS_URL", "");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
});

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("the connection", () => {
  // backend/tests/test_project_sync_client_route.py asks the backend for it.
  it("dials the route the backend serves", () => {
    open();
    expect(FakeWebSocket.last.url).toBe(
      `wss://api.example.test/api/v1/ws/projects/${PROJECT}/sync`
    );
  });

  it("reads the token anew on every connect", async () => {
    open();
    expect(FakeWebSocket.last.protocols).toEqual([
      WS_BEARER_SUBPROTOCOL,
      "token-1",
    ]);
    FakeWebSocket.last.receive(connected);
    auth.accessToken = "renewed-elsewhere";
    FakeWebSocket.last.drop(1006);
    await wait(2_000);
    expect(FakeWebSocket.last.protocols).toEqual([
      WS_BEARER_SUBPROTOCOL,
      "renewed-elsewhere",
    ]);
    expect(auth.refresh).not.toHaveBeenCalled();
  });

  it("reports CONNECTED, and is connected from then on", () => {
    const { client, events } = open();
    expect(client.getConnectionState()).toBe("connecting");
    FakeWebSocket.last.receive(connected);
    expect(client.getConnectionState()).toBe("connected");
    expect(events).toEqual([connected]);
  });

  it("asked again for the same project keeps the socket", () => {
    const { client } = open();
    client.connect(PROJECT);
    FakeWebSocket.last.receive(connected);
    client.connect(PROJECT);
    expect(dialled()).toBe(1);
  });

  it("reports nothing of a project it has left", async () => {
    const { client, events } = open();
    const old = FakeWebSocket.last;
    client.connect("22222222-2222-4222-8222-222222222222");
    old.receive({ type: "VERSION_UPDATED", version: 9, source: "save" });
    old.drop(1006);
    await wait(120_000);
    expect(events).toEqual([]);
    expect(old.closed).toBe(true);
    expect(
      FakeWebSocket.all.filter(({ url }) => url.includes(PROJECT))
    ).toEqual([old]);
  });
});

describe("liveness", () => {
  it("stays open over 5 minutes of a PING every 25 s", async () => {
    const { client, events } = open();
    const socket = FakeWebSocket.last;
    socket.receive(connected);
    for (let elapsed = 0; elapsed < 5 * 60_000; elapsed += 25_000) {
      await wait(25_000);
      socket.receive({ type: "PING" });
    }
    expect(dialled()).toBe(1);
    expect(socket.closed).toBe(false);
    expect(client.getConnectionState()).toBe("connected");
    expect(socket.sent).toEqual(Array(12).fill({ type: "PONG" }));
    expect(events).toEqual([connected]);
  });

  it("replaces a socket after 60 s without a message", async () => {
    open();
    const socket = FakeWebSocket.last;
    socket.receive(connected);
    await wait(59_000);
    expect(socket.closed).toBe(false);
    await wait(1_000);
    expect(socket.closed).toBe(true);
    await wait(2_000);
    expect(dialled()).toBe(2);
  });
});

describe("a closed socket", () => {
  it.each([REFUSED, "authentication_required: Authentication required"])(
    "1008 %s: one more try with a refreshed token, then stops",
    async (reason) => {
      const { client } = open();
      FakeWebSocket.last.drop(1008, reason);
      await wait(0);
      expect(auth.refresh).toHaveBeenCalledTimes(1);
      expect(dialled()).toBe(2);
      expect(FakeWebSocket.last.protocols?.[1]).toBe("token-2");

      FakeWebSocket.last.drop(1008, reason);
      await wait(600_000);
      expect(auth.refresh).toHaveBeenCalledTimes(1);
      expect(dialled()).toBe(2);
      expect(client.getConnectionState()).toBe("stopped");
    }
  );

  it.each(["invalid_project_id: Invalid project ID format", NO_PROJECT])(
    "1008 %s: stops",
    async (reason) => {
      const { client } = open();
      FakeWebSocket.last.drop(1008, reason);
      await wait(600_000);
      expect(dialled()).toBe(1);
      expect(auth.refresh).not.toHaveBeenCalled();
      expect(client.getConnectionState()).toBe("stopped");
    }
  );

  it("a refresh that could not be checked is tried again later", async () => {
    auth.refresh.mockResolvedValueOnce("transient");
    open();
    FakeWebSocket.last.drop(1008, REFUSED);
    await wait(0);
    expect(dialled()).toBe(1);
    await wait(2_000);
    expect(dialled()).toBe(2);
    FakeWebSocket.last.drop(1008, REFUSED);
    await wait(0);
    expect(FakeWebSocket.last.protocols?.[1]).toBe("token-2");
  });

  it("without a refresh token it ends no session: it stops", async () => {
    auth.refreshToken = null;
    const { client } = open();
    FakeWebSocket.last.drop(1008, REFUSED);
    await wait(600_000);
    expect(auth.refresh).not.toHaveBeenCalled();
    expect(client.getConnectionState()).toBe("stopped");
  });

  it("a session that ended stops it", async () => {
    auth.refresh.mockResolvedValue("expired");
    const { client } = open();
    FakeWebSocket.last.drop(1008, REFUSED);
    await wait(600_000);
    expect(dialled()).toBe(1);
    expect(client.getConnectionState()).toBe("stopped");
  });

  it("left while the token is refreshed, it does not dial", async () => {
    let refreshed = (_: string) => {};
    auth.refresh.mockReturnValue(
      new Promise<string>((resolve) => (refreshed = resolve))
    );
    const { client } = open();
    FakeWebSocket.last.drop(1008, REFUSED);
    client.disconnect();
    refreshed("refreshed");
    await wait(60_000);
    expect(dialled()).toBe(1);
    expect(client.getConnectionState()).toBe("disconnected");
  });

  it("starts again when it is asked to after it stopped", () => {
    const { client } = open();
    FakeWebSocket.last.drop(1008, NO_PROJECT);
    client.connect(PROJECT);
    expect(dialled()).toBe(2);
  });

  it.each([
    [1013, "authentication_unavailable: Please try again"],
    [1006, ""],
    [1011, ""],
    [1008, "something_new: A later server"],
  ])(
    "%i %s: retries without limit, at most 60 s apart",
    async (code, reason) => {
      open();
      const waits: number[] = [];
      for (let tries = 1; tries <= 20; tries++) {
        // Accepted before it is refused, as the server does.
        FakeWebSocket.last.onopen?.();
        FakeWebSocket.last.drop(code, reason);
        let waited = 0;
        while (dialled() === tries) {
          await wait(250);
          waited += 250;
          expect(waited).toBeLessThanOrEqual(60_250);
        }
        waits.push(waited);
      }
      expect(waits[0]).toBeLessThanOrEqual(1_250);
      expect(Math.min(...waits.slice(8))).toBeGreaterThanOrEqual(30_000);
      expect(auth.refresh).not.toHaveBeenCalled();
    }
  );

  it("does not make every client come back at the same moment", async () => {
    const gaps = [0, 0.999].map((random) => {
      vi.spyOn(Math, "random").mockReturnValue(random);
      const timer = vi.spyOn(globalThis, "setTimeout");
      open();
      FakeWebSocket.last.drop(1006);
      const delay = timer.mock.calls.at(-1)![1];
      vi.restoreAllMocks();
      return delay;
    });
    expect(gaps[0]).not.toBe(gaps[1]);
  });
});

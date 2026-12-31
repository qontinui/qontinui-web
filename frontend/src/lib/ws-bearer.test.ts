import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { apiClient } from "@/lib/api-client";
import { RunnerWebSocket } from "@/lib/runner-websocket";
import { createSyncWebSocketClient } from "@/lib/sync/sync-websocket";
import { WebSocketCollaborationService } from "@/services/collaboration/websocket-collaboration-service";
import { ExecutionWebSocket } from "@/services/execution-websocket";
import { tokenManager } from "@/services/service-factory";
import { WS_BEARER_SUBPROTOCOL, openBearerWebSocket } from "./ws-bearer";

/**
 * The bearer rides `Sec-WebSocket-Protocol`, never the URL: every proxy layer
 * logs a URL. Pins the opener and each non-React client that calls it.
 */

const TOKEN = "header.pay-load_1.signature";
const opened: { url: string; protocols?: string[] }[] = [];
const sockets: FakeWebSocket[] = [];

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  onmessage: ((event: { data: string }) => void) | null = null;
  onclose: ((event: { code: number; reason: string }) => void) | null = null;
  constructor(url: string, protocols?: string[]) {
    opened.push({ url, protocols });
    sockets.push(this);
  }
  send() {}
  close() {}
}

beforeEach(() => {
  opened.length = 0;
  sockets.length = 0;
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubEnv("NEXT_PUBLIC_WS_URL", "");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("openBearerWebSocket", () => {
  it("offers the marker, then the token", () => {
    openBearerWebSocket("wss://h/x", TOKEN);
    expect(opened).toEqual([
      { url: "wss://h/x", protocols: ["qontinui.bearer", TOKEN] },
    ]);
  });

  it.each([null, undefined, ""])("offers no subprotocol for %j", (token) => {
    openBearerWebSocket("wss://h/x", token);
    expect(opened).toEqual([{ url: "wss://h/x", protocols: undefined }]);
  });

  it("refuses an illegal subprotocol without quoting the token", () => {
    const bad = "sec ret,value";
    let message = "";
    try {
      openBearerWebSocket("wss://h/x", bad);
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).toContain("cannot be sent as a WebSocket subprotocol");
    expect(message).not.toContain(bad);
    expect(opened).toEqual([]);
  });
});

describe("every client opens with the subprotocol bearer and a token-free URL", () => {
  const clients: [string, () => unknown][] = [
    [
      "RunnerWebSocket",
      () => new RunnerWebSocket({ url: "wss://h/r", token: TOKEN }).connect(),
    ],
    [
      "ExecutionWebSocket",
      () =>
        new ExecutionWebSocket(
          { url: "wss://h/e", authToken: TOKEN },
          {}
        ).connect(),
    ],
    [
      "sync client",
      () => {
        vi.spyOn(tokenManager, "getAccessToken").mockReturnValue(TOKEN);
        createSyncWebSocketClient().connect("p1");
      },
    ],
    [
      "WebSocketCollaborationService",
      () => {
        void new WebSocketCollaborationService({
          projectId: "p1",
          token: TOKEN,
        }).connect();
      },
    ],
    [
      "apiClient.openRunnerStatusWebSocket",
      () => {
        vi.spyOn(apiClient, "getWebSocketToken").mockResolvedValue(TOKEN);
        return apiClient.openRunnerStatusWebSocket();
      },
    ],
  ];

  it.each(clients)("%s", async (_name, open) => {
    await open();
    expect(opened).toHaveLength(1);
    expect(opened[0]?.protocols).toEqual([WS_BEARER_SUBPROTOCOL, TOKEN]);
    expect(opened[0]?.url).not.toContain(TOKEN);
    expect(opened[0]?.url).not.toContain("token=");
  });
});

describe("ExecutionWebSocket reconnect", () => {
  afterEach(() => vi.useRealTimers());

  it.each([
    ["wss://h/e", "wss://h/e?last_event_id=ev%261"],
    ["wss://h/e?a=1", "wss://h/e?a=1&last_event_id=ev%261"],
  ])("replays from the last event over %s", async (url, expected) => {
    vi.useFakeTimers();
    const socket = new ExecutionWebSocket({ url, authToken: TOKEN });
    socket.connect();
    sockets[0]?.onmessage?.({
      data: JSON.stringify({ type: "log", event_id: "ev&1", timestamp: 0 }),
    });
    sockets[0]?.onclose?.({ code: 1006, reason: "" });
    await vi.advanceTimersByTimeAsync(60_000);
    socket.disconnect();
    expect(opened[1]).toEqual({
      url: expected,
      protocols: [WS_BEARER_SUBPROTOCOL, TOKEN],
    });
  });
});

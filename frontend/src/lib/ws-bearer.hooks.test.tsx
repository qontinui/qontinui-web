/**
 * The React openers carry the bearer as `["qontinui.bearer", token]` and keep
 * it out of the URL. `useChatWebSocket` and `useDeviceStatusStream` pin the
 * same in their own test files; the non-React clients are in
 * `ws-bearer.test.ts`.
 */

import { render, renderHook, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const TOKEN = "header.payload.signature";

vi.mock("@/services/service-factory", () => ({
  httpClient: {
    fetch: async () => new Response("{}", { status: 200 }),
    getWebSocketToken: async () => TOKEN,
  },
  runnerService: { getRunners: async () => [] },
  authService: { tokenManager: { getAccessToken: () => TOKEN } },
}));

import { useCiStatusStream } from "@/components/operations/useCiStatusStream";
import { useMergePipelineData } from "@/components/operations/useMergePipelineData";
import { RealtimeConnectionsProvider } from "@/contexts/realtime-connections-context";
import { useAnnotationSync } from "@/hooks/useAnnotationSync";

const opened: { url: string; protocols?: string[] }[] = [];

class FakeWebSocket {
  static readonly CONNECTING = 0;
  static readonly OPEN = 1;
  static readonly CLOSING = 2;
  static readonly CLOSED = 3;
  readyState = FakeWebSocket.CONNECTING;
  constructor(url: string, protocols?: string[]) {
    opened.push({ url, protocols });
  }
  send() {}
  close() {}
}

beforeEach(() => {
  opened.length = 0;
  vi.stubGlobal("WebSocket", FakeWebSocket);
  vi.stubEnv("NEXT_PUBLIC_WS_URL", "");
  vi.stubEnv("NEXT_PUBLIC_API_URL", "https://api.example.test");
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.unstubAllEnvs();
});

describe("React WebSocket openers", () => {
  const openers: [string, string, () => unknown][] = [
    [
      "useCiStatusStream",
      "/operations/ci-status/ws",
      () => renderHook(() => useCiStatusStream()),
    ],
    [
      "useMergePipelineData",
      "/operations/coord-events/ws?subscribe=merge",
      () => renderHook(() => useMergePipelineData()),
    ],
    [
      "useAnnotationSync",
      "/api/v1/ws/annotations/set-1",
      () => renderHook(() => useAnnotationSync("set-1")),
    ],
    [
      "RealtimeConnectionsProvider",
      "/api/v1/runners/status",
      () =>
        render(
          <RealtimeConnectionsProvider>{null}</RealtimeConnectionsProvider>
        ),
    ],
  ];

  it.each(openers)("%s", async (_name, urlEnd, mount) => {
    mount();
    await waitFor(() => expect(opened.length).toBeGreaterThan(0));
    for (const { url, protocols } of opened) {
      expect(protocols).toEqual(["qontinui.bearer", TOKEN]);
      expect(url.endsWith(urlEnd)).toBe(true);
      expect(url).not.toContain(TOKEN);
    }
  });
});

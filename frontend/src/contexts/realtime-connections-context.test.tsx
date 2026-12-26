/**
 * RealtimeConnectionsProvider — what counts as a reachable runner.
 *
 * The backend's `initial_state` frame carries EVERY paired runner, offline ones
 * included, while `runners` promises reachable ones only.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";

const getRunnersMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  runnerService: {
    getRunners: (...args: unknown[]) => getRunnersMock(...args),
  },
  httpClient: { getWebSocketToken: async () => "token" },
}));

const socket: {
  onmessage: ((event: { data: string }) => void) | null;
  close: () => void;
} = { onmessage: null, close: () => {} };
vi.mock("@/lib/ws-bearer", () => ({
  openBearerWebSocket: () => socket,
}));

import {
  RealtimeConnectionsProvider,
  useRealtimeConnectionsContext,
} from "./realtime-connections-context";

function Probe() {
  const { runners } = useRealtimeConnectionsContext();
  return <output>{runners.map((r) => r.id).join(",")}</output>;
}

describe("RealtimeConnectionsProvider", () => {
  beforeEach(() => {
    socket.onmessage = null;
    getRunnersMock.mockReset();
    getRunnersMock.mockResolvedValue([]);
  });

  it("keeps only reachable runners from initial_state", async () => {
    render(
      <RealtimeConnectionsProvider>
        <Probe />
      </RealtimeConnectionsProvider>
    );
    await waitFor(() => expect(socket.onmessage).not.toBeNull());

    act(() =>
      socket.onmessage?.({
        data: JSON.stringify({
          type: "initial_state",
          runners: [
            { id: "off", derivedStatus: "offline", wsConnected: false },
            { id: "on", derivedStatus: "healthy", wsConnected: true },
          ],
        }),
      })
    );

    expect(screen.getByRole("status").textContent).toBe("on");
  });
});

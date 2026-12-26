/**
 * RunnersPage — every "online" number on the page agrees, and the Session
 * History tab renders inside the page.
 *
 * The page is mounted as the app mounts it: under the real realtime provider,
 * whose `initial_state` frame carries every paired runner, offline ones too.
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";

const DEVICES = [
  ["1", "healthy"],
  ["2", "degraded"],
  ["3", "offline"],
  ["4", "offline"],
].map(([id, derivedStatus]) => ({
  id: id.repeat(32),
  userId: "33333333-3333-3333-3333-333333333333",
  name: `box-${id}`,
  hostname: "host.local",
  port: 9876,
  capabilities: [],
  derivedStatus,
  lastHeartbeat: null,
  wsConnected: derivedStatus === "healthy",
  createdAt: "2026-09-01T00:00:00Z",
  instances: [],
  tenant_bindings: null,
}));

const HISTORY = {
  connections: [
    {
      id: 1,
      device_id: DEVICES[0].id,
      user_id: DEVICES[0].userId,
      connected_at: "2026-12-01T00:00:00Z",
      disconnected_at: "2026-12-01T01:00:00Z",
      duration_seconds: 3600,
      ip_address: "10.0.0.1",
      project_id: null,
      session_id: null,
    },
  ],
  total: 1,
};

vi.mock("@/services/service-factory", async () => {
  const { RunnerService } = await import("@/services/runner-service");
  return {
    runnerService: new RunnerService({
      fetch: async (url: string) => ({
        ok: true,
        json: async () =>
          url.includes("/devices/connections") ? HISTORY : DEVICES,
      }),
    } as never),
    httpClient: { getWebSocketToken: async () => "token" },
  };
});

const socket: {
  onmessage: ((event: { data: string }) => void) | null;
  close: () => void;
} = { onmessage: null, close: () => {} };
vi.mock("@/lib/ws-bearer", () => ({ openBearerWebSocket: () => socket }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn() }) }));
vi.mock("@/hooks/usePageSpecs", () => ({ usePageSpecs: () => {} }));
vi.mock("@/lib/ui-bridge/use-discovered-specs", () => ({
  useDiscoveredSpec: () => null,
}));
vi.mock("@/components/operations/useDeviceStatusStream", () => ({
  useDeviceStatusStream: () => ({ byHostname: new Map() }),
}));
vi.mock("@/lib/api/device_credentials", () => ({
  getDeviceCredentialOverview: async () => ({ devices: [] }),
  authorizeDeviceRedeem: vi.fn(),
  revokeDeviceMachineCredential: vi.fn(),
}));

import { RealtimeConnectionsProvider } from "@/contexts/realtime-connections-context";
import RunnersPage from "./page";

async function renderPage() {
  render(
    <QueryClientProvider client={new QueryClient()}>
      <RealtimeConnectionsProvider>
        <RunnersPage />
      </RealtimeConnectionsProvider>
    </QueryClientProvider>
  );
  await waitFor(() => expect(socket.onmessage).not.toBeNull());
  act(() =>
    socket.onmessage?.({
      data: JSON.stringify({ type: "initial_state", runners: DEVICES }),
    })
  );
  await screen.findByText("box-4");
}

describe("RunnersPage", () => {
  beforeEach(() => {
    socket.onmessage = null;
  });

  it("agrees on the online count in the header, the tab, the badges and the filter", async () => {
    await renderPage();

    expect(screen.getByText("2 Online")).toBeInTheDocument();
    expect(screen.getByRole("tab", { name: /Devices/ })).toHaveTextContent(
      "Devices2"
    );
    expect(screen.getAllByText("Online")).toHaveLength(2);

    await userEvent.click(screen.getByRole("switch", { name: "Online only" }));
    expect(screen.getAllByText(/^box-/).map((e) => e.textContent)).toEqual([
      "box-1",
      "box-2",
    ]);
  });

  it("opens Session History on the served rows", async () => {
    await renderPage();

    await userEvent.click(screen.getByRole("tab", { name: /Session History/ }));

    expect(
      await screen.findByText("1h", {}, { timeout: 5000 })
    ).toBeInTheDocument();
    expect(screen.getByText("box-1")).toBeInTheDocument();
  });
});

/**
 * RunnersPage — every "online" number on the page agrees, and the Session
 * History tab renders inside the page.
 *
 * The page is mounted as the app mounts it: inside the real authenticated
 * layout, which supplies the realtime connections. Their `initial_state` frame
 * carries every paired runner, offline ones too. The layout's other providers
 * and its chrome are stand-ins.
 */

import type { ReactNode } from "react";
import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { retryQuery } from "@/lib/providers/query-retry";

/** A provider faked to render its children and nothing else. */
const passThrough = vi.hoisted(
  () =>
    ({ children }: { children?: unknown }) =>
      children ?? null
);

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

/** What `GET /devices` answers; null makes it fail. */
let served: typeof DEVICES | null = DEVICES;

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
      fetch: async (url: string) => {
        if (url.includes("/devices/connections"))
          return { ok: true, json: async () => HISTORY };
        return {
          ok: served !== null,
          status: served === null ? 500 : 200,
          statusText: "",
          json: async () => served,
        };
      },
    } as never),
    httpClient: { getWebSocketToken: async () => "token" },
  };
});

const socket: {
  onmessage: ((event: { data: string }) => void) | null;
  close: () => void;
} = { onmessage: null, close: () => {} };
vi.mock("@/lib/ws-bearer", () => ({ openBearerWebSocket: () => socket }));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/runners",
  useSearchParams: () => new URLSearchParams(),
}));

// The layout around the page: signed in, with everything but the realtime
// connections standing aside.
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: { email: "owner@example.test" }, loading: false }),
}));
vi.mock("next/dynamic", () => ({ default: () => () => null }));
vi.mock("@/components/CloudProviders", () => ({ CloudProviders: passThrough }));
vi.mock("@/contexts/organization-context", () => ({
  OrganizationProvider: passThrough,
}));
vi.mock("@/contexts/active-runner-context", () => ({
  ActiveRunnerProvider: passThrough,
}));
vi.mock("@/contexts/tenant-context", () => ({
  TenantProvider: passThrough,
  useOptionalTenant: () => null,
}));
vi.mock("@/contexts/sidebar-context", () => ({
  SidebarProvider: passThrough,
  useSidebar: () => ({ preferredCollapsed: false }),
}));
vi.mock("@/contexts/product-mode-context", () => ({
  ProductModeProvider: passThrough,
}));
vi.mock("@/contexts/advanced-automation-context", () => ({
  AdvancedAutomationProvider: passThrough,
}));
vi.mock("@/contexts/automation-context/AutomationProviderV2", () => ({
  AutomationProvider: passThrough,
}));
vi.mock("@/contexts/tab-state-context", () => ({
  TabStateProvider: passThrough,
}));
vi.mock("@/components/offline/AppInitializer", () => ({
  AppInitializer: passThrough,
}));
vi.mock("@/components/helper-portal/HelperRedirectGate", () => ({
  HelperRedirectGate: () => null,
}));
vi.mock("@/components/navigation/MobileTopBar", () => ({
  MobileTopBar: () => null,
}));

vi.mock("@/hooks/usePageSpecs", () => ({ usePageSpecs: () => {} }));
vi.mock("@/lib/ui-bridge/use-discovered-specs", () => ({
  useDiscoveredSpec: () => null,
}));
vi.mock("@/components/operations/useDeviceStatusStream", () => ({
  useDeviceStatusStream: () => ({
    byHostname: new Map(),
    byDeviceId: new Map(),
    error: null,
    everSeeded: true,
  }),
}));
vi.mock("@/lib/api/device_credentials", () => ({
  getDeviceCredentialOverview: async () => ({ devices: [] }),
  authorizeDeviceRedeem: vi.fn(),
  revokeDeviceMachineCredential: vi.fn(),
}));

import { useRealtimeConnections } from "@/hooks/useRealtimeConnections";
import AppLayout from "../layout";
import RunnersPage from "./page";

/** Any page that asks the layout which runners it can reach. */
function ReachableRunners() {
  const { runners } = useRealtimeConnections();
  return (
    <output aria-label="reachable">{`reachable: ${runners.map((r) => r.name).join()}`}</output>
  );
}

function push(message: unknown) {
  act(() => socket.onmessage?.({ data: JSON.stringify(message) }));
}

async function renderInLayout(page: ReactNode) {
  render(
    <QueryClientProvider
      client={
        new QueryClient({ defaultOptions: { queries: { retry: retryQuery } } })
      }
    >
      <AppLayout>{page}</AppLayout>
    </QueryClientProvider>
  );
  await waitFor(() => expect(socket.onmessage).not.toBeNull());
  push({ type: "initial_state", runners: DEVICES });
}

async function renderPage() {
  await renderInLayout(<RunnersPage />);
  await screen.findByText("box-4");
}

describe("RunnersPage", () => {
  beforeEach(() => {
    socket.onmessage = null;
    served = DEVICES;
  });

  it("re-reads the devices when a runner disconnects, and drops the count when that fails", async () => {
    await renderPage();
    expect(screen.getByText("2 Online")).toBeInTheDocument();

    // A closed socket beside a fresh heartbeat is served as `degraded`, which
    // still counts as reachable; the box is offline once that heartbeat ages.
    const degraded = screen.queryAllByText("Degraded").length;
    const box1 = (derivedStatus: string) =>
      DEVICES.map((d) =>
        d.name === "box-1" ? { ...d, derivedStatus, wsConnected: false } : d
      );
    served = box1("degraded");
    push({ type: "runner_disconnected", runner_id: DEVICES[0].id });
    await waitFor(() =>
      expect(screen.getAllByText("Degraded")).toHaveLength(degraded + 1)
    );
    expect(screen.getByText("2 Online")).toBeInTheDocument();

    served = box1("offline");
    push({ type: "runner_disconnected", runner_id: DEVICES[1].id });
    expect(await screen.findByText("1 Online")).toBeInTheDocument();

    served = null;
    push({ type: "initial_state", runners: DEVICES });
    expect(
      await screen.findByText("Failed to Load Devices", {}, { timeout: 5000 })
    ).toBeInTheDocument();
    expect(screen.queryByText("1 Online")).toBeNull();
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

describe("the layout every page sits in", () => {
  it("offers a page only the reachable runners", async () => {
    socket.onmessage = null;
    served = DEVICES;
    await renderInLayout(<ReachableRunners />);

    expect(screen.getByLabelText("reachable")).toHaveTextContent(
      /^reachable: box-1,box-2$/
    );
  });
});

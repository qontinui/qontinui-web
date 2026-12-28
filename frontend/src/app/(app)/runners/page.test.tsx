/**
 * RunnersPage — the tally follows the served devices, the URL names the tab,
 * and the Session History tab renders inside the page.
 *
 * The page is mounted as the app mounts it: inside the real authenticated
 * layout, which supplies the realtime connections. Their `initial_state` frame
 * carries every paired runner, offline ones too. The layout's other providers
 * and its chrome are stand-ins.
 */

import { useSyncExternalStore, type ReactNode } from "react";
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
  lastHeartbeat: "2026-12-01T00:00:00Z",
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
/** The page's query string, as the app router would hold it. */
let query = "";
const urlWatchers = new Set<() => void>();
const watchUrl = (watcher: () => void) => {
  urlWatchers.add(watcher);
  return () => urlWatchers.delete(watcher);
};
const navigate = (url: string) => {
  query = url.split("?")[1] ?? "";
  urlWatchers.forEach((watcher) => watcher());
};
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: navigate }),
  usePathname: () => "/runners",
  useSearchParams: () =>
    new URLSearchParams(useSyncExternalStore(watchUrl, () => query)),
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

const count = (kind: string) =>
  screen.getByTestId(`devices-tally-${kind}`).querySelector(".font-mono")!
    .textContent;

describe("RunnersPage", () => {
  beforeEach(() => {
    socket.onmessage = null;
    served = DEVICES;
    query = "";
  });

  it("re-reads the devices when a runner disconnects, and marks the counts when that fails", async () => {
    await renderPage();
    const counts = () => ["healthy", "degraded", "offline"].map(count);
    expect(counts()).toEqual(["1", "1", "2"]);

    // A closed socket beside a fresh heartbeat is served as `degraded`; the box
    // is offline once that heartbeat ages.
    const box1 = (derivedStatus: string) =>
      DEVICES.map((d) =>
        d.name === "box-1" ? { ...d, derivedStatus, wsConnected: false } : d
      );
    served = box1("degraded");
    push({ type: "runner_disconnected", runner_id: DEVICES[0].id });
    await waitFor(() => expect(counts()).toEqual(["0", "2", "2"]));

    served = box1("offline");
    push({ type: "runner_disconnected", runner_id: DEVICES[1].id });
    await waitFor(() => expect(counts()).toEqual(["0", "1", "3"]));

    served = null;
    push({ type: "initial_state", runners: DEVICES });
    expect(
      await screen.findByText(/last refresh failed/, {}, { timeout: 5000 })
    ).toBeInTheDocument();
    expect(counts()).toEqual(["0*", "1*", "3*"]);
    expect(screen.getByText("box-4")).toBeInTheDocument();
  });

  it("has one page heading and no way back to a dashboard", async () => {
    await renderPage();
    expect(
      screen.getAllByRole("heading", { level: 1 }).map((h) => h.textContent)
    ).toEqual(["Manage Runners"]);
    expect(screen.queryByText(/Back to Dashboard/)).toBeNull();
  });

  it("opens the tab the URL names and writes the tab to the URL", async () => {
    query = "tab=pair&from=chat";
    await renderInLayout(<RunnersPage />);
    expect(screen.getByRole("tab", { name: "Pair a runner" })).toHaveAttribute(
      "aria-selected",
      "true"
    );
    expect(screen.getByTestId("pair-code-generate-button")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("tab", { name: "Session History" }));
    expect(query).toBe("tab=history&from=chat");
    await userEvent.click(screen.getByRole("tab", { name: "Devices" }));
    expect(query).toBe("from=chat");
    expect(await screen.findByText("box-4")).toBeInTheDocument();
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

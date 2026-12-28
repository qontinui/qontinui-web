/**
 * RegisteredDevicesList — the per-runner credential panel on the `/runners`
 * Devices tab (plan
 * `2026-09-26-authenticate-and-perpetually-renew-a-specific-runner-from-qontinui-web`
 * Phases 1, 2.4 and 4).
 *
 * What this pins, on the NEW surface rather than on the devops page:
 *
 * 1. A device with no coord `device_status` row (never reported, or pruned
 *    after an hour) renders `credential unknown` — never live/authenticated.
 *    Same for a row past its staleness bound. Devices sharing a hostname each
 *    read their own report, and a missing one says why it is missing.
 * 2. Authenticate calls the path-scoped authorize route and then says
 *    PENDING, never success — a 202 records an authorization, it does not
 *    observe the runner re-authenticating.
 * 3. Revoke goes through a confirmation and calls the revoke route for that
 *    device; its copy says "renews automatically until revoked".
 * 4. An absent overview row reads the machine key as UNKNOWN, not "none".
 * 5. A key past its expiry reads expired, never "held — renews automatically".
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, within, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import type { RegisteredDevice } from "@/types/runner";
import type { DeviceStatus } from "@/components/operations/types";
import type { DeviceCredentialOverviewRow } from "@/lib/api/device_credentials";

const getRunnersMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  runnerService: {
    getRunners: (...args: unknown[]) => getRunnersMock(...args),
  },
}));

let statusRows = new Map<string, DeviceStatus>();
/** The stream's fleet read: what failed, and whether one ever settled. */
let streamError: string | null = null;
let everSeeded = true;
vi.mock("@/components/operations/useDeviceStatusStream", () => ({
  useDeviceStatusStream: () => ({
    byHostname: statusRows,
    byDeviceId: new Map(
      [...statusRows.values()].map((row) => [row.device_id, row])
    ),
    error: streamError,
    everSeeded,
  }),
}));
let activeTenantId: string | null = null;
vi.mock("@/contexts/tenant-context", () => ({
  useOptionalTenant: () => ({ activeTenantId }),
}));

const overviewMock = vi.fn();
const authorizeMock = vi.fn();
const revokeMock = vi.fn();
vi.mock("@/lib/api/device_credentials", () => ({
  getDeviceCredentialOverview: (...a: unknown[]) => overviewMock(...a),
  authorizeDeviceRedeem: (...a: unknown[]) => authorizeMock(...a),
  revokeDeviceMachineCredential: (...a: unknown[]) => revokeMock(...a),
}));

vi.mock("@/hooks/useRunners", async () => {
  const actual =
    await vi.importActual<typeof import("@/hooks/useRunners")>(
      "@/hooks/useRunners"
    );
  return {
    ...actual,
    useDeleteRunner: () => ({ mutateAsync: vi.fn(), isPending: false }),
  };
});
vi.mock("sonner", () => ({
  toast: { warning: vi.fn(), error: vi.fn(), success: vi.fn() },
}));
// jsdom cannot produce a trusted click; the synthetic-click gate is covered by
// destructive-button.test.tsx. Here we test the route the confirm calls.
vi.mock("@/components/ui/destructive-button", () => ({
  isSyntheticClick: () => false,
  DestructiveButton: (props: Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
}));

import { RegisteredDevicesList } from "./RegisteredDevicesList";

const DEVICE_A = "aaaaaaaa-1111-4111-8111-aaaaaaaaaaaa";
const DEVICE_B = "bbbbbbbb-2222-4222-8222-bbbbbbbbbbbb";

function device(id: string, hostname: string): RegisteredDevice {
  return {
    id,
    userId: "33333333-3333-3333-3333-333333333333",
    name: `runner-${hostname}`,
    hostname,
    port: 9876,
    capabilities: [],
    derivedStatus: "offline",
    lastHeartbeat: "2026-12-01T00:00:00Z",
    wsConnected: false,
    createdAt: "2026-09-01T00:00:00Z",
    instances: [],
    tenant_bindings: null,
  } as RegisteredDevice;
}

function statusRow(
  deviceId: string,
  hostname: string,
  bag: Record<string, unknown>,
  updatedAt: string
): DeviceStatus {
  return {
    device_id: deviceId,
    hostname,
    current_task: null,
    current_repo: null,
    current_branch: null,
    free_text: null,
    details: { coord_credential: bag },
    tenant_id: null,
    updated_at: updatedAt,
  };
}

function overviewRow(
  deviceId: string,
  over: Partial<DeviceCredentialOverviewRow> = {}
): DeviceCredentialOverviewRow {
  return {
    device_id: deviceId,
    hostname: null,
    machine_key: { present: false, expires_at: null, revoked_at: null },
    credential_revoked_at: null,
    pending_redeem: null,
    ...over,
  };
}

function renderList() {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  });
  return render(
    <QueryClientProvider client={client}>
      <RegisteredDevicesList />
    </QueryClientProvider>
  );
}

async function rowFor(deviceId: string): Promise<HTMLElement> {
  await screen.findAllByTestId("device-row");
  const row = screen
    .getAllByTestId("device-row")
    .find((r) => r.getAttribute("data-device-id") === deviceId);
  if (!row) throw new Error(`no row for ${deviceId}`);
  return row;
}

const toggle = (row: HTMLElement) =>
  row.querySelector<HTMLElement>("[data-console-row]")!;

/** Open the device's row if it is closed, and return its credential panel. */
async function panelFor(deviceId: string): Promise<HTMLElement> {
  const row = await rowFor(deviceId);
  if (toggle(row).getAttribute("aria-expanded") !== "true")
    act(() => toggle(row).click());
  return within(row).getByTestId("device-credential-panel");
}

function postureOf(panel: HTMLElement): HTMLElement {
  return within(panel).getByTestId("device-credential-posture");
}

describe("RegisteredDevicesList credential panel", () => {
  beforeEach(() => {
    getRunnersMock.mockReset();
    overviewMock.mockReset();
    authorizeMock.mockReset();
    revokeMock.mockReset();
    statusRows = new Map();
    streamError = null;
    everSeeded = true;
    activeTenantId = null;
  });

  it("renders UNKNOWN — never live — when a device has no posture row", async () => {
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({ devices: [overviewRow(DEVICE_A)] });

    renderList();
    const panel = await panelFor(DEVICE_A);
    const posture = postureOf(panel);

    expect(posture).toHaveAttribute("data-posture-kind", "unknown");
    expect(posture).toHaveAttribute("data-posture-measured", "false");
    expect(posture).toHaveTextContent("credential unknown");
    expect(posture).not.toHaveTextContent(/live|authenticated/i);
    expect(
      within(panel).getByTestId("device-credential-last-observed")
    ).toHaveTextContent("no posture report on record");
    // Not live ⇒ the Authenticate control is offered.
    expect(
      within(panel).getByTestId("device-authenticate-button")
    ).toBeInTheDocument();
  });

  it("reads each device's own report when two share a hostname", async () => {
    const now = new Date().toISOString();
    statusRows = new Map([
      ["a", statusRow(DEVICE_A, "box", { ok: true, posture: "live" }, now)],
      ["b", statusRow(DEVICE_B, "box", { ok: false, posture: "expired" }, now)],
    ]);
    getRunnersMock.mockResolvedValue([
      device(DEVICE_A, "box"),
      device(DEVICE_B, "box"),
    ]);
    overviewMock.mockResolvedValue({ devices: [] });

    renderList();
    expect(postureOf(await panelFor(DEVICE_A))).toHaveAttribute(
      "data-posture-kind",
      "live"
    );
    expect(postureOf(await panelFor(DEVICE_B))).toHaveAttribute(
      "data-posture-kind",
      "expired"
    );
  });

  it.each([
    ["posture read failed", { error: "HTTP 502", seeded: true }],
    ["posture read failed", { error: "HTTP 502", seeded: false }],
    ["loading posture…", { error: null, seeded: false }],
    ["no posture report on record", { error: null, seeded: true }],
  ])("says %s for a missing report given %o", async (text, read) => {
    streamError = read.error;
    everSeeded = read.seeded;
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({ devices: [overviewRow(DEVICE_A)] });

    renderList();
    const panel = await panelFor(DEVICE_A);
    expect(
      within(panel).getByTestId("device-credential-last-observed").textContent
    ).toBe(text);
    // The list-wide line needs a read that succeeded.
    expect(
      within(panel).queryAllByTestId("device-credential-no-reports")
    ).toHaveLength(read.error === null && read.seeded ? 1 : 0);
  });

  it("says a device bound only to another tenant is not readable from this one", async () => {
    activeTenantId = "tenant-here";
    const bound = (id: string, tenant_id: string) => ({
      ...device(id, id.slice(0, 4)),
      tenant_bindings: [{ tenant_id, tenant_slug: null, last_active_at: null }],
    });
    getRunnersMock.mockResolvedValue([
      bound(DEVICE_A, "tenant-elsewhere"),
      bound(DEVICE_B, "tenant-here"),
    ]);
    overviewMock.mockResolvedValue({ devices: [] });

    renderList();
    const said = async (id: string) =>
      within(await panelFor(id)).getByTestId("device-credential-last-observed")
        .textContent;
    expect(await said(DEVICE_A)).toBe("posture not readable from this tenant");
    expect(await said(DEVICE_B)).toBe("no posture report on record");
  });

  it("renders UNKNOWN for a stale row and for a device another's row shares a hostname with", async () => {
    const stale = new Date(Date.now() - 2 * 3_600_000).toISOString();
    statusRows = new Map([
      [
        "box-a",
        statusRow(DEVICE_A, "box-b", { ok: true, posture: "live" }, stale),
      ],
    ]);
    getRunnersMock.mockResolvedValue([
      device(DEVICE_A, "box-a"),
      device(DEVICE_B, "box-b"),
    ]);
    overviewMock.mockResolvedValue({ devices: [] });

    renderList();
    expect(postureOf(await panelFor(DEVICE_A))).toHaveAttribute(
      "data-posture-kind",
      "unknown"
    );
    expect(postureOf(await panelFor(DEVICE_B))).toHaveAttribute(
      "data-posture-kind",
      "unknown"
    );
    // No overview row ⇒ the machine key is UNKNOWN, not "none".
    expect(
      within(await panelFor(DEVICE_B)).getByTestId("device-machine-key")
    ).toHaveAttribute("data-machine-key-state", "unknown");
  });

  it("renders live from a fresh report and offers no Authenticate", async () => {
    statusRows = new Map([
      [
        "box-a",
        statusRow(
          DEVICE_A,
          "box-a",
          { ok: true, posture: "live" },
          new Date().toISOString()
        ),
      ],
    ]);
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({ devices: [overviewRow(DEVICE_A)] });

    renderList();
    const panel = await panelFor(DEVICE_A);
    expect(postureOf(panel)).toHaveAttribute("data-posture-kind", "live");
    expect(
      within(panel).queryByTestId("device-authenticate-button")
    ).toBeNull();
  });

  it("Authenticate calls the path-scoped route and shows pending, not success", async () => {
    const user = userEvent.setup();
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({ devices: [overviewRow(DEVICE_A)] });
    authorizeMock.mockResolvedValue({
      device_id: DEVICE_A,
      expires_at: expiresAt,
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    expect(
      within(panel).queryByTestId("device-authenticate-pending")
    ).toBeNull();

    await user.click(within(panel).getByTestId("device-authenticate-button"));

    expect(authorizeMock).toHaveBeenCalledTimes(1);
    expect(authorizeMock).toHaveBeenCalledWith(DEVICE_A);
    const pending = await within(panel).findByTestId(
      "device-authenticate-pending"
    );
    expect(pending).toHaveTextContent(
      "Authorization pending — any revocation on this runner is lifted now; it collects its new credential at its next check-in (≤5 min)"
    );
    expect(pending).not.toHaveTextContent(/success|authenticated|done/i);
    // The posture badge still says what coord reports — unknown — not live.
    expect(postureOf(panel)).toHaveAttribute("data-posture-kind", "unknown");
  });

  it("shows a server-side pending authorization after a reload", async () => {
    const expiresAt = new Date(Date.now() + 20 * 60_000).toISOString();
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({
      devices: [
        overviewRow(DEVICE_A, { pending_redeem: { expires_at: expiresAt } }),
      ],
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    expect(
      await within(panel).findByTestId("device-authenticate-pending")
    ).toBeInTheDocument();
  });

  it("Revoke confirms, then calls the revoke route for that device", async () => {
    const user = userEvent.setup();
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({
      devices: [
        overviewRow(DEVICE_A, {
          machine_key: {
            present: true,
            expires_at: new Date(Date.now() + 50 * 86_400_000).toISOString(),
            revoked_at: null,
          },
        }),
      ],
    });
    revokeMock.mockResolvedValue({
      device_id: DEVICE_A,
      revoked_at: new Date().toISOString(),
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    await waitFor(() =>
      expect(within(panel).getByTestId("device-machine-key")).toHaveAttribute(
        "data-machine-key-state",
        "held"
      )
    );
    expect(within(panel).getByTestId("device-machine-key")).toHaveTextContent(
      "renews automatically until revoked"
    );

    await user.click(within(panel).getByTestId("device-revoke-button"));
    // Nothing is sent until the operator confirms.
    expect(revokeMock).not.toHaveBeenCalled();
    const dialog = await screen.findByTestId("device-revoke-dialog");
    expect(dialog).toHaveTextContent("renews automatically until revoked");
    expect(dialog).not.toHaveTextContent(/forever/i);

    await user.click(screen.getByTestId("device-revoke-dialog-confirm"));
    expect(revokeMock).toHaveBeenCalledTimes(1);
    expect(revokeMock).toHaveBeenCalledWith(DEVICE_A);
  });

  it("offers no Revoke once the device-scoped deny is set", async () => {
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({
      devices: [
        overviewRow(DEVICE_A, {
          machine_key: {
            present: true,
            expires_at: null,
            revoked_at: "2026-09-29T00:00:00Z",
          },
          credential_revoked_at: "2026-09-29T00:00:00Z",
        }),
      ],
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    await within(panel).findByTestId("device-credential-revoked");
    expect(within(panel).queryByTestId("device-revoke-button")).toBeNull();
    expect(within(panel).getByTestId("device-machine-key")).toHaveAttribute(
      "data-machine-key-state",
      "revoked"
    );
    // Truthful copy: renewal is blocked; no claim about which service refuses.
    const revoked = within(panel).getByTestId("device-credential-revoked");
    expect(revoked).toHaveTextContent(
      "this runner's credentials can no longer be renewed until you authenticate it again"
    );
    expect(revoked).not.toHaveTextContent(/coord refuses/i);
  });

  it("offers Revoke with no machine key held, without implying a key", async () => {
    const user = userEvent.setup();
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({ devices: [overviewRow(DEVICE_A)] });
    revokeMock.mockResolvedValue({
      device_id: DEVICE_A,
      revoked_at: new Date().toISOString(),
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    const button = await within(panel).findByTestId("device-revoke-button");
    expect(button).toHaveTextContent("Revoke credentials");
    expect(button).not.toHaveTextContent(/machine key/i);

    await user.click(button);
    const dialog = await screen.findByTestId("device-revoke-dialog");
    expect(dialog).toHaveTextContent("This runner holds no machine key.");
    expect(dialog).not.toHaveTextContent(/withdraws the key/i);

    await user.click(screen.getByTestId("device-revoke-dialog-confirm"));
    expect(revokeMock).toHaveBeenCalledWith(DEVICE_A);
  });

  it("offers no Revoke when the overview has no row (deny state unknown)", async () => {
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({ devices: [] });

    renderList();
    const panel = await panelFor(DEVICE_A);
    await waitFor(() =>
      expect(within(panel).getByTestId("device-machine-key")).toHaveAttribute(
        "data-machine-key-state",
        "unknown"
      )
    );
    expect(within(panel).queryByTestId("device-revoke-button")).toBeNull();
  });

  it("offers Authenticate for a revoked device whose posture still reads live", async () => {
    statusRows = new Map([
      [
        "box-a",
        statusRow(
          DEVICE_A,
          "box-a",
          { ok: true, posture: "live" },
          new Date().toISOString()
        ),
      ],
    ]);
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({
      devices: [
        overviewRow(DEVICE_A, {
          credential_revoked_at: new Date().toISOString(),
        }),
      ],
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    expect(postureOf(panel)).toHaveAttribute("data-posture-kind", "live");
    expect(
      await within(panel).findByTestId("device-authenticate-button")
    ).toBeInTheDocument();
  });

  it("offers Authenticate for a live device whose machine key alone is revoked", async () => {
    statusRows = new Map([
      [
        "box-a",
        statusRow(
          DEVICE_A,
          "box-a",
          { ok: true, posture: "live" },
          new Date().toISOString()
        ),
      ],
    ]);
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({
      devices: [
        overviewRow(DEVICE_A, {
          machine_key: {
            present: true,
            expires_at: null,
            revoked_at: "2026-09-29T00:00:00Z",
          },
          credential_revoked_at: null,
        }),
      ],
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    expect(postureOf(panel)).toHaveAttribute("data-posture-kind", "live");
    expect(
      await within(panel).findByTestId("device-authenticate-button")
    ).toBeInTheDocument();
  });

  it("reads an expired machine key as expired and offers Authenticate, even while live", async () => {
    statusRows = new Map([
      [
        "box-a",
        statusRow(
          DEVICE_A,
          "box-a",
          { ok: true, posture: "live" },
          new Date().toISOString()
        ),
      ],
    ]);
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({
      devices: [
        overviewRow(DEVICE_A, {
          machine_key: {
            present: true,
            expires_at: new Date(Date.now() - 3 * 86_400_000).toISOString(),
            revoked_at: null,
          },
        }),
      ],
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    const key = within(panel).getByTestId("device-machine-key");
    await waitFor(() =>
      expect(key).toHaveAttribute("data-machine-key-state", "expired")
    );
    expect(key).toHaveTextContent(
      /Machine key: expired .+ — this runner cannot renew itself once its current token lapses; authenticate it again if that happens/
    );
    expect(key).not.toHaveTextContent(/renews automatically|expires expired/);

    // The runner still reads live, so the click needs an answer of its own.
    const expiresAt = new Date(Date.now() + 30 * 60_000).toISOString();
    authorizeMock.mockResolvedValue({
      device_id: DEVICE_A,
      expires_at: expiresAt,
    });
    await userEvent.click(
      within(panel).getByTestId("device-authenticate-button")
    );
    expect(
      await within(panel).findByTestId("device-authenticate-pending")
    ).toHaveTextContent(
      /Authorization recorded .+ uses it only if its current credential stops working before the authorization lapses in (29|30)m/
    );
  });

  it("drops a used authorization once the overview reports the new key", async () => {
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValueOnce({ devices: [overviewRow(DEVICE_A)] });
    overviewMock.mockResolvedValue({
      devices: [
        overviewRow(DEVICE_A, {
          machine_key: {
            present: true,
            expires_at: new Date(Date.now() + 50 * 86_400_000).toISOString(),
            revoked_at: null,
          },
        }),
      ],
    });
    authorizeMock.mockResolvedValue({
      device_id: DEVICE_A,
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    await userEvent.click(
      within(panel).getByTestId("device-authenticate-button")
    );
    await waitFor(() =>
      expect(within(panel).getByTestId("device-machine-key")).toHaveAttribute(
        "data-machine-key-state",
        "held"
      )
    );
    expect(
      within(panel).queryByTestId("device-authenticate-pending")
    ).toBeNull();
  });

  it("says a past authorization lapsed, not that it is pending", async () => {
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({
      devices: [
        overviewRow(DEVICE_A, {
          pending_redeem: {
            expires_at: new Date(Date.now() - 20 * 60_000).toISOString(),
          },
        }),
      ],
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    expect(
      await within(panel).findByTestId("device-authenticate-lapsed")
    ).toHaveTextContent(/^Authorization lapsed .*20/);
    expect(
      within(panel).queryByTestId("device-authenticate-pending")
    ).toBeNull();
  });

  it.each([
    ["live", null],
    ["absent", "2026-09-29T00:00:00Z"],
  ])(
    "does not mention a lapsed authorization on a %s runner revoked at %s",
    async (postureKind, revokedAt) => {
      statusRows = new Map([
        [
          "box-a",
          statusRow(
            DEVICE_A,
            "box-a",
            { ok: postureKind === "live", posture: postureKind },
            new Date().toISOString()
          ),
        ],
      ]);
      getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
      overviewMock.mockResolvedValue({
        devices: [
          overviewRow(DEVICE_A, {
            credential_revoked_at: revokedAt,
            pending_redeem: {
              expires_at: new Date(Date.now() - 20 * 60_000).toISOString(),
            },
          }),
        ],
      });

      renderList();
      const panel = await panelFor(DEVICE_A);
      await waitFor(() =>
        expect(within(panel).getByTestId("device-machine-key")).toHaveAttribute(
          "data-machine-key-state",
          "none"
        )
      );
      expect(postureOf(panel)).toHaveAttribute(
        "data-posture-kind",
        postureKind
      );
      expect(within(panel).queryByText(/Authorization lapsed/)).toBeNull();
    }
  );

  it("says an authorization is recorded, not on its way, while the credential is expiring", async () => {
    statusRows = new Map([
      [
        "box-a",
        statusRow(
          DEVICE_A,
          "box-a",
          { ok: true, posture: "expiring" },
          new Date().toISOString()
        ),
      ],
    ]);
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({
      devices: [
        overviewRow(DEVICE_A, {
          pending_redeem: {
            expires_at: new Date(Date.now() + 20 * 60_000).toISOString(),
          },
        }),
      ],
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    expect(
      await within(panel).findByTestId("device-authenticate-pending")
    ).toHaveTextContent(/^Authorization recorded/);
  });

  it("never calls an authorization lapsed when the server has none unredeemed", async () => {
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({ devices: [overviewRow(DEVICE_A)] });
    authorizeMock.mockResolvedValue({
      device_id: DEVICE_A,
      expires_at: new Date(Date.now() - 1000).toISOString(),
    });

    renderList();
    const panel = await panelFor(DEVICE_A);
    await userEvent.click(
      within(panel).getByTestId("device-authenticate-button")
    );
    await waitFor(() => expect(overviewMock).toHaveBeenCalledTimes(2));
    expect(within(panel).queryByText(/Authorization lapsed/)).toBeNull();
  });

  it("drops the click's record when the posture changes before the overview does", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const list = () => (
      <QueryClientProvider client={client}>
        <RegisteredDevicesList />
      </QueryClientProvider>
    );
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({ devices: [overviewRow(DEVICE_A)] });
    authorizeMock.mockResolvedValue({
      device_id: DEVICE_A,
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
    });

    const view = render(list());
    const panel = await panelFor(DEVICE_A);
    await userEvent.click(
      within(panel).getByTestId("device-authenticate-button")
    );
    await within(panel).findByTestId("device-authenticate-pending");

    statusRows = new Map([
      [
        "box-a",
        statusRow(
          DEVICE_A,
          "box-a",
          { ok: true, posture: "live" },
          new Date().toISOString()
        ),
      ],
    ]);
    view.rerender(list());

    const after = await panelFor(DEVICE_A);
    expect(postureOf(after)).toHaveAttribute("data-posture-kind", "live");
    expect(
      within(after).queryByTestId("device-authenticate-pending")
    ).toBeNull();
  });

  it.each([
    ["pending", 20],
    ["lapsed", -20],
  ])(
    "stops calling an authorization %s once the overview cannot be read",
    async (word, minutes) => {
      getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
      overviewMock.mockResolvedValueOnce({
        devices: [
          overviewRow(DEVICE_A, {
            pending_redeem: {
              expires_at: new Date(Date.now() + minutes * 60_000).toISOString(),
            },
          }),
        ],
      });
      overviewMock.mockRejectedValue(new Error("overview down"));
      revokeMock.mockResolvedValue({
        device_id: DEVICE_A,
        revoked_at: new Date().toISOString(),
      });

      renderList();
      const panel = await panelFor(DEVICE_A);
      await within(panel).findByTestId(`device-authenticate-${word}`);

      // A revoke refreshes the overview, and that read fails.
      await userEvent.click(within(panel).getByTestId("device-revoke-button"));
      await userEvent.click(
        await screen.findByTestId("device-revoke-dialog-confirm")
      );

      await waitFor(() =>
        expect(within(panel).getByTestId("device-machine-key")).toHaveAttribute(
          "data-machine-key-state",
          "unknown"
        )
      );
      expect(
        within(panel).queryByTestId(`device-authenticate-${word}`)
      ).toBeNull();
    }
  );

  it("keeps a pending authorization and an error when the row is collapsed", async () => {
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValue({ devices: [overviewRow(DEVICE_A)] });
    authorizeMock.mockResolvedValueOnce({
      device_id: DEVICE_A,
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
    });
    authorizeMock.mockRejectedValueOnce(new Error("refused by the server"));

    renderList();
    const panel = await panelFor(DEVICE_A);
    const click = () =>
      userEvent.click(within(panel).getByTestId("device-authenticate-button"));
    await click();
    await within(panel).findByTestId("device-authenticate-pending");
    await click();
    await within(panel).findByTestId("device-credential-error");

    const row = await rowFor(DEVICE_A);
    act(() => toggle(row).click());
    expect(within(row).queryByTestId("device-credential-panel")).toBeNull();
    expect(row).toHaveTextContent("authorization recorded");
    expect(row).toHaveTextContent("refused by the server");

    const again = await panelFor(DEVICE_A);
    expect(
      within(again).getByTestId("device-authenticate-pending")
    ).toBeInTheDocument();
    expect(
      within(again).getByTestId("device-credential-error")
    ).toHaveTextContent("refused by the server");
  });

  it("puts Authenticate on the closed row only when the credential is measured unusable", async () => {
    const now = new Date().toISOString();
    statusRows = new Map([
      ["b", statusRow(DEVICE_B, "box-b", { ok: false, posture: "dark" }, now)],
    ]);
    getRunnersMock.mockResolvedValue([
      device(DEVICE_A, "box-a"),
      device(DEVICE_B, "box-b"),
    ]);
    overviewMock.mockResolvedValue({ devices: [] });

    renderList();
    const buttons = async (id: string) =>
      within(await rowFor(id)).queryAllByTestId("device-authenticate-button");
    expect(await buttons(DEVICE_A)).toHaveLength(0);
    expect(await buttons(DEVICE_B)).toHaveLength(1);
    // Open, the one button moves into the panel.
    await panelFor(DEVICE_B);
    expect(await buttons(DEVICE_B)).toHaveLength(1);
  });

  it("withdraws the row's key facts when a later overview read fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getRunnersMock.mockResolvedValue([
        { ...device(DEVICE_A, "box-a"), derivedStatus: "healthy" },
      ]);
      overviewMock.mockResolvedValueOnce({
        devices: [
          overviewRow(DEVICE_A, {
            credential_revoked_at: "2026-12-01T00:00:00Z",
          }),
        ],
      });
      overviewMock.mockRejectedValue(new Error("overview down"));
      renderList();
      const row = await rowFor(DEVICE_A);
      await within(row).findByText("credentials revoked");
      expect(row).toHaveTextContent("needs you: Authenticate this runner");
      expect(
        within(row).getByTestId("device-authenticate-button")
      ).toHaveAccessibleName(/^Authenticate: runner-box-a /);

      act(() => within(row).getByRole("button", { expanded: false }).click());
      const line = within(row).getByTestId("device-credential-revoked");
      expect(line).toHaveTextContent("can no longer be renewed");

      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(screen.getByTestId("devices-key-unknown")).toBeInTheDocument();
      expect(within(row).queryByTestId("device-key-warning")).toBeNull();
      expect(row).not.toHaveTextContent("needs you");
      expect(line).toHaveTextContent("as of the last successful read");
      expect(line).not.toHaveTextContent("can no longer be renewed");
    } finally {
      vi.useRealTimers();
    }
  });

  it("says once that key state is unknown when the overview cannot be read", async () => {
    getRunnersMock.mockResolvedValue([
      device(DEVICE_A, "box-a"),
      device(DEVICE_B, "box-b"),
    ]);
    overviewMock.mockRejectedValue(new Error("overview down"));

    renderList();
    expect(await screen.findAllByTestId("devices-key-unknown")).toHaveLength(1);
    expect(screen.queryByTestId("device-key-warning")).toBeNull();
  });

  it("keeps reading the overview after a read fails", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
      overviewMock.mockRejectedValueOnce(new Error("overview down"));
      overviewMock.mockRejectedValueOnce(new Error("overview down"));
      overviewMock.mockResolvedValue({ devices: [overviewRow(DEVICE_A)] });

      renderList();
      const panel = await panelFor(DEVICE_A);
      await act(() => vi.advanceTimersByTimeAsync(5_000));
      const key = within(panel).getByTestId("device-machine-key");
      expect(key).toHaveAttribute("data-machine-key-state", "unknown");

      await act(() => vi.advanceTimersByTimeAsync(60_000));
      expect(key).toHaveAttribute("data-machine-key-state", "none");
    } finally {
      vi.useRealTimers();
    }
  });

  it("stops saying revoked once authorized, even if the refresh fails", async () => {
    const client = new QueryClient({
      defaultOptions: { queries: { retry: false } },
    });
    const list = () => (
      <QueryClientProvider client={client}>
        <RegisteredDevicesList />
      </QueryClientProvider>
    );
    getRunnersMock.mockResolvedValue([device(DEVICE_A, "box-a")]);
    overviewMock.mockResolvedValueOnce({
      devices: [
        overviewRow(DEVICE_A, {
          credential_revoked_at: "2026-09-29T00:00:00Z",
        }),
      ],
    });
    overviewMock.mockRejectedValue(new Error("overview down"));
    authorizeMock.mockResolvedValue({
      device_id: DEVICE_A,
      expires_at: new Date(Date.now() + 30 * 60_000).toISOString(),
    });

    const view = render(list());
    const panel = await panelFor(DEVICE_A);
    await within(panel).findByTestId("device-credential-revoked");
    expect(within(panel).queryByTestId("device-revoke-button")).toBeNull();

    await userEvent.click(
      within(panel).getByTestId("device-authenticate-button")
    );
    await within(panel).findByTestId("device-authenticate-pending");
    await waitFor(() =>
      expect(within(panel).getByTestId("device-machine-key")).toHaveAttribute(
        "data-machine-key-state",
        "unknown"
      )
    );
    const saysNotRevoked = () => {
      expect(
        within(panel).queryByTestId("device-credential-revoked")
      ).toBeNull();
      expect(
        within(panel).getByTestId("device-revoke-button")
      ).toBeInTheDocument();
    };
    saysNotRevoked();

    // The runner collected its credential; the overview is still unreadable.
    statusRows = new Map([
      [
        "box-a",
        statusRow(
          DEVICE_A,
          "box-a",
          { ok: true, posture: "live" },
          new Date().toISOString()
        ),
      ],
    ]);
    view.rerender(list());
    expect(postureOf(panel)).toHaveAttribute("data-posture-kind", "live");
    saysNotRevoked();
  });
});

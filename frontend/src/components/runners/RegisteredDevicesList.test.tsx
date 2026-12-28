/**
 * RegisteredDevicesList — the tally and its filter, what a failed read keeps,
 * the Never seen group and its removal, and the tenant binding chips.
 *
 * The binding set the web backend serves is tri-state, and each state must
 * render its own chip on the device row:
 *   null      → "bindings unknown" (UNKNOWN is never "none", never nothing)
 *   []        → "no tenant bindings"
 *   populated → one chip per binding, slug or id prefix, full id in the title
 */

import { describe, it, expect, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import {
  QueryClient,
  QueryClientProvider,
  onlineManager,
} from "@tanstack/react-query";
import type { RegisteredDevice } from "@/types/runner";

const getRunnersMock = vi.fn();
const deleteRunnerMock = vi.fn();
vi.mock("@/services/service-factory", () => ({
  runnerService: {
    getRunners: (...args: unknown[]) => getRunnersMock(...args),
    deleteRunner: (...args: unknown[]) => deleteRunnerMock(...args),
  },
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
const toastMock = vi.hoisted(() => ({ success: vi.fn(), error: vi.fn() }));
vi.mock("sonner", () => ({ toast: toastMock }));
// jsdom cannot produce a trusted click; destructive-button.test.tsx covers that
// gate. Here we test what a confirmed click sends.
vi.mock("@/components/ui/destructive-button", () => ({
  DestructiveButton: (props: Record<string, unknown>) => (
    <button type="button" {...props} />
  ),
}));

import { RegisteredDevicesList } from "./RegisteredDevicesList";

const TENANT_A = "aaaaaaaa-aaaa-aaaa-aaaa-aaaaaaaaaaaa";
const TENANT_B = "bbbbbbbb-bbbb-bbbb-bbbb-bbbbbbbbbbbb";

function device(
  id: string,
  tenant_bindings: RegisteredDevice["tenant_bindings"]
): RegisteredDevice {
  return {
    id,
    userId: "33333333-3333-3333-3333-333333333333",
    name: `device-${id.slice(0, 1)}`,
    hostname: "host.local",
    port: 9876,
    capabilities: [],
    derivedStatus: "offline",
    lastHeartbeat: null,
    wsConnected: false,
    createdAt: "2026-09-01T00:00:00Z",
    // Required by `Runner` (qontinui-schemas#180 Runner.instances). Test files
    // are outside `npm run type-check`, so nothing enforces it here.
    instances: [],
    tenant_bindings,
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

const seen = (d: RegisteredDevice, name = d.name): RegisteredDevice => ({
  ...d,
  name,
  lastHeartbeat: "2026-12-01T00:00:00Z",
});
const online = (id: string): RegisteredDevice => ({
  ...seen(device(id, null)),
  derivedStatus: "healthy",
  wsConnected: true,
});

const count = (kind: string) =>
  screen.getByTestId(`devices-tally-${kind}`).querySelector(".font-mono")!
    .textContent;
const rowIds = () =>
  screen
    .queryAllByTestId("device-row")
    .map((r) => r.getAttribute("data-device-id")!.slice(0, 1));

describe("RegisteredDevicesList tally", () => {
  beforeEach(() => {
    getRunnersMock.mockReset();
  });

  it("counts the rows it renders, and a tab narrows the list to its count", async () => {
    getRunnersMock.mockResolvedValue([
      online("1".repeat(32)),
      seen(device("2".repeat(32), null)),
      { ...seen(device("3".repeat(32), null)), derivedStatus: "errored" },
      { ...seen(device("4".repeat(32), null)), derivedStatus: "unknown" },
      seen(device("5".repeat(32), null)),
    ]);
    renderList();
    await screen.findByText("device-1");
    expect(rowIds()).toEqual(["3", "2", "5", "4", "1"]);
    expect(
      [
        "all",
        "errored",
        "degraded",
        "offline",
        "never_seen",
        "starting",
        "healthy",
        "unknown",
      ].map(count)
    ).toEqual(["5", "1", "0", "2", "0", "0", "1", "1"]);

    await userEvent.click(screen.getByTestId("devices-tally-offline"));
    expect(rowIds()).toEqual(["2", "5"]);
    await userEvent.click(screen.getByTestId("devices-tally-all"));
    expect(rowIds()).toHaveLength(5);
  });

  it("shows a dash, never 0, when the devices could not be read", async () => {
    getRunnersMock.mockRejectedValue(new Error("Failed to fetch runners"));
    renderList();
    await screen.findByText("Failed to Load Devices");
    expect(["all", "errored", "healthy"].map(count)).toEqual(["–", "–", "–"]);
  });

  it("keeps the rows through a failed refresh, says so, and recovers by itself", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getRunnersMock.mockResolvedValueOnce([online("1".repeat(32))]);
      getRunnersMock.mockRejectedValueOnce(new Error("down"));
      getRunnersMock.mockResolvedValue([
        online("1".repeat(32)),
        online("2".repeat(32)),
      ]);
      renderList();
      await screen.findByText("device-1");
      expect(screen.getByTestId("devices-as-of")).toHaveTextContent(/^as of /);

      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(rowIds()).toEqual(["1"]);
      expect(screen.getByText(/last refresh failed/)).toBeInTheDocument();
      expect(count("all")).toBe("1*");

      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(rowIds()).toEqual(["1", "2"]);
      expect(screen.queryByText(/last refresh failed/)).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RegisteredDevicesList rows", () => {
  beforeEach(() => {
    getRunnersMock.mockReset();
  });

  it("shows the short id only beside a name that appears twice", async () => {
    getRunnersMock.mockResolvedValue([
      seen(device("1".repeat(32), null), "spaceship"),
      seen(device("2".repeat(32), null), "spaceship"),
      seen(device("3".repeat(32), null), "msi"),
    ]);
    renderList();
    await screen.findByText("msi");
    expect(
      screen.getAllByTestId("device-short-id").map((e) => e.textContent)
    ).toEqual(["11111111", "22222222"]);
  });

  it("says why an errored device is errored and what to do", async () => {
    getRunnersMock.mockResolvedValue([
      {
        ...seen(device("1".repeat(32), null)),
        derivedStatus: "errored",
        uiError: {
          kind: "render",
          message: "Cannot read properties of null",
          reportedAt: "2026-12-01T00:00:00Z",
        },
      },
    ]);
    renderList();
    expect(await screen.findByTestId("device-error-reason")).toHaveTextContent(
      /^Cannot read properties of null \(\d+d ago\)$/
    );
    expect(screen.getByTestId("device-next-step")).toHaveTextContent(
      "needs you: Restart the Qontinui Runner on host.local"
    );
  });

  it("keeps the open row open when a poll re-sorts the list", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      const [a, b] = [online("1".repeat(32)), online("2".repeat(32))];
      getRunnersMock.mockResolvedValueOnce([a, b]);
      getRunnersMock.mockResolvedValue([a, { ...b, derivedStatus: "errored" }]);
      renderList();
      await screen.findByText("device-1");
      const open = () =>
        screen
          .getAllByTestId("device-row")
          .filter((r) => r.querySelector('[aria-expanded="true"]'))
          .map((r) => r.getAttribute("data-device-id"));
      act(() =>
        screen
          .getAllByTestId("device-row")[0]!
          .querySelector<HTMLElement>("[data-console-row]")!
          .click()
      );
      expect(open()).toEqual([a.id]);
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(rowIds()).toEqual(["2", "1"]);
      expect(open()).toEqual([a.id]);
    } finally {
      vi.useRealTimers();
    }
  });

  it("names the device and its id before it deregisters one", async () => {
    deleteRunnerMock
      .mockReset()
      .mockRejectedValue(new Error("it is a CI runner"));
    const target = seen(device("1".repeat(32), null));
    getRunnersMock.mockResolvedValue([target]);
    renderList();
    await userEvent.click(await screen.findByText("device-1"));
    await userEvent.click(screen.getByTestId("device-deregister-button"));
    const dialog = await screen.findByTestId("device-deregister-dialog");
    expect(dialog).toHaveTextContent("device-1");
    expect(dialog).toHaveTextContent(target.id);
    expect(deleteRunnerMock).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByTestId("device-deregister-dialog-confirm")
    );
    expect(deleteRunnerMock).toHaveBeenCalledWith(target.id);
    await waitFor(() =>
      expect(toastMock.error).toHaveBeenCalledWith("it is a CI runner")
    );
  });
});

describe("RegisteredDevicesList never-seen group", () => {
  const [old1, old2] = ["7", "8"].map((c) => device(c.repeat(32), null));

  beforeEach(() => {
    getRunnersMock.mockReset();
    deleteRunnerMock.mockReset();
    toastMock.error.mockReset();
  });

  it("is collapsed beside other rows, and open when it is all there is", async () => {
    getRunnersMock.mockResolvedValue([online("1".repeat(32)), old1, old2]);
    const view = renderList();
    await screen.findByText("device-1");
    expect(rowIds()).toEqual(["1"]);
    expect(screen.getByTestId("devices-never-seen")).toHaveTextContent("2");
    view.unmount();

    getRunnersMock.mockResolvedValue([old1, old2]);
    renderList();
    await screen.findByText("device-7");
    expect(rowIds()).toEqual(["7", "8"]);
  });

  it("removes only the ticked devices and reports each one, refusals included", async () => {
    getRunnersMock.mockResolvedValue([online("1".repeat(32)), old1, old2]);
    deleteRunnerMock.mockImplementation(async (id: string) => {
      if (id === old2!.id) throw new Error("it is a CI runner");
    });
    renderList();
    await userEvent.click(await screen.findByText("Never seen or replaced"));
    const button = screen.getByTestId("devices-deregister-selected");
    expect(button).toBeDisabled();
    // The live device offers no tick box.
    expect(screen.getAllByRole("checkbox")).toHaveLength(2);
    for (const box of screen.getAllByRole("checkbox"))
      await userEvent.click(box);
    await userEvent.click(button);

    const dialog = await screen.findByTestId(
      "devices-deregister-selected-dialog"
    );
    expect(dialog).toHaveTextContent("device-7 77777777");
    expect(dialog).toHaveTextContent("device-8 88888888");
    expect(deleteRunnerMock).not.toHaveBeenCalled();

    await userEvent.click(
      screen.getByTestId("devices-deregister-selected-dialog-confirm")
    );
    const results = await screen.findByTestId("devices-removal-results");
    expect(
      within(results)
        .getAllByRole("listitem")
        .map((li) => li.textContent)
    ).toEqual([
      "device-7 77777777: removed",
      "device-8 88888888: not removed — it is a CI runner",
    ]);
    expect(deleteRunnerMock.mock.calls.map(([id]) => id)).toEqual([
      old1!.id,
      old2!.id,
    ]);
    expect(toastMock.error).not.toHaveBeenCalled();
  });
});

describe("RegisteredDevicesList bulk removal re-checks", () => {
  const old = device("7".repeat(32), null);
  const openDialog = async () => {
    await userEvent.click(await screen.findByRole("checkbox"));
    await userEvent.click(screen.getByTestId("devices-deregister-selected"));
    await screen.findByTestId("devices-deregister-selected-dialog");
  };
  const confirm = () =>
    userEvent.click(
      screen.getByTestId("devices-deregister-selected-dialog-confirm")
    );

  beforeEach(() => {
    getRunnersMock.mockReset();
    deleteRunnerMock.mockReset().mockResolvedValue(undefined);
  });

  it("does not remove a device that came online while the dialog was open", async () => {
    getRunnersMock.mockResolvedValueOnce([old]);
    getRunnersMock.mockResolvedValue([online("7".repeat(32))]);
    renderList();
    await openDialog();
    await confirm();
    expect(
      await screen.findByTestId("devices-removal-results")
    ).toHaveTextContent("not removed — it has changed since you selected it");
    expect(deleteRunnerMock).not.toHaveBeenCalled();
  });

  it("removes nothing when the list cannot be read again", async () => {
    getRunnersMock.mockResolvedValueOnce([old]);
    getRunnersMock.mockRejectedValue(new Error("down"));
    renderList();
    await openDialog();
    await confirm();
    expect(
      await screen.findByTestId("devices-removal-results")
    ).toHaveTextContent(
      "not removed — the device list could not be read again"
    );
    expect(deleteRunnerMock).not.toHaveBeenCalled();
  });

  it("still reports the results when nothing is left", async () => {
    getRunnersMock.mockResolvedValueOnce([old]);
    getRunnersMock.mockResolvedValueOnce([old]);
    getRunnersMock.mockResolvedValue([]);
    renderList();
    await openDialog();
    await confirm();
    await screen.findByText("No Registered Devices");
    expect(screen.getByTestId("devices-removal-results")).toHaveTextContent(
      "device-7 77777777: removed"
    );
  });

  it("forgets a tick when the device leaves the group", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getRunnersMock.mockResolvedValueOnce([old]);
      getRunnersMock.mockResolvedValueOnce([online("7".repeat(32))]);
      getRunnersMock.mockResolvedValue([old]);
      renderList();
      act(() => screen.queryByRole("checkbox")?.click());
      const box = await screen.findByRole("checkbox");
      act(() => box.click());
      expect(screen.getByRole("checkbox")).toBeChecked();
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(screen.queryByRole("checkbox")).toBeNull();
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(screen.getByRole("checkbox")).not.toBeChecked();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RegisteredDevicesList before a first read", () => {
  it("does not say there are no devices while the browser is offline", async () => {
    getRunnersMock.mockReset().mockResolvedValue([]);
    onlineManager.setOnline(false);
    try {
      renderList();
      expect(await screen.findByTestId("devices-tally-all")).toHaveTextContent(
        "–"
      );
      expect(screen.queryByText("No devices.")).toBeNull();
      expect(screen.queryByText("No Registered Devices")).toBeNull();
    } finally {
      onlineManager.setOnline(true);
    }
  });

  it("keeps the failure on screen while it retries", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      getRunnersMock.mockReset().mockRejectedValueOnce(new Error("down"));
      getRunnersMock.mockReturnValue(new Promise(() => {}));
      renderList();
      expect(await screen.findByRole("alert")).toHaveTextContent("down");
      await act(() => vi.advanceTimersByTimeAsync(31_000));
      expect(getRunnersMock).toHaveBeenCalledTimes(2);
      expect(screen.getByRole("alert")).toHaveTextContent("down");
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("RegisteredDevicesList with no devices", () => {
  it("leads with the download and offers the code for a runner with no browser", async () => {
    getRunnersMock.mockReset().mockResolvedValue([]);
    renderList();
    await screen.findByText("No Registered Devices");
    expect(
      screen.getAllByRole("link").map((a) => a.getAttribute("href"))
    ).toEqual(["/download", "/runners?tab=pair"]);
  });
});

describe("RegisteredDevicesList tenant bindings", () => {
  beforeEach(() => {
    getRunnersMock.mockReset();
  });

  it("renders each tri-state as its own chip row", async () => {
    getRunnersMock.mockResolvedValue([
      device("1".repeat(32), null),
      device("2".repeat(32), []),
      device("3".repeat(32), [
        {
          tenant_id: TENANT_A,
          tenant_slug: "acme",
          last_active_at: "2026-09-05T08:00:00Z",
        },
        { tenant_id: TENANT_B, tenant_slug: null, last_active_at: null },
      ]),
    ]);

    renderList();

    const rows = await screen.findAllByTestId("tenant-bindings");
    expect(rows).toHaveLength(3);

    const [unknownRow, noneRow, boundRow] = rows;

    expect(unknownRow).toHaveAttribute("data-bindings-kind", "unknown");
    expect(
      within(unknownRow).getByTestId("tenant-bindings-unknown")
    ).toHaveTextContent("bindings unknown");
    expect(within(unknownRow).queryByTestId("tenant-bindings-none")).toBeNull();

    expect(noneRow).toHaveAttribute("data-bindings-kind", "none");
    expect(
      within(noneRow).getByTestId("tenant-bindings-none")
    ).toHaveTextContent("no tenant bindings");
    expect(within(noneRow).queryByTestId("tenant-bindings-unknown")).toBeNull();

    expect(boundRow).toHaveAttribute("data-bindings-kind", "bound");
    const chips = within(boundRow).getAllByTestId("tenant-binding-chip");
    expect(chips.map((c) => c.textContent)).toEqual(["acme", "bbbbbbbb"]);
    expect(chips[0]).toHaveAttribute(
      "title",
      expect.stringContaining(`Tenant ${TENANT_A} · last active `)
    );
    expect(chips[1]).toHaveAttribute(
      "title",
      `Tenant ${TENANT_B} · last active never`
    );
    expect(
      within(boundRow).queryByTestId("tenant-bindings-unknown")
    ).toBeNull();
    expect(within(boundRow).queryByTestId("tenant-bindings-none")).toBeNull();
  });

  it("keeps the existing device identity elements on the row", async () => {
    getRunnersMock.mockResolvedValue([device("4".repeat(32), null)]);

    renderList();

    await userEvent.click(await screen.findByText("device-4"));
    expect(screen.getByTestId("device-deregister-button")).toBeInTheDocument();
    expect(screen.getByTestId("device-id")).toHaveTextContent("4".repeat(32));
  });
});

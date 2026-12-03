/**
 * GroupList against a mocked transport: the empty state names the project,
 * the runner hint's present/absent arms, and the registry-veto 409 (plan
 * `2026-09-17-regression-tests-target-the-selected-project` Phase 2). The hooks
 * and helpers are REAL; only `httpClient`, the toaster and the tenant context
 * are stubbed.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";

const get = vi.fn();
const fetchMock = vi.fn();
const post = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    get: (...args: unknown[]) => get(...args),
    fetch: (...args: unknown[]) => fetchMock(...args),
    post: (...args: unknown[]) => post(...args),
    patch: (...args: unknown[]) => patch(...args),
    put: vi.fn(),
    delete: vi.fn(),
  },
}));

const patch = vi.fn();
const toastError = vi.fn();
vi.mock("sonner", () => ({
  toast: {
    error: (...args: unknown[]) => toastError(...args),
    success: vi.fn(),
  },
}));

vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: [{ id: "t-shop", slug: "shop", name: "Pizza Shop" }],
    activeTenantId: "t-shop",
    isMultiTenant: false,
    loading: false,
    error: null,
    setActiveTenantId: () => {},
    refresh: async () => true,
  }),
}));

import { GroupList } from "./GroupList";
import { RUNNER_HINT_POLL_MS } from "../_hooks/runnerAvailability";

const GROUP = {
  group_id: "g1",
  name: "Menu",
  target_url: "https://example.com",
  enabled: true,
  condition_count: 1,
  last_status: null,
};
const DEV = "aaaaaaaa-0000-0000-0000-000000000001";

type Answer = unknown | Error;
function route(answers: { groups: Answer; health: Answer; drain?: Answer }) {
  get.mockImplementation(async (url: string) => {
    const pick = url.endsWith("/conditions/groups")
      ? answers.groups
      : new Error(`unexpected GET ${url}`);
    if (pick instanceof Error) throw pick;
    return pick;
  });
  // `/fleet/health` and `/fleet/drain` are read through `httpClient.fetch`
  // (the typed client's `fetchFleetHealth` / `fetchFleetDrain`), so their
  // answers arrive as a Response.
  fetchMock.mockImplementation(async (url: string) => {
    const pick = url.endsWith("/fleet/health")
      ? answers.health
      : url.endsWith("/fleet/drain")
        ? (answers.drain ?? { drains: {} })
        : new Error(`unexpected fetch ${url}`);
    if (pick instanceof Error) throw pick;
    return new Response(JSON.stringify(pick), { status: 200 });
  });
}

beforeEach(() => {
  get.mockReset();
  fetchMock.mockReset();
  post.mockReset();
  patch.mockReset();
  toastError.mockReset();
});

describe("GroupList empty state", () => {
  it("names the project and says groups belong to one project", async () => {
    route({ groups: [], health: new Error("GET x failed: 403 - no") });
    render(<GroupList />);
    const empty = await screen.findByTestId("conditions-empty");
    expect(empty.textContent).toContain("No condition groups in Pizza Shop");
    expect(
      screen.getByText(/Each group belongs to one project/).textContent
    ).toContain("appear when you switch to it");
  });
});

describe("GroupList runner hint", () => {
  it("shows no hint when an online device can take the run", async () => {
    route({
      groups: [GROUP],
      health: { devices: [{ device_id: DEV, within_dispatch_window: true }] },
    });
    render(<GroupList />);
    await screen.findByText("Menu");
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/operations/fleet/drain",
        expect.anything()
      )
    );
    expect(screen.queryByTestId("conditions-runner-hint")).toBeNull();
  });

  it("shows the hint by Run when no device is online, and Run stays enabled", async () => {
    route({
      groups: [GROUP],
      health: { devices: [{ device_id: DEV, within_dispatch_window: false }] },
    });
    render(<GroupList />);
    const hint = await screen.findByTestId("conditions-runner-hint");
    expect(hint.textContent).toContain("No runner paired to “Pizza Shop”");
    const run = screen.getByTestId("run-group");
    expect(run.hasAttribute("disabled")).toBe(false);
    expect(run.getAttribute("aria-describedby")).toBe("conditions-runner-hint");
  });

  it("withdraws the hint when a later roster read fails (a failed read is unknown, not 'no runners')", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      route({
        groups: [GROUP],
        health: {
          devices: [{ device_id: DEV, within_dispatch_window: false }],
        },
      });
      render(<GroupList />);
      // First poll answers: no device checked in, so the hint is shown.
      expect(await screen.findByTestId("conditions-runner-hint")).toBeTruthy();

      // The next poll is refused (a non-operator's 403).
      route({
        groups: [GROUP],
        health: new Error(
          "GET /api/v1/operations/fleet/health failed: 403 - forbidden"
        ),
      });
      const healthCalls = () =>
        fetchMock.mock.calls.filter((c) =>
          String(c[0]).endsWith("/fleet/health")
        ).length;
      const before = healthCalls();
      await act(async () => {
        await vi.advanceTimersByTimeAsync(RUNNER_HINT_POLL_MS);
      });
      await waitFor(() => expect(healthCalls()).toBeGreaterThan(before));
      await waitFor(() =>
        expect(screen.queryByTestId("conditions-runner-hint")).toBeNull()
      );
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("GroupList manual run veto", () => {
  it("renders the registry veto's message on a 409, not a generic failure", async () => {
    route({ groups: [GROUP], health: { devices: [] } });
    const coord = {
      error: "spawn_vetoed",
      agent_name: "condition_autodispatch",
      disposition: "block",
      hint: "condition checks are disabled in this tenant's agent registry",
    };
    post.mockRejectedValue(
      new Error(
        "POST /api/v1/conditions/groups/g1/run failed: 409 - " +
          JSON.stringify({ error: "conflict", message: JSON.stringify(coord) })
      )
    );
    render(<GroupList />);
    await userEvent.click(await screen.findByTestId("run-group"));
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    const text = String(toastError.mock.calls[0]?.[0]);
    expect(text).toContain("turned off for this project");
    expect(text).toContain(coord.hint);
    expect(text).not.toContain("Failed to start run");
  });
});

/**
 * The groups the store's kinds add (plan
 * `2026-11-26-acceptance-results-are-not-kept-and-the-regression-tests-page-has-no-role-beside-ci`
 * Phase 14).
 */
const INGESTED = {
  group_id: "g-ci",
  name: "Shop acceptance",
  target_url: "https://github.com/meryts/shop/actions/workflows/spec-ci.yml",
  enabled: true,
  condition_count: 2,
  last_status: "pass",
  kind: "ingested-spec",
  ingested: true,
  ingest_source: {
    producer: "github_job_log",
    repo: "Meryts/bauhaus-b2b-shop",
    workflow: "spec-ci.yml",
    job: "spec-ci",
    grammar: "uib-spec-ci-v1",
  },
  ingest_state: { state: "read", listed_at: "2026-11-30T10:00:00Z" },
  oracle: "deterministic",
  calibrated: null,
  next_ingest_at: "2026-11-30T10:10:00Z",
};
const JUDGED = {
  ...GROUP,
  last_status: "pass",
  kind: "judged",
  ingested: false,
  ingest_source: null,
  ingest_state: null,
  oracle: "model",
  calibrated: false,
};

function rowOf(name: string): HTMLElement {
  const row = screen.getByText(name).closest("div.rounded-lg");
  if (!row) throw new Error(`no row for ${name}`);
  return row as HTMLElement;
}

describe("GroupList kinds", () => {
  it("an ingested group renders no edit control", async () => {
    route({ groups: [JUDGED, INGESTED], health: { devices: [] } });
    render(<GroupList />);
    const ingested = rowOf(
      await screen.findByText("Shop acceptance").then((e) => e.textContent!)
    );
    expect(within(ingested).queryByTestId("run-group")).toBeNull();
    expect(within(ingested).queryByTestId("edit-group")).toBeNull();
    expect(within(ingested).getByTestId("ingest-source").textContent).toContain(
      "Meryts/bauhaus-b2b-shop › spec-ci.yml › spec-ci"
    );
    // The control: the judged group in the same list keeps its controls.
    const judged = rowOf("Menu");
    expect(within(judged).getByTestId("run-group")).toBeTruthy();
    expect(within(judged).getByTestId("edit-group")).toBeTruthy();
  });

  it("an unread listing renders unknown", async () => {
    route({
      groups: [
        {
          ...INGESTED,
          ingest_state: {
            state: "unknown",
            reason: "listing_unread",
            unread_since: "2026-11-30T09:00:00Z",
            last_error: "GitHub answered 403",
          },
          next_ingest_at: null,
        },
      ],
      health: { devices: [] },
    });
    render(<GroupList />);
    const state = await screen.findByTestId("ingest-state");
    expect(state.textContent).toContain(
      "Unknown — the source could not be read"
    );
    expect(state.textContent).toContain("GitHub answered 403");
  });

  it("a never-listed source renders unknown, not empty", async () => {
    route({
      groups: [
        {
          ...INGESTED,
          last_status: null,
          ingest_state: { state: "unknown", reason: "never_listed" },
          next_ingest_at: null,
        },
      ],
      health: { devices: [] },
    });
    render(<GroupList />);
    expect((await screen.findByTestId("ingest-state")).textContent).toContain(
      "Unknown — the source has not been read yet"
    );
    expect(screen.getByText("No run yet")).toBeTruthy();
  });

  it("a model verdict never renders the pass badge", async () => {
    route({ groups: [JUDGED, INGESTED], health: { devices: [] } });
    render(<GroupList />);
    const judged = rowOf((await screen.findByText("Menu")).textContent!);
    expect(within(judged).queryByText("Pass")).toBeNull();
    expect(within(judged).getByTestId("uncalibrated-badge")).toBeTruthy();
    // The control: the deterministic group's pass is a pass.
    expect(within(rowOf("Shop acceptance")).getByText("Pass")).toBeTruthy();
  });

  it("the kind filter narrows the list", async () => {
    route({ groups: [JUDGED, INGESTED], health: { devices: [] } });
    render(<GroupList />);
    await screen.findByText("Menu");
    expect(screen.getByText("Shop acceptance")).toBeTruthy();
    await userEvent.click(screen.getByTestId("kind-filter"));
    await userEvent.click(
      await screen.findByRole("option", { name: "CI acceptance" })
    );
    await waitFor(() => expect(screen.queryByText("Menu")).toBeNull());
    expect(screen.getByText("Shop acceptance")).toBeTruthy();
  });

  it("drops a filter whose kind left the list, rather than hiding every group", async () => {
    route({ groups: [JUDGED, INGESTED], health: { devices: [] } });
    const { unmount } = render(<GroupList />);
    await screen.findByText("Menu");
    await userEvent.click(screen.getByTestId("kind-filter"));
    await userEvent.click(
      await screen.findByRole("option", { name: "CI acceptance" })
    );
    await waitFor(() => expect(screen.queryByText("Menu")).toBeNull());
    // A reload drops the filtered kind: the list now holds only the judged
    // group (as after the last ingested group was deleted elsewhere).
    route({ groups: [JUDGED], health: { devices: [] } });
    patch.mockResolvedValue(undefined);
    await userEvent.click(
      within(rowOf("Shop acceptance")).getByRole("switch", { name: "Enabled" })
    );
    expect(await screen.findByText("Menu")).toBeTruthy();
    unmount();
  });

  it("offers no kind filter when every group is one kind", async () => {
    route({ groups: [JUDGED], health: { devices: [] } });
    render(<GroupList />);
    await screen.findByText("Menu");
    expect(screen.queryByTestId("kind-filter")).toBeNull();
  });

  it("puts a group that needs attention before one that passed", async () => {
    const failing = {
      ...INGESTED,
      group_id: "g-f",
      name: "Zeta checks",
      last_status: "fail",
    };
    route({ groups: [INGESTED, failing], health: { devices: [] } });
    render(<GroupList />);
    await screen.findByText("Zeta checks");
    const zeta = screen.getByText("Zeta checks");
    const shop = screen.getByText("Shop acceptance");
    // DOCUMENT_POSITION_FOLLOWING: the passing group comes after the failing one.
    expect(
      zeta.compareDocumentPosition(shop) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
  });
});

describe("GroupList refused writes", () => {
  it("a 403 from a condition write shows its reason as text", async () => {
    route({ groups: [JUDGED], health: { devices: [] } });
    patch.mockRejectedValue(
      new Error(
        "PATCH /api/v1/conditions/groups/g1 failed: 403 - " +
          JSON.stringify({
            error: "forbidden",
            message: JSON.stringify({
              error: "insufficient role",
              required: "operator",
              held: ["helper"],
            }),
          })
      )
    );
    render(<GroupList />);
    await userEvent.click(
      await screen.findByRole("switch", { name: "Enabled" })
    );
    await waitFor(() => expect(toastError).toHaveBeenCalledTimes(1));
    const text = String(toastError.mock.calls[0]?.[0]);
    expect(text).toContain("Not allowed: your role does not allow this");
    expect(text).toContain("operator");
    expect(text).not.toContain("Failed to update group");
  });
});

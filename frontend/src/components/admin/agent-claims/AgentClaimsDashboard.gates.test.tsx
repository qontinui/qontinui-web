/**
 * `/admin/agent-claims` gate reads — plan
 * `2026-12-02-coord-gates-page-cannot-reach-gates-older-than-its-newest-200`
 * Phase 3, tests 1, 2 and 4.
 *
 * The dashboard's Gates section shows coord's default gate page (the newest
 * 100, any verdict). It must say how much of the tenant that is, must not
 * decide (the gates page is the one decision surface with full reach), and
 * the Active claims gate column must read each held anchor's open gates
 * itself rather than count them out of that page — never a `0` for an
 * anchor it did not read. Each test names the mutation that turns it red.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type {
  GateListEntry,
  GatesListQuery,
  GatesListResponse,
} from "@/lib/api/operations/coordGates";

const fetchGatesList = vi.fn();
vi.mock("@/lib/api/operations/coordGates", async (importActual) => ({
  ...(await importActual<typeof import("@/lib/api/operations/coordGates")>()),
  fetchGatesList: (...a: unknown[]) => fetchGatesList(...a),
}));

const fetchActiveClaims = vi.fn();
vi.mock("@/lib/api/operations/claims", () => ({
  CLAIMS_ROUTES_LABEL: "/api/v1/operations/claims/*",
  fetchAgentStatus: async () => ({ agents: [], count: 0 }),
  fetchActiveClaims: (...a: unknown[]) => fetchActiveClaims(...a),
  fetchRecentConflicts: async () => ({ entries: [] }),
  fetchClaimSteals: async () => ({ rows: [] }),
}));

import AgentClaimsDashboard, {
  ANCHOR_READS_IN_FLIGHT,
} from "./AgentClaimsDashboard";

const APPROVAL_ID = "14b35d13-6764-46f4-98be-fbd1cf6108cb";

function gate(overrides: Partial<GateListEntry> = {}): GateListEntry {
  return {
    gate_id: "00000000-0000-4000-8000-000000000001",
    claim_kind: null,
    resource_key: null,
    plan_id: null,
    phase_name: null,
    predicate: { kind: "pr_merged" },
    verdict: "open",
    verdict_reason: null,
    created_at: "2026-12-07T12:00:00Z",
    evaluated_at: null,
    cleared_at: null,
    ...overrides,
  } as GateListEntry;
}

function holder(resourceKey: string) {
  return {
    kind: "phase",
    resource_key: resourceKey,
    machine_id: "m-1",
    ttl_seconds: 60,
  };
}

/** Answer the section's unfiltered read with `page`, and anchor reads by key. */
function serve(
  page: GatesListResponse,
  byAnchor: Record<string, () => Promise<GatesListResponse>> = {}
) {
  fetchGatesList.mockImplementation(
    async (_opts: unknown, query: GatesListQuery = {}) => {
      if (query.resourceKey === undefined) return page;
      const answer = byAnchor[query.resourceKey];
      if (!answer) throw new Error("GET /gates/list failed: 404 - none");
      return answer();
    }
  );
}

const cellFor = async (resourceKey: string) => {
  const row = (await screen.findAllByTestId("claims-active-row")).find((r) =>
    r.textContent?.includes(resourceKey)
  )!;
  return within(row).getByTestId("claims-gate-count");
};

beforeEach(() => {
  fetchGatesList.mockReset();
  fetchActiveClaims.mockReset();
  fetchActiveClaims.mockResolvedValue({
    kind: "phase",
    prefix: "",
    holders: [],
    truncated: false,
  });
});

describe("the Gates section", () => {
  it("1: says newest N of M, and 'N shown, total unknown' when coord has no total", async () => {
    // Break: read `total ?? shown`.
    serve({ gates: [gate()], shown: 100, total: 18246, truncated: true });
    const a = render(<AgentClaimsDashboard />);
    expect((await screen.findByTestId("gates-section-count")).textContent).toBe(
      "newest 100 of 18246 gates"
    );
    a.unmount();

    for (const page of [
      { gates: [gate()], shown: 100, truncated: true },
      { gates: [gate()], shown: 100, total: null, truncated: true },
    ]) {
      serve(page);
      const r = render(<AgentClaimsDashboard />);
      expect(
        (await screen.findByTestId("gates-section-count")).textContent
      ).toBe("100 shown, total unknown");
      r.unmount();
    }
  });

  it("2: an open approval offers no Approve or Reject, only a link to the gates page", async () => {
    // Break: keep the buttons.
    serve({
      gates: [
        gate({
          gate_id: APPROVAL_ID,
          predicate: { kind: "operator_approval" },
        }),
      ],
      shown: 1,
      total: 1,
      truncated: false,
    });
    render(<AgentClaimsDashboard />);
    const section = screen.getByTestId("gates-section");
    const link = await within(section).findByTestId("gate-decide-link");
    expect(link.getAttribute("href")).toBe(
      `/admin/coord/gates?gate=${APPROVAL_ID}`
    );
    expect(
      within(section).queryByRole("button", { name: /approve/i })
    ).toBeNull();
    expect(
      within(section).queryByRole("button", { name: /reject/i })
    ).toBeNull();
    expect(screen.queryByTestId("gate-approve-btn")).toBeNull();
    expect(screen.queryByTestId("gate-reject-btn")).toBeNull();
  });
});

describe("the Active claims gate column", () => {
  it("4: reads each anchor itself — 1 from its own read, – when that read fails, never 0", async () => {
    // Break: restore `?? 0` over the section's global read.
    fetchActiveClaims.mockResolvedValue({
      kind: "phase",
      prefix: "",
      holders: [
        holder("plan:old:1"),
        holder("plan:down:1"),
        holder("plan:legacy:1"),
        holder("plan:many:1"),
        holder("plan:none:1"),
      ],
      truncated: false,
    });
    // The newest-100 page carries none of these anchors' gates.
    serve(
      { gates: [gate()], shown: 100, total: null, truncated: true },
      {
        "plan:old:1": async () => ({
          gates: [gate({ claim_kind: "phase", resource_key: "plan:old:1" })],
          shown: 1,
          total: 1,
          truncated: false,
        }),
        "plan:down:1": async () => {
          throw new Error("GET /gates/list failed: 502 - coord down");
        },
        // An older coord: a bare array says nothing about completeness.
        "plan:legacy:1": async () => [gate()],
        "plan:many:1": async () => ({
          gates: [],
          shown: 100,
          total: null,
          truncated: true,
        }),
        "plan:none:1": async () => ({
          gates: [],
          shown: 0,
          total: 0,
          truncated: false,
        }),
      }
    );
    render(<AgentClaimsDashboard />);
    await waitFor(async () =>
      expect((await cellFor("plan:old:1")).dataset.count).toBe("1")
    );
    await waitFor(async () =>
      expect((await cellFor("plan:down:1")).dataset.count).toBe("–")
    );
    expect((await cellFor("plan:legacy:1")).dataset.count).toBe("–");
    // The dash's reason is said once, in words, per state (no title).
    const reasonOf = async (k: string) =>
      within(await cellFor(k)).getByTestId("claims-gate-unknown-reason")
        .textContent;
    expect(await reasonOf("plan:down:1")).toMatch(/failed/);
    expect(await reasonOf("plan:legacy:1")).toMatch(/did not say whether/);
    const cell = within(await cellFor("plan:down:1"));
    expect(cell.getByTestId("claims-gate-unknown")).not.toHaveAttribute(
      "title"
    );
    // The focusable dash is named "count unknown" and described by the
    // reason, closed or open; keyboard focus shows the reason to sighted
    // users, and the open tooltip adds no exposed copy of it.
    const reason = (await reasonOf("plan:down:1")) ?? "";
    const trigger = cell.getByTestId("claims-gate-unknown");
    expect(trigger).toHaveAccessibleName("Gate count unknown");
    expect(trigger).toHaveAccessibleDescription(reason);
    act(() => trigger.focus());
    const popup = await screen.findByTestId("claims-gate-unknown-popup");
    expect(popup.textContent).toContain(reason);
    expect(trigger).toHaveAccessibleDescription(reason);
    const exposed = screen
      .getAllByText((_, el) => el?.textContent === reason)
      .filter((el) => !el.closest('[aria-hidden="true"]'));
    expect(exposed).toHaveLength(1);
    // Escape dismisses it.
    fireEvent.keyDown(document.activeElement ?? document.body, {
      key: "Escape",
    });
    await waitFor(() =>
      expect(screen.queryByTestId("claims-gate-unknown-popup")).toBeNull()
    );
    await waitFor(async () =>
      expect((await cellFor("plan:many:1")).dataset.count).toBe("≥100")
    );
    await waitFor(async () =>
      expect((await cellFor("plan:none:1")).dataset.count).toBe("0")
    );
    expect(fetchGatesList).toHaveBeenCalledWith(expect.anything(), {
      verdict: "open",
      claimKind: "phase",
      resourceKey: "plan:old:1",
      limit: 100,
    });
  });

  it("4b: never has more than four anchor reads in flight", async () => {
    // Break: start every anchor read at once.
    const keys = Array.from({ length: 9 }, (_, i) => `plan:k${i}:1`);
    fetchActiveClaims.mockResolvedValue({
      kind: "phase",
      prefix: "",
      holders: keys.map(holder),
      truncated: false,
    });
    let inFlight = 0;
    let peak = 0;
    const slow = () => async () => {
      inFlight += 1;
      peak = Math.max(peak, inFlight);
      await new Promise((r) => setTimeout(r, 5));
      inFlight -= 1;
      return { gates: [], shown: 0, total: 0, truncated: false };
    };
    serve(
      { gates: [], shown: 0, total: 0, truncated: false },
      Object.fromEntries(keys.map((k) => [k, slow()]))
    );
    render(<AgentClaimsDashboard />);
    await waitFor(async () =>
      expect((await cellFor("plan:k8:1")).dataset.count).toBe("0")
    );
    expect(peak).toBe(ANCHOR_READS_IN_FLIGHT);
    expect(ANCHOR_READS_IN_FLIGHT).toBe(4);
  });

  it("4c: leaving the page stops the anchor readers at their next anchor", async () => {
    // Break: clear only the interval on unmount (leave the generation as is).
    const keys = Array.from({ length: 9 }, (_, i) => `plan:k${i}:1`);
    fetchActiveClaims.mockResolvedValue({
      kind: "phase",
      prefix: "",
      holders: keys.map(holder),
      truncated: false,
    });
    const release: Array<() => void> = [];
    let anchorReads = 0;
    const held = () => () => {
      anchorReads += 1;
      return new Promise<GatesListResponse>((resolve) =>
        release.push(() =>
          resolve({ gates: [], shown: 0, total: 0, truncated: false })
        )
      );
    };
    serve(
      { gates: [], shown: 0, total: 0, truncated: false },
      Object.fromEntries(keys.map((k) => [k, held()]))
    );
    const view = render(<AgentClaimsDashboard />);
    await waitFor(() => expect(anchorReads).toBe(ANCHOR_READS_IN_FLIGHT));
    view.unmount();
    for (const r of release.splice(0)) r();
    await new Promise((r) => setTimeout(r, 20));
    expect(anchorReads).toBe(ANCHOR_READS_IN_FLIGHT);
  });

  it("4d: a changed set reads only its new anchors, not every anchor again", async () => {
    // Break: queue every held anchor on a set change (the full re-read the
    // effect keyed on the set used to start).
    let keys = ["plan:a:1", "plan:b:1", "plan:c:1"];
    fetchActiveClaims.mockImplementation(async () => ({
      kind: "phase",
      prefix: "",
      holders: keys.map(holder),
      truncated: false,
    }));
    const reads: string[] = [];
    fetchGatesList.mockImplementation(
      async (_opts: unknown, query: GatesListQuery = {}) => {
        if (query.resourceKey !== undefined) reads.push(query.resourceKey);
        return { gates: [], shown: 0, total: 0, truncated: false };
      }
    );
    render(<AgentClaimsDashboard />);
    await waitFor(async () =>
      expect((await cellFor("plan:c:1")).dataset.count).toBe("0")
    );
    expect([...reads].sort()).toEqual(keys);
    keys = [...keys, "plan:d:1"];
    // A new claim read (the prefix filter changed), not the Refresh button,
    // which re-reads every anchor by design (4f).
    fireEvent.change(screen.getByTestId("claims-active-prefix-input"), {
      target: { value: "plan:" },
    });
    await waitFor(async () =>
      expect((await cellFor("plan:d:1")).dataset.count).toBe("0")
    );
    await new Promise((r) => setTimeout(r, 20));
    expect([...reads].sort()).toEqual([
      "plan:a:1",
      "plan:b:1",
      "plan:c:1",
      "plan:d:1",
    ]);
  });

  it("4f: a manual Refresh re-reads every held anchor's gates", async () => {
    // Break: let Refresh re-read only the claims (and so only anchors that
    // newly appear), leaving held anchors' counts to the full-pass clock.
    const keys = ["plan:a:1", "plan:b:1"];
    fetchActiveClaims.mockImplementation(async () => ({
      kind: "phase",
      prefix: "",
      holders: keys.map(holder),
      truncated: false,
    }));
    let open = 0;
    const reads: string[] = [];
    fetchGatesList.mockImplementation(
      async (_opts: unknown, query: GatesListQuery = {}) => {
        if (query.resourceKey === undefined)
          return { gates: [], shown: 0, total: 0, truncated: false };
        reads.push(query.resourceKey);
        const gates = Array.from({ length: open }, () =>
          gate({ claim_kind: "phase", resource_key: query.resourceKey })
        );
        return { gates, shown: open, total: open, truncated: false };
      }
    );
    render(<AgentClaimsDashboard />);
    await waitFor(async () =>
      expect((await cellFor("plan:b:1")).dataset.count).toBe("0")
    );
    expect([...reads].sort()).toEqual(keys);
    open = 1;
    fireEvent.click(screen.getByTestId("claims-active-refresh"));
    await waitFor(async () =>
      expect((await cellFor("plan:a:1")).dataset.count).toBe("1")
    );
    await waitFor(async () =>
      expect((await cellFor("plan:b:1")).dataset.count).toBe("1")
    );
    expect([...reads].sort()).toEqual([
      "plan:a:1",
      "plan:a:1",
      "plan:b:1",
      "plan:b:1",
    ]);
  });

  it("4g: Refresh clicks during a pass start one more pass after it, never a stack", async () => {
    // Break: queue the held anchors at once on each click (the anchors in
    // flight are then skipped, and no pass follows the one running), or
    // refuse a click while reads are running.
    const keys = ["plan:a:1", "plan:b:1"];
    fetchActiveClaims.mockImplementation(async () => ({
      kind: "phase",
      prefix: "",
      holders: keys.map(holder),
      truncated: false,
    }));
    const reads: string[] = [];
    const pending: Array<() => void> = [];
    let hold = true;
    fetchGatesList.mockImplementation(
      async (_opts: unknown, query: GatesListQuery = {}) => {
        if (query.resourceKey === undefined)
          return { gates: [], shown: 0, total: 0, truncated: false };
        reads.push(query.resourceKey);
        if (hold) await new Promise<void>((r) => pending.push(r));
        return { gates: [], shown: 0, total: 0, truncated: false };
      }
    );
    render(<AgentClaimsDashboard />);
    await waitFor(() => expect(reads).toHaveLength(2));
    for (let i = 0; i < 3; i++)
      fireEvent.click(screen.getByTestId("claims-active-refresh"));
    expect(reads).toHaveLength(2);
    hold = false;
    await act(async () => {
      for (const r of pending.splice(0)) r();
    });
    await waitFor(() => expect(reads).toHaveLength(4));
    await act(async () => {
      await new Promise((r) => setTimeout(r, 50));
    });
    expect([...reads].sort()).toEqual([
      "plan:a:1",
      "plan:a:1",
      "plan:b:1",
      "plan:b:1",
    ]);
  });

  it("4e: claim churn does not hold off the full pass over every anchor", async () => {
    // Break: restart the full-pass clock on every set change (a 10 s churn
    // under a 30 s clock then never re-reads an anchor already answered).
    vi.useFakeTimers({ toFake: ["setInterval", "clearInterval", "Date"] });
    try {
      let polls = 0;
      fetchActiveClaims.mockImplementation(async () => {
        polls += 1;
        return {
          kind: "phase",
          prefix: "",
          holders: ["plan:base:1", `plan:new${polls}:1`].map(holder),
          truncated: false,
        };
      });
      const reads: string[] = [];
      fetchGatesList.mockImplementation(
        async (_opts: unknown, query: GatesListQuery = {}) => {
          if (query.resourceKey !== undefined) reads.push(query.resourceKey);
          return { gates: [], shown: 0, total: 0, truncated: false };
        }
      );
      render(<AgentClaimsDashboard />);
      await waitFor(async () =>
        expect((await cellFor("plan:base:1")).dataset.count).toBe("0")
      );
      expect(reads.filter((k) => k === "plan:base:1")).toHaveLength(1);
      // Three claim polls, each a new set, before the 30 s pass is due.
      for (let i = 0; i < 3; i++) await vi.advanceTimersByTimeAsync(10_000);
      expect(polls).toBeGreaterThanOrEqual(3);
      await vi.advanceTimersByTimeAsync(2_000);
      expect(reads.filter((k) => k === "plan:base:1")).toHaveLength(2);
    } finally {
      vi.useRealTimers();
    }
  });
});

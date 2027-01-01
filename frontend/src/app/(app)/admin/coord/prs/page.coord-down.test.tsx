/**
 * Component test for /admin/coord/prs — coord-down retention + banner states.
 *
 * Plan 2026-07-16-coord-prs-retain-data-coord-down. The web proxy converts a
 * coord outage into a 200 `{prs: [], total: 0, coord_error}` envelope. The
 * page must RETAIN the last-good rows for the SAME tab (subtle reconnecting
 * hint over the still-rendered table) instead of blanking to "No PRs"; the
 * hard "unavailable" banner is reserved for cold-start outages with nothing
 * to retain. Tab switches during an outage must NOT leak one tab's rows under
 * the other tab's header, and a healthy tab switch shows the loading skeleton
 * rather than a flash of the previous tab's rows.
 *
 * The states under test:
 *   1. degraded after healthy (same tab) → subtle hint + retained rows
 *   2. degraded on the very first fetch  → hard banner + empty state
 *   3. recovery                          → both banners gone, fresh rows
 *   4. tab switch into a degraded fetch  → hard banner, no cross-tab rows
 *   5. healthy tab switch                → skeleton, never stale rows
 *
 * Plus the banner/skeleton exclusion (plan 2026-07-20-*-over-skeleton and its
 * follow-up): a coord banner must never describe data the skeleton is covering,
 * so neither banner may render during a load/tab-switch window. Cases 6-7 pin
 * each banner; case 8 pins the rule itself, so a future third coord banner
 * can't silently reintroduce it.
 */

import { describe, expect, it, vi, beforeEach } from "vitest";
import { act, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import type { PrListResponse, PrRow } from "@/services/admin-dev-service";

const getPrs = vi.fn();

vi.mock("@/services/admin-dev-service", () => ({
  adminDevService: {
    getPrs: (...args: unknown[]) => getPrs(...args),
  },
}));

// Heavyweight children are out of scope — the retention/banner wiring under
// test lives in the page itself. The table stub echoes which rows it received
// so tests can assert exactly what the page passed through.
vi.mock("./_components/PrsTable", () => ({
  PrsTable: ({ prs }: { prs: { pr_number: number }[] }) => (
    <div data-testid="prs-table-stub">
      {prs.map((p) => `#${p.pr_number}`).join(",")}
    </div>
  ),
}));
vi.mock("./_components/DeployStatusStrip", () => ({
  DeployStatusStrip: () => null,
}));

import CoordPrsPage from "./page";

// Minimal row objects. CLEAN, so no row starts the forced 8 s re-read.
function row(n: number, merge_status = "ready"): PrRow {
  return {
    repo: "acme/widgets",
    pr_number: n,
    merge_status,
    merge_state_status: "CLEAN",
  } as unknown as PrRow;
}

function healthy(rows: PrRow[]): PrListResponse {
  return { prs: rows, total: rows.length };
}

function degraded(msg = "timeout waiting for coord"): PrListResponse {
  return { prs: [], total: 0, coord_error: msg };
}

/**
 * Hold the NEXT `getPrs` call open so the loading window is observable, and
 * return the function that lands it. Several cases below need to assert what
 * the page renders *while* a fetch is in flight, which is only reachable with
 * the promise under the test's control.
 */
function heldFetch(): (value: PrListResponse) => void {
  let resolve!: (value: PrListResponse) => void;
  getPrs.mockImplementationOnce(
    () =>
      new Promise<PrListResponse>((r) => {
        resolve = r;
      }),
  );
  return (value) => resolve(value);
}

describe("/admin/coord/prs coord-down retention", () => {
  beforeEach(() => {
    getPrs.mockReset();
  });

  it("retains last-good rows with the subtle hint when a refetch degrades (same tab)", async () => {
    getPrs.mockResolvedValueOnce(healthy([row(1), row(2)]));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1,#2"),
    );

    getPrs.mockResolvedValue(degraded("timeout"));
    await userEvent.click(screen.getByTestId("prs-refresh"));

    await waitFor(() =>
      expect(
        screen.getByTestId("prs-coord-reconnecting"),
      ).toBeInTheDocument(),
    );
    // The last-good rows are still passed to the table — no blanking.
    expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1,#2");
    expect(screen.queryByTestId("prs-empty")).toBeNull();
    // The hard banner is reserved for cold-start outages.
    expect(screen.queryByTestId("prs-coord-unavailable")).toBeNull();
    expect(
      screen.getByTestId("prs-coord-reconnecting").textContent,
    ).toMatch(/showing last data/i);
  });

  // Plan 2026-11-08-consoles-paint-zeros-before-the-first-read-and-the-row-reason-cap-reads-the-viewport
  // Phase 2 step 8: the freshness label is the page's only statement of how
  // old the list is, so it wraps with its group rather than hiding.
  it("renders the freshness label at every width, in a group that wraps", async () => {
    getPrs.mockResolvedValue(healthy([row(1)]));
    render(<CoordPrsPage />);
    const label = await screen.findByTestId("prs-updated-ago");
    expect(label.className.split(/\s+/)).not.toContain("hidden");
    expect(label.className).not.toMatch(
      /(^|\s)(sm|md|lg|xl|2xl):(hidden|inline|block|flex|inline-flex)\b/,
    );
    expect(label.parentElement?.className.split(/\s+/)).toContain(
      "flex-wrap",
    );
  });

  it("shows the hard banner and never claims that no PR is open, when the very first fetch is degraded", async () => {
    getPrs.mockResolvedValue(degraded("boom"));
    render(<CoordPrsPage />);

    await waitFor(() =>
      expect(screen.getByTestId("prs-coord-unavailable")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("prs-empty")).toBeNull();
    expect(screen.queryByTestId("prs-coord-reconnecting")).toBeNull();
  });

  it("clears both banners and shows fresh rows on recovery", async () => {
    getPrs.mockResolvedValueOnce(degraded("boom"));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-coord-unavailable")).toBeInTheDocument(),
    );

    getPrs.mockResolvedValue(healthy([row(7)]));
    await userEvent.click(screen.getByTestId("prs-refresh"));

    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#7"),
    );
    expect(screen.queryByTestId("prs-coord-unavailable")).toBeNull();
    expect(screen.queryByTestId("prs-coord-reconnecting")).toBeNull();
  });

  it("never shows one tab's rows under the other tab's header during an outage", async () => {
    getPrs.mockResolvedValueOnce(healthy([row(1), row(2)]));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1,#2"),
    );

    // The merged-tab fetch resolves degraded-empty: the Open rows must NOT be
    // retained across tabs — accept the empty envelope + hard banner instead.
    getPrs.mockResolvedValue(degraded("coord down"));
    await userEvent.click(screen.getByTestId("coord-prs-tab-merged"));

    await waitFor(() =>
      expect(screen.getByTestId("prs-coord-unavailable")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("prs-empty")).toBeNull();
    expect(screen.queryByTestId("prs-table-stub")).toBeNull();
  });

  it("a tab switch during a refresh reads the new tab and drops the old answer", async () => {
    getPrs.mockResolvedValueOnce(healthy([row(1)]));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1"),
    );
    const landOld = heldFetch();
    await userEvent.click(screen.getByTestId("prs-refresh"));
    const landNew = heldFetch();
    await userEvent.click(screen.getByTestId("coord-prs-tab-merged"));
    expect(getPrs).toHaveBeenCalledTimes(3);

    await act(async () => landOld(healthy([row(2)])));
    expect(screen.getByTestId("prs-loading")).toBeInTheDocument();
    await act(async () => landNew(healthy([row(7, "merged")])));
    expect(screen.getByTestId("prs-table-stub")).toHaveTextContent(/^#7$/);
    expect(screen.getByTestId("prs-refresh")).toBeEnabled();
  });

  it("going back to a tab drops the answer of its first, older read", async () => {
    getPrs.mockResolvedValueOnce(healthy([row(1)]));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1"),
    );
    const landOld = heldFetch();
    await userEvent.click(screen.getByTestId("prs-refresh"));
    heldFetch();
    await userEvent.click(screen.getByTestId("coord-prs-tab-merged"));
    const landNew = heldFetch();
    await userEvent.click(screen.getByTestId("coord-prs-tab-open"));

    await act(async () => landOld(healthy([row(2)])));
    expect(screen.queryByText("#2")).toBeNull();
    await act(async () => landNew(healthy([row(3)])));
    expect(screen.getByTestId("prs-table-stub")).toHaveTextContent(/^#3$/);
  });

  it("an outage on a merged tab with no merged row does not claim to show data", async () => {
    getPrs.mockResolvedValueOnce(healthy([row(1)]));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1"),
    );
    getPrs.mockResolvedValueOnce(healthy([row(1)]));
    await userEvent.click(screen.getByTestId("coord-prs-tab-merged"));
    await waitFor(() =>
      expect(screen.getByTestId("prs-empty")).toBeInTheDocument(),
    );
    getPrs.mockResolvedValue(degraded("boom"));
    await userEvent.click(screen.getByTestId("prs-refresh"));
    await waitFor(() =>
      expect(screen.getByTestId("prs-coord-unavailable")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("prs-coord-reconnecting")).toBeNull();
  });

  it("a read that throws after a tab switch never says that nothing merged", async () => {
    getPrs.mockResolvedValueOnce(healthy([row(1)]));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1"),
    );
    getPrs.mockRejectedValue(new Error("boom"));
    await userEvent.click(screen.getByTestId("coord-prs-tab-merged"));
    await waitFor(() =>
      expect(screen.getByTestId("prs-error")).toHaveTextContent("boom"),
    );
    expect(screen.queryByTestId("prs-loading")).toBeNull();
    expect(screen.queryByTestId("prs-empty")).toBeNull();
    expect(screen.queryByTestId("prs-health")).toBeNull();
    expect(screen.queryByTestId("prs-table-stub")).toBeNull();
  });

  it("shows the skeleton (never stale rows or a premature empty state) during a healthy tab switch", async () => {
    getPrs.mockResolvedValueOnce(healthy([row(1)]));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1"),
    );

    // Hold the merged-tab fetch open so the loading window is observable.
    const land = heldFetch();
    await userEvent.click(screen.getByTestId("coord-prs-tab-merged"));

    await waitFor(() =>
      expect(screen.getByTestId("prs-loading")).toBeInTheDocument(),
    );
    // Neither the previous tab's rows nor a premature empty state may show.
    expect(screen.queryByTestId("prs-table-stub")).toBeNull();
    expect(screen.queryByTestId("prs-empty")).toBeNull();

    land(healthy([]));
    await waitFor(() =>
      expect(screen.getByTestId("prs-empty")).toHaveTextContent(
        "No PRs merged in the last 24h.",
      ),
    );
    expect(screen.queryByTestId("prs-loading")).toBeNull();
  });

  it("suppresses the reconnecting hint during a tab-switch loading window (no hint over skeleton)", async () => {
    // 1. Healthy Open tab with rows.
    getPrs.mockResolvedValueOnce(healthy([row(1), row(2)]));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1,#2"),
    );

    // 2. Degrade in place (same tab) so the subtle hint shows over retained rows.
    getPrs.mockResolvedValue(degraded("timeout"));
    await userEvent.click(screen.getByTestId("prs-refresh"));
    await waitFor(() =>
      expect(screen.getByTestId("prs-coord-reconnecting")).toBeInTheDocument(),
    );
    expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#1,#2");

    // 3. Switch tabs with the next fetch held PENDING: loading=true, but `data`
    //    (the Open rows) survives for retention. The hint keys on retained
    //    `data`, so without the `!loading` guard it would render OVER the
    //    skeleton. Assert only the skeleton shows — both banners suppressed.
    const land = heldFetch();
    await userEvent.click(screen.getByTestId("coord-prs-tab-merged"));

    await waitFor(() =>
      expect(screen.getByTestId("prs-loading")).toBeInTheDocument(),
    );
    // The whole point: no "showing last data" hint painted over the skeleton,
    // and the hard cold-start banner is likewise suppressed (data still has rows).
    expect(screen.queryByTestId("prs-coord-reconnecting")).toBeNull();
    expect(screen.queryByTestId("prs-coord-unavailable")).toBeNull();
    expect(screen.queryByTestId("prs-table-stub")).toBeNull();

    // 4. Land the fetch degraded-empty for the merged tab: the guard didn't
    //    over-suppress — the terminal state is the hard banner + merged empty,
    //    and the subtle hint stays absent (no rows to retain across tabs).
    land(degraded("timeout"));
    await waitFor(() =>
      expect(screen.getByTestId("prs-coord-unavailable")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("prs-empty")).toBeNull();
    expect(screen.queryByTestId("prs-coord-reconnecting")).toBeNull();
    expect(screen.queryByTestId("prs-loading")).toBeNull();
  });

  it("suppresses the hard unavailable banner during a tab-switch loading window (no banner over skeleton)", async () => {
    // Symmetric counterpart of the case above, for the OTHER banner. The hint
    // is suppressed while loading because rows are retained; this is the branch
    // where nothing is retained (degraded-empty), which keys the hard banner.
    //
    // 1. Cold-start outage on the Open tab: hard banner + empty state.
    getPrs.mockResolvedValueOnce(degraded("coord down"));
    render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-coord-unavailable")).toBeInTheDocument(),
    );
    expect(screen.queryByTestId("prs-empty")).toBeNull();

    // 2. Switch tabs with the next fetch held PENDING. `coordError` is still
    //    set from the previous fetch and `data` holds the empty envelope, so
    //    without a `!loading` guard the hard banner renders OVER the skeleton —
    //    asserting "showing no PRs. Retry with Refresh" while a fetch is
    //    already in flight and the Refresh button is disabled.
    const land = heldFetch();
    await userEvent.click(screen.getByTestId("coord-prs-tab-merged"));

    await waitFor(() =>
      expect(screen.getByTestId("prs-loading")).toBeInTheDocument(),
    );
    // The skeleton owns the body: neither banner may claim what it shows.
    expect(screen.queryByTestId("prs-coord-unavailable")).toBeNull();
    expect(screen.queryByTestId("prs-coord-reconnecting")).toBeNull();
    expect(screen.queryByTestId("prs-empty")).toBeNull();

    // 3. Land the fetch HEALTHY with rows — coord had already recovered, so the
    //    banner shown during the loading window was not merely premature but
    //    factually wrong. Both banners clear and the rows render.
    land(healthy([row(8), row(9, "merged")]));
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent(/^#9$/),
    );
    expect(screen.queryByTestId("prs-coord-unavailable")).toBeNull();
    expect(screen.queryByTestId("prs-coord-reconnecting")).toBeNull();
    expect(screen.queryByTestId("prs-loading")).toBeNull();
  });

  it("renders NO coord banner of any kind while the skeleton is up (invariant, catches future banners)", async () => {
    // The two tests above pin the two banners that exist today. This one pins
    // the RULE they both follow, so a third coord banner added later can't
    // silently reintroduce the bug: while `prs-loading` owns the body, nothing
    // matching `prs-coord-*` may be on screen. Must be testid-prefix-based, not
    // role-based — DeployStatusStrip also renders a `role="status"` marker on
    // this page (it is stubbed out here, but the page is not the only owner).
    getPrs.mockResolvedValueOnce(degraded("coord down"));
    const { container } = render(<CoordPrsPage />);
    await waitFor(() =>
      expect(screen.getByTestId("prs-coord-unavailable")).toBeInTheDocument(),
    );

    const land = heldFetch();
    await userEvent.click(screen.getByTestId("coord-prs-tab-merged"));
    await waitFor(() =>
      expect(screen.getByTestId("prs-loading")).toBeInTheDocument(),
    );

    expect(
      container.querySelectorAll('[data-testid^="prs-coord-"]'),
    ).toHaveLength(0);

    land(healthy([row(3, "merged")]));
    await waitFor(() =>
      expect(screen.getByTestId("prs-table-stub")).toHaveTextContent("#3"),
    );
  });
});

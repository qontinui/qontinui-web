/**
 * /admin/coord/ci — rendered.
 *
 * Plan `2026-10-04-ci-dashboard-in-the-dev-ops-console` Phase 4. The pure
 * derivation is pinned by `_lib/ciDashboardStatus.test.ts`; this file pins
 * that the PAGE honours it:
 *
 * 1. **A coord that predates `/coord/ci/overview` (404) is an UNKNOWN
 *    banner** and an amber strip, never an empty fleet and never green.
 * 2. **An unknown pool renders `–`, never `0`, and the strip reads UNKNOWN**
 *    (Phase 4 verification (b), as a unit-level stand-in for the UI Bridge
 *    check).
 * 3. **The authored testids exist** — `ci-page`, `ci-health-strip`,
 *    `ci-pool-row-<pool>`, `ci-repo-row-<repo>`, `ci-freshness-*` — and every
 *    figure on a row has a freshness stamp beside it.
 * 4. **A pool row expands in place** to its per-repo members.
 * 5. **The machines line links to the Overview** (D1: the machine axis stays
 *    there).
 * 6. **The GitHub-hosted CI panel mounts here, directly under the strip**
 *    (Phase 6), and its writes stay gated on admin IN THE ACTIVE TENANT even
 *    though the page itself is member-visible.
 * 7. **The Actions spend tile** (Phase 5b) shows the collector's figure and
 *    links to the Costs page; a failed read is UNKNOWN, never $0; and in
 *    presentation mode it is absent and its read is never sent.
 */

import { beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { RepoCiRow } from "@/components/operations/types";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  usePathname: () => "/admin/coord/ci",
}));

const httpGet = vi.fn();
const httpPut = vi.fn();
vi.mock("@/services/service-factory", () => ({
  httpClient: {
    get: (...a: unknown[]) => httpGet(...a),
    put: (...a: unknown[]) => httpPut(...a),
    // The typed /operations client reads over `httpClient.fetch` (plan
    // 2026-10-04-web-coord-operator-pages-are-monolith-components-with-hand-typed-urls
    // Phase 7): route it through the same GET table. A rejection passes
    // through unchanged, so error-path tests see the identical Error. A PUT
    // (the fleet-policy dial's write) goes to `httpPut` with its parsed
    // body; any other non-GET throws, so a future write cannot silently be
    // answered from the GET table.
    fetch: async (...a: unknown[]) => {
      const init = a[1] as RequestInit | undefined;
      const method = init?.method;
      if (method?.toUpperCase() === "PUT") {
        const out = await httpPut(a[0], JSON.parse(String(init?.body)));
        return new Response(JSON.stringify(out ?? null), { status: 200 });
      }
      if (method !== undefined && method.toUpperCase() !== "GET") {
        throw new Error(
          `httpClient.fetch mock serves GET only; got ${method} ${String(a[0])}`
        );
      }
      return new Response(JSON.stringify(await httpGet(...a)), {
        status: 200,
      });
    },
  },
}));

// The hosted-CI panel's writes are offered to an admin of the ACTIVE tenant
// only (`isActiveTenantCoordAdmin`), so the page reads both contexts.
const authState = {
  user: { is_superuser: false, coord_is_admin: false },
};
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: false, user: authState.user }),
}));
const tenantState: {
  tenants: { id: string; slug: string; name: string; roles?: string[] }[];
  activeTenantId: string | null;
  loading: boolean;
  error: string | null;
} = {
  tenants: [{ id: "t-a", slug: "a", name: "A", roles: ["admin"] }],
  activeTenantId: "t-a",
  loading: false,
  error: null,
};
vi.mock("@/contexts/tenant-context", () => ({
  useTenant: () => ({
    tenants: tenantState.tenants,
    activeTenantId: tenantState.activeTenantId,
    loading: tenantState.loading,
    error: tenantState.error,
  }),
}));
vi.mock("sonner", () => ({
  toast: { success: vi.fn(), warning: vi.fn(), error: vi.fn() },
}));

const ciStream = vi.fn();
vi.mock("@/components/operations/useCiStatusStream", () => ({
  useCiStatusStream: () => ciStream(),
}));

import CoordCiPage from "./page";
import { FixedPresentationMode } from "@/components/presentation/PresentationModeProvider";
import { summary as spendSummary } from "@/app/(app)/overview/_lib/spend-fixtures";

const NOW_ISO = new Date().toISOString();
const WEB = "qontinui/qontinui-web";
const CCFG = "qontinui/qontinui-claude-config";

function measuredPool(over: Record<string, unknown> = {}) {
  return {
    repo: WEB,
    pool: "qontinui,self-hosted",
    state: "measured",
    state_reason: null,
    observed_at: NOW_ISO,
    stale_after_secs: 360,
    poll_ok: true,
    poll_complete: true,
    queued_jobs: 0,
    oldest_queued_age_secs: null,
    threshold_secs: 1800,
    p90_wait_secs: 42,
    eligibility_state: "eligible",
    eligible_runners: 2,
    eligible_registrations: 3,
    unknown_registrations: 0,
    eligible_runners_drained: 0,
    eligibility_observed_at: NOW_ISO,
    required: true,
    required_note: null,
    coverage_note: "repo-registered runners only",
    open_alerts: [],
    ...over,
  };
}

const UNKNOWN_POOL = measuredPool({
  repo: CCFG,
  pool: "qontinui-ccfg,self-hosted",
  state: "unknown",
  state_reason: "registrar unrefreshed",
  poll_ok: false,
  poll_complete: false,
  queued_jobs: null,
  threshold_secs: null,
  p90_wait_secs: null,
  eligibility_state: null,
  eligible_runners: null,
  eligible_registrations: null,
  unknown_registrations: null,
  eligible_runners_drained: null,
  eligibility_observed_at: null,
});

function overviewBody(pools: unknown[], hosted?: unknown) {
  return {
    as_of: NOW_ISO,
    coverage_note: "self-hosted jobs only",
    note: null,
    pools,
    repos: [
      {
        repo: WEB,
        window_hours: 24,
        state: "measured",
        state_reason: null,
        outcomes: {
          pass: 10,
          content_fail: 0,
          infra_shaped: 2,
          neutral: 0,
          unknown: 0,
        },
        hosted: hosted ?? {
          state: "not_measured",
          note: "hosted-only workflows are not sampled",
        },
      },
    ],
  };
}

const CI_ROW: RepoCiRow = {
  repo: WEB,
  main_verdict: "green",
  open_pr_checks: { success: 3, failure: 0, pending: 0 },
  latest_details_url: null,
  main_head_sha: "abc",
  main_verdict_observed_at: NOW_ISO,
  pr_checks_observed_at: NOW_ISO,
};

function route(overview: unknown | Error, spend?: unknown) {
  httpGet.mockImplementation((url: string) => {
    if (spend !== undefined && url.includes("/overview/spend/summary?")) {
      return Promise.resolve(spend);
    }
    if (url.endsWith("/ci/overview")) {
      return overview instanceof Error
        ? Promise.reject(overview)
        : Promise.resolve(overview);
    }
    if (url.endsWith("/pr-merge/merge-economics")) {
      return Promise.resolve({
        as_of: NOW_ISO,
        repos: [{ repo: WEB, candidate_ci_p90_secs: 600 }],
      });
    }
    return Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

beforeEach(() => {
  httpGet.mockReset();
  httpPut.mockReset();
  authState.user = { is_superuser: false, coord_is_admin: false };
  tenantState.tenants = [{ id: "t-a", slug: "a", name: "A", roles: ["admin"] }];
  tenantState.activeTenantId = "t-a";
  tenantState.loading = false;
  tenantState.error = null;
  ciStream.mockReturnValue({
    byRepo: new Map([[WEB, CI_ROW]]),
    connected: true,
    seeded: true,
    error: null,
    asOf: NOW_ISO,
    refetch: vi.fn(),
  });
  try {
    window.localStorage.clear();
  } catch {
    // jsdom without storage — the panels default open either way.
  }
});

describe("/admin/coord/ci — Actions spend tile", () => {
  it("shows the collector's month to date over the ceiling, with a freshness stamp and the Costs link", async () => {
    route(overviewBody([measuredPool()]), spendSummary());
    render(<CoordCiPage />);
    await waitFor(() =>
      expect(screen.getByTestId("ci-actions-spend-stat").textContent).toBe(
        "Actions spend MTD$997.79 / $750.00"
      )
    );
    expect(
      screen.getByTestId("ci-freshness-actions-spend").textContent
    ).not.toContain("unknown");
    expect(
      screen.getByTestId("ci-actions-spend-link").getAttribute("href")
    ).toBe("/overview/financials");
    // The month's read, by SKU, from the first of the month.
    const url = String(
      httpGet.mock.calls.find((c) =>
        String(c[0]).includes("/spend/summary")
      )![0]
    );
    expect(url).toMatch(/group_by=sku/);
    expect(url).toMatch(/from=\d{4}-\d{2}-01/);
  });

  it("a failed spend read is UNKNOWN, never $0, and leaves the health strip alone", async () => {
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("ci-actions-spend-stat").getAttribute("title")
      ).toContain("the read failed")
    );
    const tile = screen.getByTestId("ci-actions-spend");
    expect(tile.getAttribute("data-known")).toBe("false");
    expect(tile.textContent).toContain("UNKNOWN");
    expect(tile.textContent).not.toContain("$0");
    await waitFor(() =>
      expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
        "green"
      )
    );
  });

  it("a poll that fails after a good read drops the amount", async () => {
    vi.useFakeTimers({ shouldAdvanceTime: true });
    try {
      route(overviewBody([measuredPool()]), spendSummary());
      render(<CoordCiPage />);
      const tile = () => screen.getByTestId("ci-actions-spend");
      await waitFor(() => expect(tile().textContent).toContain("$997.79"));
      route(overviewBody([measuredPool()]));
      await act(() => vi.advanceTimersByTimeAsync(10 * 60_000));
      await waitFor(() =>
        expect(tile().getAttribute("data-known")).toBe("false")
      );
      expect(tile().textContent).not.toContain("$997.79");
    } finally {
      vi.useRealTimers();
    }
  });

  it("an answer that carries no figures is UNKNOWN", async () => {
    route(overviewBody([measuredPool()]), { detail: "not a summary" });
    render(<CoordCiPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("ci-actions-spend-stat").getAttribute("title")
      ).toContain("carried no figures")
    );
  });

  it("does not read until the project list has resolved, nor once it failed", async () => {
    const reads = () =>
      httpGet.mock.calls.filter((c) => String(c[0]).includes("/overview/spend"))
        .length;
    route(overviewBody([measuredPool()]), spendSummary());
    tenantState.loading = true;
    const { rerender } = render(<CoordCiPage />);
    await waitFor(() => expect(httpGet).toHaveBeenCalled());
    tenantState.loading = false;
    tenantState.error = "the list failed";
    rerender(<CoordCiPage />);
    expect(reads()).toBe(0);
    expect(
      screen.getByTestId("ci-actions-spend").getAttribute("data-known")
    ).toBe("false");
    // A failure, said as one: not "it has not been read yet".
    expect(screen.getByTestId("ci-actions-spend-stat")).toHaveAttribute(
      "title",
      expect.stringContaining(
        "the read failed (the project list: the list failed)"
      )
    );
    tenantState.error = null;
    rerender(<CoordCiPage />);
    await waitFor(() =>
      expect(
        screen.getByTestId("ci-actions-spend").getAttribute("data-known")
      ).toBe("true")
    );
    expect(reads()).toBe(1);
  });

  it("a project switch drops the last project's figure at once", async () => {
    route(overviewBody([measuredPool()]), spendSummary());
    const { rerender } = render(<CoordCiPage />);
    await waitFor(() =>
      expect(screen.getByTestId("ci-actions-spend").textContent).toContain(
        "$997.79"
      )
    );
    route(overviewBody([measuredPool()]));
    tenantState.activeTenantId = "t-b";
    rerender(<CoordCiPage />);
    expect(screen.getByTestId("ci-actions-spend").textContent).not.toContain(
      "997"
    );
  });

  it("is absent in presentation mode, and its read is never sent", async () => {
    route(overviewBody([measuredPool()]), spendSummary());
    const { container } = render(
      <FixedPresentationMode presenting>
        <CoordCiPage />
      </FixedPresentationMode>
    );
    await waitFor(() =>
      expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
        "green"
      )
    );
    expect(screen.queryByTestId("ci-actions-spend")).toBeNull();
    expect(container.innerHTML).not.toMatch(/997|\$\s?\d/);
    expect(
      httpGet.mock.calls.some((c) => String(c[0]).includes("/overview/spend"))
    ).toBe(false);
  });
});

describe("/admin/coord/ci", () => {
  it("renders a coord 404 as UNKNOWN, never an empty fleet or green", async () => {
    route(new Error("GET /api/v1/operations/ci/overview failed: 404 - "));
    render(<CoordCiPage />);
    const banner = await screen.findByTestId("ci-overview-unknown-banner");
    expect(banner.textContent).toContain("UNKNOWN");
    expect(banner.textContent).toContain("predates the route");
    expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
      "unknown"
    );
    expect(
      screen.getByTestId("ci-health-strip").getAttribute("data-health-level")
    ).toBe("amber");
    expect(screen.getByTestId("ci-pools-empty").textContent).toContain(
      "unknown, not none"
    );
    expect(screen.getByTestId("ci-pools-summary-count").textContent).toBe(
      "– pools"
    );
  });

  it("an unknown pool renders – (never 0) and holds the strip at UNKNOWN", async () => {
    route(overviewBody([measuredPool(), UNKNOWN_POOL]));
    render(<CoordCiPage />);
    const row = await screen.findByTestId(
      "ci-pool-row-qontinui-ccfg,self-hosted"
    );
    expect(row.textContent).not.toMatch(/eligible 0|queued 0/);
    const unknownCells = row.querySelectorAll('[data-known="false"]');
    expect(unknownCells.length).toBeGreaterThan(0);
    for (const c of Array.from(unknownCells)) {
      expect(c.textContent).toContain("–");
      expect(c.getAttribute("title")).toBeTruthy();
    }
    expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
      "unknown"
    );
    expect(screen.getByTestId("ci-health-strip").textContent).toContain(
      "CI capacity UNKNOWN"
    );
    // The measured pool's real zero IS a zero.
    expect(
      screen.getByTestId("ci-pool-row-qontinui,self-hosted").textContent
    ).toContain("queued 0");
  });

  it("renders the authored testids, freshness stamps, and a green strip when everything is measured", async () => {
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);
    await screen.findByTestId("ci-pool-row-qontinui,self-hosted");
    expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
      "green"
    );
    expect(
      screen.getByTestId("ci-health-strip").getAttribute("data-health-level")
    ).toBe("green");
    expect(screen.getByTestId(`ci-repo-row-${WEB}`)).toBeTruthy();
    expect(
      screen.getByTestId("ci-freshness-pool-qontinui,self-hosted")
    ).toBeTruthy();
    expect(screen.getByTestId(`ci-freshness-main-${WEB}`)).toBeTruthy();
    expect(screen.getByTestId("ci-freshness-overview")).toBeTruthy();
    expect(screen.getByTestId("ci-freshness-ci-status")).toBeTruthy();
    // A legacy (not_measured) hosted block is a dash, never a count.
    expect(screen.getByTestId(`ci-repo-row-${WEB}`).textContent).toContain(
      "hosted –"
    );
  });

  it("dates every known figure on the collapsed repo row, and lets the row wrap", async () => {
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);
    const row = await screen.findByTestId(`ci-repo-row-${WEB}`);
    // Collapsed: the detail, which carries its own stamps, is not mounted.
    expect(screen.queryByTestId("ci-repo-detail")).toBeNull();
    const economics = await screen.findByTestId(
      `ci-freshness-economics-row-${WEB}`
    );
    expect(economics.parentElement?.textContent).toContain("cand. p90 10m");
    expect(
      screen.getByTestId(`ci-freshness-prchecks-row-${WEB}`).parentElement
        ?.textContent
    ).toContain("0 failing");
    expect(
      screen.getByTestId(`ci-freshness-repo-outcomes-${WEB}`).parentElement
        ?.textContent
    ).toContain("content fail 0");
    // The label slot is one clipped `nowrap` line; without both classes the
    // figures are cut off. jsdom has no layout, so this pins the classes only.
    const figures = economics.parentElement?.parentElement?.className;
    expect(figures).toContain("flex-wrap");
    expect(figures).toContain("whitespace-normal");
    expect(row.className).toContain("flex-wrap");
  });

  it("dates the hosted refusals by the newest refusal, not by the self-hosted jobs", async () => {
    const refusedAt = new Date(Date.now() - 20 * 3_600_000).toISOString();
    route(
      overviewBody([measuredPool()], {
        state: "observed",
        hosted_refused: 12,
        last_refused_at: refusedAt,
        billing_refusal: null,
      })
    );
    render(<CoordCiPage />);
    const stamp = await screen.findByTestId(`ci-freshness-hosted-row-${WEB}`);
    expect(stamp.textContent).toBe("20h ago");
    expect(stamp.parentElement?.textContent).toContain("hosted ≥12 refused");
    // The self-hosted outcome group no longer claims the hosted figure.
    expect(
      screen.getByTestId(`ci-freshness-repo-outcomes-${WEB}`).parentElement
        ?.textContent
    ).not.toContain("hosted");
  });

  it("puts no stamp beside a figure that is itself unknown", async () => {
    ciStream.mockReturnValue({
      byRepo: new Map(),
      connected: true,
      seeded: true,
      error: null,
      asOf: NOW_ISO,
      refetch: vi.fn(),
    });
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);
    await screen.findByTestId(`ci-repo-row-${WEB}`);
    expect(screen.queryByTestId(`ci-freshness-prchecks-row-${WEB}`)).toBeNull();
  });

  it("a deploy_red repo is its own red row kind, counted apart from main red", async () => {
    ciStream.mockReturnValue({
      byRepo: new Map([[WEB, { ...CI_ROW, main_verdict: "deploy_red" }]]),
      connected: true,
      seeded: true,
      error: null,
      asOf: NOW_ISO,
      refetch: vi.fn(),
    });
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);
    const row = await screen.findByTestId(`ci-repo-row-${WEB}`);
    expect(row.textContent).toContain("deploy: red");
    // The wording table decides the subject: never "main deploy red", which
    // reads as "main is red".
    expect(row.textContent).not.toMatch(/main\s*deploy/i);
    expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
      "red"
    );
    expect(screen.getByTestId("ci-health-strip").textContent).toContain(
      "this deploy failure does not block merges"
    );
    expect(screen.getByTestId("ci-repos-summary-deploy-red").textContent).toBe(
      "✕ deploy red 1"
    );
    expect(screen.getByTestId("ci-repos-panel").textContent).not.toContain(
      "main red"
    );
  });

  it("marks the main-red summary with ✕, as every red count is", async () => {
    ciStream.mockReturnValue({
      byRepo: new Map([[WEB, { ...CI_ROW, main_verdict: "red" }]]),
      connected: true,
      seeded: true,
      error: null,
      asOf: NOW_ISO,
      refetch: vi.fn(),
    });
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);
    await screen.findByTestId(`ci-repo-row-${WEB}`);
    expect(screen.getByTestId("ci-repos-summary-main-red").textContent).toBe(
      "✕ main red 1"
    );
    expect(screen.queryByTestId("ci-repos-summary-deploy-red")).toBeNull();
  });

  it("marks the stuck-pools summary with ✕ too: every red count carries one", async () => {
    route(
      overviewBody([
        measuredPool({
          eligibility_state: "no_eligible_runner",
          eligible_runners: 0,
          queued_jobs: 14,
        }),
      ])
    );
    render(<CoordCiPage />);
    expect(
      (await screen.findByTestId("ci-pools-summary-stuck")).textContent
    ).toBe("✕ stuck 1");
    // Style guide §4.1, red ⇔ ✕: every red summary count on the page.
    const redCounts = document.querySelectorAll(
      "[data-testid^='ci-pools-summary-'].text-red-200, " +
        "[data-testid^='ci-repos-summary-'].text-red-200"
    );
    expect(redCounts.length).toBeGreaterThan(0);
    for (const count of redCounts) expect(count.textContent).toMatch(/^✕ /);
  });

  it("an observed hosted refusal renders as an infra floor on the repo row, never content red", async () => {
    route(
      overviewBody([measuredPool()], {
        state: "observed",
        hosted_refused: 3,
        last_refused_at: NOW_ISO,
        billing_refusal: {
          alert_id: "77",
          opened_at: NOW_ISO,
          last_seen_at: NOW_ISO,
        },
        note: "hosted jobs GitHub never started",
      })
    );
    render(<CoordCiPage />);
    const cell = await screen.findByTestId(`ci-repo-hosted-${WEB}`);
    expect(cell.getAttribute("data-known")).toBe("true");
    expect(cell.getAttribute("data-tone")).toBe("infra");
    expect(cell.textContent).toBe("hosted ≥3 refused (billing)");
    expect(cell.getAttribute("title")).toMatch(/not a code failure/);
    const row = screen.getByTestId(`ci-repo-row-${WEB}`);
    expect(row.textContent).toContain("content fail 0");
    // The level does not move (R3's third case — hosted CI is off, so the
    // floor never self-clears); the strip DETAIL names the billing cause.
    expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
      "green"
    );
    expect(screen.getByTestId("ci-health-strip").textContent).toContain(
      "GitHub Actions billing refusing hosted jobs"
    );
    expect(screen.getByTestId("ci-health-badge-hosted").textContent).toBe(
      "billing refusing hosted ≥3"
    );
  });

  it("a none_observed hosted block renders –, never 0", async () => {
    route(
      overviewBody([measuredPool()], {
        state: "none_observed",
        hosted_refused: null,
        last_refused_at: null,
        billing_refusal: null,
        note: "no hosted refusal in the window",
      })
    );
    render(<CoordCiPage />);
    const cell = await screen.findByTestId(`ci-repo-hosted-${WEB}`);
    expect(cell.getAttribute("data-known")).toBe("false");
    expect(cell.textContent).toBe("hosted –");
    expect(cell.getAttribute("title")).toMatch(/not a measured zero/);
  });

  it("expands a pool row in place to its per-repo members", async () => {
    route(overviewBody([measuredPool(), measuredPool({ repo: CCFG })]));
    render(<CoordCiPage />);
    const row = await screen.findByTestId("ci-pool-row-qontinui,self-hosted");
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    const members = await screen.findByTestId("ci-pool-members");
    expect(within(members).getByTestId(`ci-pool-member-${WEB}`)).toBeTruthy();
    expect(within(members).getByTestId(`ci-pool-member-${CCFG}`)).toBeTruthy();
  });

  it("an open alert on an unknown pool is amber with its age, never 'Stuck'", async () => {
    route(
      overviewBody([
        {
          ...UNKNOWN_POOL,
          open_alerts: [
            {
              alert_id: "918273",
              kind: "ci_job_queue_stalled",
              opened_at: "2026-10-03T09:00:00Z",
              last_seen_at: "2026-10-03T11:30:00Z",
              occurrences: 4,
              current_state_note: "pool not measured since the alert fired",
              summary: "14 queued, oldest 3h12m",
            },
          ],
        },
      ])
    );
    render(<CoordCiPage />);
    const row = await screen.findByTestId(
      "ci-pool-row-qontinui-ccfg,self-hosted"
    );
    expect(
      within(row).getByTestId("ci-pool-status").getAttribute("data-status")
    ).toBe("alert_unconfirmed");
    expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
      "unknown"
    );
    expect(screen.getByTestId("ci-health-strip").textContent).not.toContain(
      "Stuck"
    );
    fireEvent.click(within(row).getAllByRole("button")[0]!);
    const alert = await screen.findByTestId("ci-pool-alert-918273");
    expect(alert.textContent).toContain("at fire time: 14 queued");
    expect(alert.textContent).toContain(
      "pool not measured since the alert fired"
    );
    expect(screen.getByTestId("ci-freshness-alert-918273")).toBeTruthy();
  });

  it("drives data-ci-health=red for a measured required pool with no eligible runner", async () => {
    route(
      overviewBody([
        measuredPool({
          eligibility_state: "no_eligible_runner",
          eligible_runners: 0,
          queued_jobs: 14,
        }),
      ])
    );
    render(<CoordCiPage />);
    await screen.findByTestId("ci-pool-row-qontinui,self-hosted");
    expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
      "red"
    );
    expect(
      screen.getByTestId("ci-health-strip").getAttribute("data-health-level")
    ).toBe("red");
    expect(screen.getByTestId("ci-health-strip").textContent).toContain(
      "Stuck: [qontinui, self-hosted]"
    );
  });

  it("drives data-ci-health=amber for a measured pool over its bound with no alert", async () => {
    route(
      overviewBody([
        measuredPool({ queued_jobs: 3, oldest_queued_age_secs: 4000 }),
      ])
    );
    render(<CoordCiPage />);
    await screen.findByTestId("ci-pool-row-qontinui,self-hosted");
    expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
      "amber"
    );
    expect(screen.getByTestId("ci-health-strip").textContent).toContain(
      "Waiting:"
    );
  });

  it("renders candidate CI p90 from the economics read", async () => {
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);
    const row = await screen.findByTestId(`ci-repo-row-${WEB}`);
    // 600 s from the economics fixture.
    await waitFor(() => expect(row.textContent).toContain("cand. p90 10m"));
  });

  it("lists unattached alerts amber, keyed by alert id, and never turns the strip red", async () => {
    const body = {
      ...overviewBody([measuredPool()]),
      unattached_alerts: [
        {
          repo: WEB,
          pool: "qontinui,self-hosted",
          alert_id: "47990",
          kind: "ci_pool_no_eligible_runner",
          opened_at: "2026-10-03T08:12:00Z",
          last_seen_at: "2026-10-03T08:40:00Z",
          occurrences: 3,
          summary: "0 eligible runners",
          current_state_note: "no persisted pool row matches this alert",
        },
      ],
    };
    route(body);
    render(<CoordCiPage />);
    const row = await screen.findByTestId("ci-alert-unattached-47990");
    expect(row.getAttribute("data-attention")).toBe("waiting");
    expect(row.textContent).toContain("fired 2026-10-03T08:12:00Z");
    expect(row.textContent).toContain("no persisted pool row matches");
    expect(screen.getByTestId("ci-page").getAttribute("data-ci-health")).toBe(
      "unknown"
    );
    expect(screen.getByTestId("ci-health-strip").textContent).not.toContain(
      "Stuck"
    );
  });

  it("stamps repo outcomes with last_observed_at and notes unwatched pools", async () => {
    const body = overviewBody([measuredPool()]);
    body.repos[0] = {
      ...body.repos[0]!,
      last_observed_at: NOW_ISO,
      pools_watched: false,
    } as (typeof body.repos)[number];
    route(body);
    render(<CoordCiPage />);
    const stamp = await screen.findByTestId(
      `ci-freshness-repo-outcomes-${WEB}`
    );
    expect(stamp.textContent).not.toMatch(/NaN|freshness unknown/);
    expect(screen.getByTestId(`ci-repo-no-pools-${WEB}`).textContent).toBe(
      "no watched pools"
    );
  });

  it("a pool with a null observed_at shows 'freshness unknown', never NaN or '–ago'", async () => {
    route(
      overviewBody([
        { ...UNKNOWN_POOL, observed_at: null, stale_after_secs: null },
      ])
    );
    render(<CoordCiPage />);
    const stamp = await screen.findByTestId(
      "ci-freshness-pool-qontinui-ccfg,self-hosted"
    );
    expect(stamp.textContent).toBe("freshness unknown");
    expect(
      screen.getByTestId("ci-pool-row-qontinui-ccfg,self-hosted").textContent
    ).not.toMatch(/NaN|–ago|undefined/);
  });

  it("links the machine axis to the Dev Ops overview", async () => {
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);
    const link = await screen.findByTestId("ci-machines-link");
    expect(link.getAttribute("href")).toBe("/admin/coord/devops");
  });
});

/** Layer the hosted-CI reads over `route()`'s overview + economics routes. */
function withHostedCi(opts: { canEdit: boolean }) {
  const base = httpGet.getMockImplementation();
  httpGet.mockImplementation((url: string) => {
    if (url.includes("/fleet-policy")) {
      return Promise.resolve({
        domain: "github_hosted_ci",
        effective_level: "off",
        master_enabled: true,
        resolved_scope: "tenant",
        can_edit: opts.canEdit,
        keys_not_shown: [],
        keys_not_shown_source: null,
      });
    }
    if (url.includes("/ci-hosting")) {
      return Promise.resolve({
        domain: "github_hosted_ci",
        tenant_default: {
          level: "off",
          resolved_scope: "tenant",
          unknown_reason: null,
        },
        repos: [
          {
            repo: WEB,
            level: "off",
            resolved_scope: "tenant",
            unknown_reason: null,
          },
        ],
        can_edit: opts.canEdit,
      });
    }
    return base
      ? base(url)
      : Promise.reject(new Error(`unexpected GET ${url}`));
  });
}

/** The settings panels start folded; open the hosted-CI one. */
async function openHostedCiPanel(): Promise<HTMLElement> {
  const panel = await screen.findByTestId("github-hosted-ci-panel");
  fireEvent.click(
    within(panel).getByRole("button", { name: /^GitHub-hosted CI/ })
  );
  return panel;
}

describe("/admin/coord/ci — GitHub-hosted CI (Phase 6)", () => {
  it("mounts the panel directly under the strip; a coord without the read renders it UNKNOWN", async () => {
    // `route()` rejects every hosted-CI route — a build that serves neither the
    // hosted-CI read nor the dial yet.
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);

    const panel = await openHostedCiPanel();
    expect(
      await within(panel).findByTestId("github-hosted-ci-repos-error")
    ).toBeInTheDocument();
    expect(
      within(panel).getByTestId("github-hosted-ci-tenant-effective").textContent
    ).toBe("–");
    // Order: strip, then the panel, then the Pools panel.
    const page = screen.getByTestId("ci-page");
    const order = Array.from(
      page.querySelectorAll(
        "[data-testid='ci-health-strip'], [data-testid='github-hosted-ci-panel'], [data-testid='ci-pools-panel']"
      )
    ).map((el) => el.getAttribute("data-testid"));
    expect(order).toEqual([
      "ci-health-strip",
      "github-hosted-ci-panel",
      "ci-pools-panel",
    ]);
  });

  it("an admin of the active tenant gets the tenant write controls", async () => {
    route(overviewBody([measuredPool()]));
    withHostedCi({ canEdit: true });
    render(<CoordCiPage />);

    const panel = await openHostedCiPanel();
    await waitFor(() =>
      expect(
        within(panel).getByTestId("github-hosted-ci-tenant-effective")
          .textContent
      ).toBe("Off")
    );
    expect(
      within(panel).getByTestId("github-hosted-ci-tenant-on")
    ).toBeEnabled();
    expect(within(panel).queryByTestId("github-hosted-ci-readonly")).toBeNull();
  });

  it("a member of the active tenant sees the setting read-only, even when the backend says can_edit", async () => {
    tenantState.tenants = [
      { id: "t-a", slug: "a", name: "A", roles: ["member"] },
      // Admin of ANOTHER tenant must not leak into this one: the union flag is
      // TRUE here, so a page gated on `coord_is_admin` (the cross-tenant
      // union) instead of the active tenant's roles would offer the write.
      { id: "t-b", slug: "b", name: "B", roles: ["admin"] },
    ];
    authState.user = { is_superuser: false, coord_is_admin: true };
    route(overviewBody([measuredPool()]));
    withHostedCi({ canEdit: true });
    render(<CoordCiPage />);

    const panel = await openHostedCiPanel();
    await waitFor(() =>
      expect(
        within(panel).getByTestId("github-hosted-ci-tenant-effective")
          .textContent
      ).toBe("Off")
    );
    expect(
      within(panel).getByTestId("github-hosted-ci-tenant-on")
    ).toBeDisabled();
    expect(
      within(panel).getByTestId("github-hosted-ci-tenant-off")
    ).toBeDisabled();
    expect(
      await within(panel).findByTestId("github-hosted-ci-readonly")
    ).toBeInTheDocument();
  });
});

describe("/admin/coord/ci — room in CI", () => {
  const COORD = "qontinui/qontinui-coord";
  const RUNNER = "qontinui/qontinui-runner";
  const ago = (hours: number) =>
    new Date(Date.now() - hours * 3_600_000).toISOString();
  const known = (value: unknown) => ({ state: "known", value });
  const unknown = (reason: string) => ({ state: "unknown", reason });

  function roomRepo(repo: string, over: Record<string, unknown> = {}) {
    return {
      repo,
      read_at: NOW_ISO,
      heads_in_ci: known(3),
      finished_per_hour: known(4.25),
      wait_hours: known(0.7),
      places: known({ taken: 5, limit: 6, prs: [12, 15], unopened_groups: [] }),
      next: known({
        state: "after_landing",
        at: null,
        waits_for: "landing",
        could_open_since: null,
      }),
      waiting: known({ plans: 16, oldest_at: ago(90) }),
      fit: known({
        fits: 11,
        conflicts: 2,
        not_checked: 3,
        main_sha: "abc",
        worked_out_at: NOW_ISO,
      }),
      days: known(
        Array.from({ length: 7 }, (_, i) => ({
          day: `2026-12-2${i}`,
          opened_in_turn: 2,
          opened_without: 1,
          landed_prs: 3,
          changes_arrived: 9,
          changes_landed: 8,
        }))
      ),
      changes_not_on_main: known(40),
      alarms: known([]),
      ...over,
    };
  }

  const nowSince = (hours: number) =>
    known({
      state: "now",
      at: null,
      waits_for: "nothing",
      could_open_since: ago(hours),
    });

  function routeRoom(repos: unknown[]) {
    route({
      ...overviewBody([measuredPool()]),
      ci_room: {
        as_of: NOW_ISO,
        stale_after_secs: 900,
        repos,
        servers: known([]),
      },
    });
  }

  const strip = () => screen.getByTestId("ci-health-strip");
  const badge = (repo: string) =>
    screen.findByTestId(`ci-health-badge-room-${repo}`);

  it("names each repo where plans wait in the health line, the longest wait first", async () => {
    routeRoom([
      roomRepo(WEB, { waiting: known({ plans: 1, oldest_at: ago(5) }) }),
      roomRepo(COORD),
      roomRepo(RUNNER, { waiting: known({ plans: 0, oldest_at: null }) }),
    ]);
    render(<CoordCiPage />);
    expect((await badge(COORD)).textContent).toBe(
      `coord: 16 plans since ${ago(90).slice(5, 10)}, next pull request after the next landing`
    );
    const ids = Array.from(
      strip().querySelectorAll('[data-testid^="ci-health-badge-room"]')
    ).map((el) => el.getAttribute("data-testid"));
    expect(ids).toEqual([
      `ci-health-badge-room-${COORD}`,
      `ci-health-badge-room-${WEB}`,
    ]);
  });

  it("is red, and says nobody opens it, only after more than three hours", async () => {
    routeRoom([
      roomRepo(COORD, { next: nowSince(14) }),
      roomRepo(WEB, { next: nowSince(1) }),
    ]);
    render(<CoordCiPage />);
    const late = await badge(COORD);
    expect(late.textContent).toContain("can open now, nobody opens it");
    expect(late.className).toContain("text-red-200");
    const fresh = await badge(WEB);
    expect(fresh.textContent).toMatch(/can open now$/);
    expect(fresh.className).not.toContain("text-red-200");
    // The same in the Repos rows.
    expect(
      screen.getByTestId(`ci-repo-room-next-${COORD}`).innerHTML
    ).toContain("text-red-200");
    expect(
      screen.getByTestId(`ci-repo-room-next-${WEB}`).innerHTML
    ).not.toContain("text-red-200");
  });

  it("a coord that does not send ci_room is an amber dash with its reason, in the line and on the row", async () => {
    route(overviewBody([measuredPool()]));
    render(<CoordCiPage />);
    await screen.findByTestId(`ci-repo-row-${WEB}`);
    const b = screen.getByTestId("ci-health-badge-room");
    expect(b.textContent).toBe("room in CI –");
    expect(b.className).toContain("amber");
    expect(b.getAttribute("title")).toContain("does not serve it yet");
    const cell = screen.getByTestId(`ci-repo-room-waiting-${WEB}`);
    expect(cell.getAttribute("data-known")).toBe("false");
    expect(cell.getAttribute("title")).toContain("does not serve it yet");
  });

  it("an unread repo is an amber dash, and a repo where nothing waits has no badge", async () => {
    routeRoom([
      roomRepo(COORD, { waiting: unknown("the lane ledger was not read") }),
      roomRepo(WEB, { waiting: known({ plans: 0, oldest_at: null }) }),
    ]);
    render(<CoordCiPage />);
    const b = await badge(COORD);
    expect(b.textContent).toBe("coord: plans waiting –");
    expect(b.className).toContain("amber");
    expect(b.getAttribute("title")).toContain("the lane ledger was not read");
    expect(screen.queryByTestId(`ci-health-badge-room-${WEB}`)).toBeNull();
    expect(screen.getByTestId(`ci-repo-room-waiting-${WEB}`).textContent).toBe(
      "plans waiting 0"
    );
  });

  it("names a standing alarm in the health line while the headline says healthy", async () => {
    routeRoom([
      roomRepo(WEB, {
        waiting: known({ plans: 0, oldest_at: null }),
        alarms: known([
          {
            kind: "ci_room_something_new",
            since: "2026-12-31T22:00:00Z",
            text: "the backlog grew on three days in a row",
          },
        ]),
      }),
    ]);
    render(<CoordCiPage />);
    const alarm = await screen.findByTestId(`ci-room-alarm-${WEB}`);
    expect(strip()).toContainElement(alarm);
    expect(strip().textContent).toContain("CI healthy");
    expect(alarm.textContent?.trim()).toBe(
      `${WEB}: the backlog grew on three days in a row (since 12-31 22:00 UTC).`
    );
  });

  it("answers in the opened row whether pull requests open faster than CI lands them", async () => {
    routeRoom([roomRepo(WEB)]);
    render(<CoordCiPage />);
    const row = await screen.findByTestId(`ci-repo-row-${WEB}`);
    expect(screen.queryByTestId(`ci-repo-room-rate-${WEB}`)).toBeNull();
    fireEvent.click(within(row).getByRole("button", { expanded: false }));
    const text = (id: string) =>
      screen.getByTestId(`ci-repo-room-${id}-${WEB}`).textContent;
    expect(text("rate")).toBe("4.3");
    expect(text("places")).toBe("5 of 6 taken");
    expect(text("week")).toBe(
      "opened in their turn 14opened without one 7landed 21"
    );
    expect(text("conflicts")).toBe("2, 3 not checked");
    expect(text("opens")).toBe("after the next landing");
  });

  it("starts both settings panels folded, above Pools and Repos, which are open", async () => {
    route(overviewBody([measuredPool()]));
    withHostedCi({ canEdit: true });
    render(<CoordCiPage />);
    await screen.findByTestId(`ci-repo-row-${WEB}`);
    const open = (id: string) =>
      screen.getByTestId(id).getAttribute("data-state");
    expect(open("github-hosted-ci-panel")).toBe("closed");
    expect(open("ci-model-access-panel")).toBe("closed");
    expect(open("ci-pools-panel")).toBe("open");
    expect(open("ci-repos-panel")).toBe("open");
  });
});

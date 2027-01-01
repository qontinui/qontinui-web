import {
  fireEvent,
  render,
  screen,
  waitFor,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { useState } from "react";
import { beforeEach, describe, expect, it, vi } from "vitest";

/**
 * How the Costs page wires in the base-currency control: a project switch must
 * start it afresh, and a change must make the page's own summary read again,
 * because the page takes the base currency new recurring costs use from there.
 */

const mocks = vi.hoisted(() => ({
  project: { projectId: "t1" as string | null, hold: false },
  fetchCostSummary: vi.fn(),
  fetchSpendSummary: vi.fn(),
  fetchRenewals: vi.fn(),
}));

vi.mock("../_hooks/useOverviewProject", () => ({
  useOverviewProject: () => ({ ...mocks.project, tenantsError: null }),
}));
vi.mock("@/components/overview/editing/permissions", () => ({
  useCanEdit: () => false,
}));
vi.mock("@/components/overview/editing/useResource", () => ({
  useResourceList: () => ({
    list: { state: "ready", items: [], total: 0, canEdit: false },
    create: vi.fn(),
    update: vi.fn(),
    drop: vi.fn(),
    replace: vi.fn(),
  }),
}));
vi.mock("../_lib/costs-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchCostSummary: mocks.fetchCostSummary,
}));
vi.mock("../_lib/spend-api", () => ({
  fetchSpendSummary: mocks.fetchSpendSummary,
  fetchRenewals: mocks.fetchRenewals,
}));
vi.mock("../_lib/effort-api", async (importOriginal) => ({
  ...(await importOriginal<object>()),
  fetchTimeChoices: () => Promise.resolve({ roles: [], phases: [] }),
}));
vi.mock("./_components/Ledger", () => ({ Ledger: () => null }));
vi.mock("./_components/EstimateComparison", () => ({
  EstimateComparison: () => null,
}));
vi.mock("./_components/BillsToEnter", () => ({ BillsToEnter: () => null }));
vi.mock("./_components/CostHeadline", () => ({ CostHeadline: () => null }));
vi.mock("./_components/MonthTable", () => ({ MonthTable: () => null }));
vi.mock("./_components/RecordSection", () => ({ RecordSection: () => null }));
vi.mock("./_components/StillToArrive", () => ({ StillToArrive: () => null }));
vi.mock("./_components/BaseCurrency", () => ({
  BaseCurrency: function Stub({
    projectId,
    onChanged,
  }: {
    projectId: string | null;
    onChanged: () => void;
  }) {
    // State a remount loses and a mere re-render keeps.
    const [firstProject] = useState(projectId);
    return (
      <button type="button" onClick={onChanged}>
        first project {firstProject}
      </button>
    );
  },
}));

import { summary, vendor, workspace } from "../_lib/spend-fixtures";
import CostsPage from "./page";

function resetSpend() {
  mocks.fetchSpendSummary.mockReset();
  mocks.fetchRenewals.mockReset();
  mocks.fetchSpendSummary.mockResolvedValue(summary());
  mocks.fetchRenewals.mockResolvedValue([]);
}

describe("CostsPage and the base-currency control", () => {
  beforeEach(() => {
    mocks.project.projectId = "t1";
    resetSpend();
    mocks.fetchCostSummary.mockReset();
    mocks.fetchCostSummary.mockResolvedValue({
      base_currency: "USD",
      periods: [],
      today: "2026-11-02",
      currencies: [],
      categories: [],
      months: [],
    });
  });

  it("reads the summary again when the control reports a change", async () => {
    render(<CostsPage />);
    await waitFor(() =>
      expect(mocks.fetchCostSummary).toHaveBeenCalledTimes(1)
    );
    fireEvent.click(
      await screen.findByRole("button", { name: /first project/ })
    );
    await waitFor(() =>
      expect(mocks.fetchCostSummary).toHaveBeenCalledTimes(2)
    );
  });

  it("starts the control afresh when the project changes", async () => {
    const { rerender } = render(<CostsPage />);
    await screen.findByRole("button", { name: "first project t1" });
    mocks.project.projectId = "t2";
    rerender(<CostsPage />);
    await screen.findByRole("button", { name: "first project t2" });
  });
});

describe("the provider-reported spend on the Costs page", () => {
  beforeEach(() => {
    mocks.project.projectId = "t1";
    resetSpend();
    mocks.fetchCostSummary.mockReset();
    mocks.fetchCostSummary.mockResolvedValue({
      base_currency: "USD",
      periods: [],
      today: "2026-10-03",
      currencies: [],
      categories: [],
      months: [],
    });
  });

  function byId(id: string): HTMLElement | null {
    return document.querySelector(`[data-ui-bridge-id="${id}"]`);
  }

  it("sits on the same page, beside the ledger's sections", async () => {
    render(<CostsPage />);
    // "As the providers report it" renders while the spend summary is still
    // loading, and every section below it renders after its own read settles,
    // so each heading is awaited rather than read synchronously (a sync read
    // lost that race on a loaded CI shard).
    await screen.findByRole("heading", { name: "As the providers report it" });
    for (const title of [
      "Day by day",
      "Where it went",
      "Sources",
      "Spend alerts",
      "Coming up",
      "Recurring costs",
      "Costs",
      "Logged time",
      "Estimate against actual",
      "Ledger",
      "By category",
    ]) {
      expect(await screen.findByRole("heading", { name: title })).toBeTruthy();
    }
  });

  it("shows an unknown provider as not available since a date, and a total over it as a floor", async () => {
    const aws = vendor({
      id: "aws",
      name: "AWS",
      connector: "aws_cost_explorer",
      status: "failed",
      status_reason: "Cost Explorer refused the request",
      newest_complete_day: "2026-10-01",
      month_to_date_micros: null,
      ceiling_micros: null,
      ceiling_pct: null,
      ceiling_basis_micros: null,
    });
    mocks.fetchSpendSummary.mockResolvedValue(
      summary({ vendors: [vendor(), aws, workspace] })
    );
    render(<CostsPage />);
    await waitFor(() =>
      expect(
        byId("overview.costs.spend.source.aws.unavailable")?.textContent
      ).toBe(
        "Not available since 1 Oct 2026 — Cost Explorer refused the request"
      )
    );
    expect(byId("overview.costs.spend.figure.mtd.value")?.textContent).toMatch(
      /^at least \$1,038\.79 \(AWS not available\)$/
    );
  });

  it("leaves a day nobody reported empty in the table — never $0", async () => {
    mocks.fetchSpendSummary.mockResolvedValue(
      summary({
        vendors: [vendor()],
        unattributed: null,
        series: [
          {
            key: "2026-10-01",
            vendor_id: "gh",
            net_micros: 3_000_000,
            gross_micros: null,
            discount_micros: null,
            source: "connector",
          },
        ],
      })
    );
    render(<CostsPage />);
    await waitFor(() =>
      expect(byId("overview.costs.spend.daily")).not.toBeNull()
    );
    const rows = byId("overview.costs.spend.daily.table")!.querySelectorAll(
      "tbody tr"
    );
    expect(rows).toHaveLength(3);
    expect(rows[0]!.textContent).toContain("$3");
    expect(rows[1]!.textContent).not.toContain("$");
    expect(rows[1]!.textContent).toContain("no data reported");
    expect(byId("overview.costs.spend.daily.gaps")?.textContent).toContain(
      "2 days have no known amount"
    );
  });

  it("keeps the ledger when the spend read fails", async () => {
    mocks.fetchSpendSummary.mockRejectedValue(new Error("502 Bad Gateway"));
    render(<CostsPage />);
    await waitFor(() =>
      expect(byId("overview.costs.spend.error")).not.toBeNull()
    );
    expect(
      screen.getByRole("heading", { name: "Recurring costs" })
    ).toBeTruthy();
    expect(document.body.textContent).not.toMatch(/This month so far\s*\$0/);
  });

  it("re-reads the spend after a write on the page", async () => {
    render(<CostsPage />);
    await screen.findByRole("heading", { name: "As the providers report it" });
    const before = mocks.fetchSpendSummary.mock.calls.length;
    fireEvent.click(
      await screen.findByRole("button", { name: /first project/ })
    );
    await waitFor(() =>
      expect(mocks.fetchSpendSummary.mock.calls.length).toBeGreaterThan(before)
    );
    expect(mocks.fetchRenewals).toHaveBeenCalledTimes(2);
  });

  it("labels each renewal as charged on renewal, and a variable one as not yet known", async () => {
    mocks.fetchRenewals.mockResolvedValue([
      {
        id: "r1",
        vendor_id: null,
        vendor_name: "Namecheap",
        description: "qontinui.io",
        renews_on: "2026-11-01",
        amount_micros: 12_000_000,
        currency: "USD",
        auto_renew: null,
      },
      {
        id: "r2",
        vendor_id: null,
        vendor_name: "Apple",
        description: "Developer program",
        renews_on: "2026-11-20",
        amount_micros: null,
        currency: "USD",
        auto_renew: null,
      },
    ]);
    render(<CostsPage />);
    await waitFor(() =>
      expect(byId("overview.costs.spend.renewals")).not.toBeNull()
    );
    expect(byId("overview.costs.spend.renewals.r1")?.textContent).toContain(
      "charged on renewal"
    );
    expect(byId("overview.costs.spend.renewals.r2")?.textContent).toContain(
      "Varies — entered when the bill arrives"
    );
    expect(byId("overview.costs.spend.renewals.r2")?.textContent).not.toContain(
      "$0"
    );
  });

  it("shows an alert's delivery as observed — accepted is not delivered", async () => {
    mocks.fetchSpendSummary.mockResolvedValue(
      summary({
        alerts: [
          {
            id: "a1",
            rule: "daily_abs",
            scope_key: "org",
            period_key: "2026-10-02",
            observed_micros: 400_000_000,
            threshold_micros: 100_000_000,
            fired_at: "2026-10-03T06:00:00Z",
            push_status: "accepted",
            resolved_at: null,
            vendor_id: "gh",
            coord_status: "pending",
            detail: {},
          },
        ],
      })
    );
    render(<CostsPage />);
    await waitFor(() =>
      expect(byId("overview.costs.spend.alerts.a1.push")?.textContent).toBe(
        "Accepted by the push service"
      )
    );
  });
});

import {
  cleanup,
  render,
  screen,
  within,
} from "@/components/overview/__fixtures__/renderInTeamView";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/**
 * The Reports list (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview`
 * Phase 3). Loading, "couldn't be read" and "no reports" are three different
 * pages: a failed read is never drawn as an empty project, and a stop count
 * that could not be read is never drawn as zero.
 */

const api = vi.hoisted(() => ({ listResource: vi.fn() }));
vi.mock("@/components/overview/editing/api", async (original) => ({
  ...(await original<object>()),
  ...api,
}));
vi.mock("../_hooks/useOverviewProject", () => ({
  useOverviewProject: () => ({
    projectId: "p1",
    hold: false,
    tenantsError: null,
    viewerId: "u1",
  }),
}));

import {
  OTHER_ID,
  OTHER_SLUG,
  REPORT_ID,
  SLUG,
  otherView,
  reportRead,
  stopAt,
} from "@/components/overview/blocks/__fixtures__/reportView";
import { ResourceError } from "@/components/overview/editing/api";
import ReportsPage from "./page";

type Stop = ReturnType<typeof stopOf>;

/** A stop as the snapshots list serves it (a view stop plus its report). */
function stopOf(
  reportId: string,
  seq: 1 | 2 | 3,
  extra: { withdrawn?: boolean } = {}
) {
  const stop = stopAt(seq);
  return {
    ...stop,
    report_id: reportId,
    withdrawn: extra.withdrawn ?? false,
    withdrawn_at: null,
    withdrawn_reason: null,
    withheld: [],
  };
}

function serve({
  reports,
  stops,
}: {
  reports: Promise<unknown> | unknown;
  stops: Promise<unknown> | unknown;
}) {
  api.listResource.mockImplementation(async (path: string) =>
    path === "reports" ? reports : stops
  );
}

function listOf(items: unknown[], more: Record<string, unknown> = {}) {
  return {
    items,
    total: items.length,
    can_edit: false,
    degraded: null,
    ...more,
  };
}

beforeEach(() => vi.clearAllMocks());
afterEach(cleanup);

describe("the Reports list", () => {
  it("says it is loading while the read is out", () => {
    api.listResource.mockReturnValue(new Promise(() => {}));
    render(<ReportsPage />);
    expect(screen.getByText("Loading reports…")).toBeTruthy();
    expect(screen.queryByText(/No report has been published/)).toBeNull();
  });

  it("lists each report with its latest stop's date and method, and its stop count", async () => {
    serve({
      reports: listOf([
        reportRead(),
        reportRead({
          id: OTHER_ID,
          slug: OTHER_SLUG,
          title: otherView().report.title,
          summary: "Where support stands.",
        }),
      ]),
      stops: listOf([
        stopOf(REPORT_ID, 1),
        stopOf(REPORT_ID, 2),
        stopOf(REPORT_ID, 3),
        stopOf(OTHER_ID, 1),
      ]),
    });
    render(<ReportsPage />);
    const first = await screen.findByRole("link", {
      name: "Platform review: progress",
    });
    expect(first.getAttribute("href")).toBe(`/overview/reports/${SLUG}`);
    const line = screen.getByText(/Latest stop .* · 3 stops/);
    expect(line.textContent).toContain(stopAt(3).method_label);
    expect(screen.getByText(/Latest stop .* · 1 stop$/)).toBeTruthy();
    expect(
      screen.getByText("How the platform has improved since its review.")
    ).toBeTruthy();
  });

  it("says a withheld title, summary or method is withheld, never its marker", async () => {
    serve({
      reports: listOf([
        reportRead({ title: "[withheld]", summary: "[withheld]" }),
      ]),
      stops: listOf([{ ...stopOf(REPORT_ID, 1), method_label: "[withheld]" }]),
    });
    render(<ReportsPage />);
    expect(await screen.findByRole("link", { name: /^Withheld/ })).toBeTruthy();
    expect(await screen.findByText(/· Withheld · 1 stop$/)).toBeTruthy();
    expect(document.body.innerHTML).not.toContain("[withheld]");
  });

  it("does not count a withdrawn stop as one a reader sees", async () => {
    serve({
      reports: listOf([reportRead()]),
      stops: listOf([
        stopOf(REPORT_ID, 1),
        stopOf(REPORT_ID, 2, { withdrawn: true }),
      ]),
    });
    render(<ReportsPage />);
    expect(await screen.findByText(/· 1 stop$/)).toBeTruthy();
  });

  it("says a report with no stops has none", async () => {
    serve({ reports: listOf([reportRead()]), stops: listOf([]) });
    render(<ReportsPage />);
    expect(await screen.findByText("No stops yet.")).toBeTruthy();
  });

  it("says no report has been published only when the read said so", async () => {
    serve({ reports: listOf([]), stops: listOf([]) });
    render(<ReportsPage />);
    expect(
      await screen.findByText(
        "No report has been published in this project yet."
      )
    ).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
  });

  it("says the reports can't be read, and never that there are none", async () => {
    api.listResource.mockImplementation(async (path: string) => {
      if (path === "reports") {
        throw new Error("GET /reports failed: 503 - down");
      }
      return listOf([]);
    });
    render(<ReportsPage />);
    const alert = await screen.findByRole("alert");
    expect(within(alert).getByText(/Couldn.t load the reports/)).toBeTruthy();
    expect(screen.queryByText(/No report has been published/)).toBeNull();
    expect(
      document.querySelector('[data-ui-bridge-id="overview.reports.empty"]')
    ).toBeNull();
  });

  it("says the project's reports are not shared when the server refuses them", async () => {
    api.listResource.mockRejectedValue(
      new ResourceError(
        403,
        "not_shared_with_you",
        "This part of the overview isn't shared with you."
      )
    );
    render(<ReportsPage />);
    expect(await screen.findByText(/are not shared with you/)).toBeTruthy();
    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.queryByText(/No report has been published/)).toBeNull();
  });

  it("says the reports can't be read when the store answered without its data", async () => {
    serve({
      reports: listOf([], { degraded: "the report store is unreachable" }),
      stops: listOf([]),
    });
    render(<ReportsPage />);
    expect(await screen.findByRole("alert")).toBeTruthy();
    expect(screen.queryByText(/No report has been published/)).toBeNull();
  });

  it("says a stop count it could not read is not available, never zero", async () => {
    api.listResource.mockImplementation(async (path: string) => {
      if (path === "reports") return listOf([reportRead()]);
      throw new Error("GET /report-snapshots failed: 500 - boom");
    });
    render(<ReportsPage />);
    expect(
      await screen.findByText("Stops not available: they couldn't be read.")
    ).toBeTruthy();
    expect(screen.queryByText(/0 stops/)).toBeNull();
    expect(screen.queryByText("No stops yet.")).toBeNull();
  });

  it("says a stop list cut short is not counted", async () => {
    const many: Stop[] = Array.from({ length: 500 }, () => stopOf(OTHER_ID, 1));
    serve({ reports: listOf([reportRead()]), stops: listOf(many) });
    render(<ReportsPage />);
    expect(
      await screen.findByText(/Stops not counted: there are too many/)
    ).toBeTruthy();
  });
});

describe("the Reports list, at the server's limit", () => {
  const many = (length: number) =>
    Array.from({ length }, (_, i) =>
      reportRead({ id: `r${i}`, slug: `r${i}`, title: `Report ${i}` })
    );

  it("says later reports are not shown once the list is as long as the server allows", async () => {
    serve({ reports: listOf(many(500)), stops: listOf([]) });
    render(<ReportsPage />);
    expect(
      await screen.findByText(/This list stops at 500 reports/)
    ).toBeTruthy();
  });

  it("says nothing of a limit for a shorter list", async () => {
    serve({ reports: listOf(many(3)), stops: listOf([]) });
    render(<ReportsPage />);
    expect(await screen.findByText("Report 2")).toBeTruthy();
    expect(screen.queryByText(/This list stops at/)).toBeNull();
  });
});

describe("the Reports list, stops withheld from the reader", () => {
  it("says withheld stops are not available, never a count or no stops", async () => {
    serve({
      reports: listOf([reportRead()]),
      stops: listOf([stopOf(REPORT_ID, 1)], { withheld: true }),
    });
    render(<ReportsPage />);
    expect(
      await screen.findByText(
        "Stops not available: some are not shared with you."
      )
    ).toBeTruthy();
    expect(screen.queryByText(/ stops?$/)).toBeNull();
    expect(screen.queryByText("No stops yet.")).toBeNull();
  });
});

import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  UIBridgeProvider,
  useUIBridgeOptional,
} from "@qontinui/ui-bridge/react";

/**
 * One report's page (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview`
 * Phase 3): the narrative with its stepper, editing in place with a conflict,
 * withdrawing and restoring a stop, and the states the page keeps apart.
 */

const route = vi.hoisted(() => ({ slug: "platform-review" }));
vi.mock("next/navigation", async (original) => ({
  ...(await original<object>()),
  useParams: () => ({ slug: route.slug }),
}));
const api = vi.hoisted(() => ({
  listResource: vi.fn(),
  getResource: vi.fn(),
  updateResource: vi.fn(),
  fetchReportView: vi.fn(),
  fetchCatalog: vi.fn(),
  fetchReportVersions: vi.fn(),
  fetchReportVersion: vi.fn(),
  revertReport: vi.fn(),
}));
vi.mock("@/components/overview/editing/api", async (original) => ({
  ...(await original<object>()),
  ...api,
}));
vi.mock("../../_hooks/useOverviewProject", () => ({
  useOverviewProject: () => ({
    projectId: "p1",
    hold: false,
    tenantsError: null,
    viewerId: "u1",
  }),
}));

import { fence } from "@/components/overview/blocks/__fixtures__/render";
import {
  REPORT_ID,
  SLUG,
  reportRead,
  reportView,
  stopAt,
} from "@/components/overview/blocks/__fixtures__/reportView";
import { VersionConflictError } from "@/components/overview/editing/api";
import { OverviewPermissionsProvider } from "@/components/overview/editing/permissions";
import ReportPage from "./page";

const NARRATIVE = [
  "Where the review stands.",
  "",
  fence("report-timeline", `report: ${SLUG}`),
].join("\n");

const report = (over: Partial<ReturnType<typeof reportRead>> = {}) =>
  reportRead({ body_md: NARRATIVE, ...over });

/** The stops as the snapshots list serves them, oldest first. */
function stops(withdrawn: number[] = []) {
  return ([1, 2, 3] as const).map((seq) => ({
    ...stopAt(seq),
    report_id: REPORT_ID,
    withdrawn: withdrawn.includes(seq),
    withdrawn_at: withdrawn.includes(seq) ? "2026-11-21T00:00:00Z" : null,
    withdrawn_reason: withdrawn.includes(seq) ? "Wrong data" : null,
    withheld: [],
  }));
}

/** Serve the report; `editor` decides what the catalog says the viewer may do. */
function serve({
  editor,
  record = report(),
  withdrawn = [] as number[],
}: {
  editor: boolean;
  record?: ReturnType<typeof reportRead>;
  withdrawn?: number[];
}) {
  api.fetchCatalog.mockResolvedValue({
    tenant_id: "p1",
    resources: ["reports", "report_snapshots"].map((name) => ({
      name,
      path: name,
      title: name,
      description: "",
      operations: [],
      can_edit: editor,
      schemas: {},
    })),
  });
  api.listResource.mockImplementation(async (path: string) => {
    const items = path === "reports" ? [record] : stops(withdrawn);
    return { items, total: items.length, can_edit: editor, degraded: null };
  });
  api.getResource.mockImplementation(async () => ({
    item: record,
    can_edit: editor,
  }));
  api.fetchReportView.mockImplementation(async () =>
    reportView({ report: record })
  );
  api.fetchReportVersions.mockResolvedValue({
    versions: [],
    current_version: record.version,
  });
}

function Page({ children }: { children?: ReactNode }) {
  return (
    <OverviewPermissionsProvider tenantId="p1" hold={false}>
      <ReportPage />
      {children}
    </OverviewPermissionsProvider>
  );
}

async function opened() {
  await screen.findByRole("heading", { name: "Platform review: progress" });
  // The catalog answers after the page: wait for it to have been asked.
  await waitFor(() => expect(api.fetchCatalog).toHaveBeenCalled());
}

beforeEach(() => {
  vi.clearAllMocks();
  route.slug = SLUG;
  window.history.replaceState({}, "", `/overview/reports/${SLUG}`);
});
afterEach(cleanup);

describe("the report page", () => {
  it("renders the report's narrative with its stepper", async () => {
    serve({ editor: false });
    render(<Page />);
    await opened();
    expect(await screen.findAllByRole("tab")).toHaveLength(3);
    expect(screen.getByText("Where the review stands.")).toBeTruthy();
    expect(document.querySelector("pre")).toBeNull();
  });

  it("registers the stepper as read and the editor's changes as write", async () => {
    serve({ editor: true });
    const seen: { registry: unknown } = { registry: null };
    function Probe() {
      seen.registry = useUIBridgeOptional()?.registry ?? null;
      return null;
    }
    render(
      <UIBridgeProvider>
        <Probe />
        <Page />
      </UIBridgeProvider>
    );
    await opened();
    await screen.findAllByRole("tab");
    const registry = seen.registry as {
      getAllComponents(): {
        id: string;
        actions?: { id: string; effect?: string }[];
      }[];
    };
    const effects = await waitFor(() => {
      const all = registry.getAllComponents();
      const byId = (id: string) => all.find((c) => c.id === id);
      expect(byId("overview.reports.narrative.actions")).toBeDefined();
      expect(byId("overview.reports.stops.stop-2.actions")).toBeDefined();
      expect(byId(`overview.report.${SLUG}.timeline`)).toBeDefined();
      return all
        .filter((c) => c.id.startsWith("overview.report"))
        .flatMap((c) => c.actions ?? []);
    });
    const declared = new Map(effects.map((a) => [a.id, a.effect]));
    expect(declared.get("save-narrative")).toBe("write");
    expect(declared.get("withdraw")).toBe("write");
    expect(declared.get("restore")).toBe("write");
    expect(declared.get("select-stop")).toBe("read");
    for (const a of effects) expect(a.effect).toBeDefined();
  });

  describe("for a reader who may not edit", () => {
    it("has no control that changes anything", async () => {
      serve({ editor: false, withdrawn: [3] });
      render(<Page />);
      await opened();
      await screen.findByText("Platform review: progress", { selector: "h2" });
      await screen.findByText("Wrong data", { exact: false });
      expect(screen.queryByRole("button", { name: /^Edit/ })).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Withdraw this stop/ })
      ).toBeNull();
      expect(
        screen.queryByRole("button", { name: /Restore this stop/ })
      ).toBeNull();
      // They still read the history.
      expect(
        screen.getByRole("button", { name: /Version history/ })
      ).toBeTruthy();
    });
  });

  describe("for an editor", () => {
    it("can withdraw a stop, with a reason, against that stop's own version", async () => {
      serve({ editor: true });
      api.updateResource.mockResolvedValue({
        ...stops([2])[1],
      });
      render(<Page />);
      await opened();
      const withdraw = await screen.findAllByRole("button", {
        name: "Withdraw this stop",
      });
      expect(withdraw).toHaveLength(3);
      // Newest first: the second button belongs to stop 2.
      fireEvent.click(withdraw[1]!);
      const confirm = screen.getByRole("button", { name: "Withdraw" });
      expect((confirm as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(screen.getByLabelText(/Why is this stop/), {
        target: { value: "  Wrong data  " },
      });
      const viewReads = api.fetchReportView.mock.calls.length;
      fireEvent.click(confirm);
      await waitFor(() =>
        expect(api.updateResource).toHaveBeenCalledWith(
          "report-snapshots",
          "stop-2",
          { withdrawn: true, withdrawn_reason: "Wrong data" },
          1,
          "ui"
        )
      );
      // The timeline reads again, so the withdrawn stop leaves it.
      await waitFor(() =>
        expect(api.fetchReportView.mock.calls.length).toBeGreaterThan(viewReads)
      );
    });

    it("can restore a withdrawn stop", async () => {
      serve({ editor: true, withdrawn: [2] });
      api.updateResource.mockResolvedValue(stops()[1]);
      render(<Page />);
      await opened();
      fireEvent.click(
        await screen.findByRole("button", { name: "Restore this stop" })
      );
      await waitFor(() =>
        expect(api.updateResource).toHaveBeenCalledWith(
          "report-snapshots",
          "stop-2",
          { withdrawn: false },
          1,
          "ui"
        )
      );
    });

    it("says so when a stop was changed by somebody else, and changes nothing", async () => {
      serve({ editor: true });
      api.updateResource.mockRejectedValue(
        new VersionConflictError({ ...stops([2])[1], version: 2 })
      );
      render(<Page />);
      await opened();
      const withdraw = await screen.findAllByRole("button", {
        name: "Withdraw this stop",
      });
      fireEvent.click(withdraw[1]!);
      fireEvent.change(screen.getByLabelText(/Why is this stop/), {
        target: { value: "Wrong data" },
      });
      fireEvent.click(screen.getByRole("button", { name: "Withdraw" }));
      expect(
        await screen.findByText(/Somebody changed this stop/)
      ).toBeTruthy();
    });

    it("edits the narrative in place, and on a conflict shows both versions", async () => {
      serve({ editor: true });
      const theirs = report({
        body_md: "Their words about the review.",
        version: 2,
        updated_by: "a colleague",
      });
      api.updateResource
        .mockRejectedValueOnce(new VersionConflictError(theirs))
        .mockResolvedValueOnce({
          ...theirs,
          body_md: "My words about the review.",
          version: 3,
        });
      render(<Page />);
      await opened();
      fireEvent.click(
        await screen.findByRole("button", {
          name: "Edit: Platform review: progress",
        })
      );
      fireEvent.change(
        screen.getByLabelText("Text of Platform review: progress"),
        { target: { value: "My words about the review." } }
      );
      fireEvent.click(screen.getByRole("button", { name: "Save" }));
      // The first save names the version it was built on and is refused.
      await waitFor(() =>
        expect(api.updateResource).toHaveBeenCalledWith(
          "reports",
          REPORT_ID,
          { body_md: "My words about the review." },
          1,
          "ui"
        )
      );
      expect(
        await screen.findByText(
          "Somebody else changed this while you were editing"
        )
      ).toBeTruthy();
      expect(screen.getAllByText(/Their words about the review/).length).toBe(
        1
      );
      // Keeping theirs-then-mine re-saves against THEIR version, knowingly.
      fireEvent.click(
        screen.getByRole("button", { name: "Save mine over theirs" })
      );
      await waitFor(() =>
        expect(api.updateResource).toHaveBeenLastCalledWith(
          "reports",
          REPORT_ID,
          { body_md: "My words about the review." },
          2,
          "ui"
        )
      );
      expect(
        await screen.findByText("My words about the review.")
      ).toBeTruthy();
    });
  });

  describe("when the report is not shown", () => {
    it("says this project has no such report only when the read said so", async () => {
      serve({ editor: false });
      api.listResource.mockResolvedValue({
        items: [],
        total: 0,
        can_edit: false,
        degraded: null,
      });
      render(<Page />);
      expect(
        await screen.findByText(/This project has no such report/)
      ).toBeTruthy();
      expect(screen.queryByRole("alert")).toBeNull();
    });

    it("says the report can't be read, and never that there is none", async () => {
      serve({ editor: false });
      api.listResource.mockRejectedValue(
        new Error("GET /reports failed: 503 - down")
      );
      render(<Page />);
      const alert = await screen.findByRole("alert");
      expect(within(alert).getByText(/Couldn.t load this report/)).toBeTruthy();
      expect(screen.queryByText(/no such report/)).toBeNull();
    });

    it("says a report that listed but can't be opened can't be read", async () => {
      serve({ editor: false });
      api.getResource.mockRejectedValue(
        new Error("GET /reports/x failed: 500 - boom")
      );
      render(<Page />);
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.queryByText(/no such report/)).toBeNull();
    });

    it("says a store that answered without its data is unreadable, not empty", async () => {
      serve({ editor: false });
      api.listResource.mockResolvedValue({
        items: [],
        total: 0,
        can_edit: false,
        degraded: "the report store is unreachable",
      });
      render(<Page />);
      expect(await screen.findByRole("alert")).toBeTruthy();
      expect(screen.queryByText(/no such report/)).toBeNull();
    });
  });
});

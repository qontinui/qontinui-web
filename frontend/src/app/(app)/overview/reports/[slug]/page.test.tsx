import type { ReactNode } from "react";
import {
  cleanup,
  fireEvent,
  render,
  screen,
  waitFor,
  within,
} from "@/components/overview/__fixtures__/renderInTeamView";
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
import {
  ResourceError,
  VersionConflictError,
} from "@/components/overview/editing/api";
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
        name: /^Withdraw this stop: /,
      });
      expect(withdraw).toHaveLength(3);
      // Newest first: the second button belongs to stop 2.
      fireEvent.click(withdraw[1]!);
      const confirm = screen.getByRole("button", {
        name: /^Confirm withdrawing/,
      });
      expect((confirm as HTMLButtonElement).disabled).toBe(true);
      fireEvent.change(screen.getByLabelText(/Why is .* being withdrawn/), {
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
          { source: "ui" }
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
        await screen.findByRole("button", { name: /^Restore this stop: / })
      );
      await waitFor(() =>
        expect(api.updateResource).toHaveBeenCalledWith(
          "report-snapshots",
          "stop-2",
          { withdrawn: false },
          1,
          { source: "ui" }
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
        name: /^Withdraw this stop: /,
      });
      const viewReads = api.fetchReportView.mock.calls.length;
      fireEvent.click(withdraw[1]!);
      fireEvent.change(screen.getByLabelText(/Why is .* being withdrawn/), {
        target: { value: "Wrong data" },
      });
      fireEvent.click(
        screen.getByRole("button", { name: /^Confirm withdrawing/ })
      );
      expect(
        await screen.findByText(/Somebody changed this stop/)
      ).toBeTruthy();
      // Their change moved the timeline too, so it reads again.
      await waitFor(() =>
        expect(api.fetchReportView.mock.calls.length).toBeGreaterThan(viewReads)
      );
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
          { source: "ui" }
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
          { source: "ui" }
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

describe("the report page, the review follow-ups", () => {
  const withdrawStop2 = () =>
    screen.getByRole("button", { name: "Withdraw this stop: Checkpoint 1" });

  it("says none at this address is shared when the list left something out, never that one exists or that there is none", async () => {
    serve({ editor: false });
    api.listResource.mockResolvedValue({
      items: [],
      total: 0,
      can_edit: false,
      degraded: null,
      withheld: true,
    });
    render(<Page />);
    expect(
      await screen.findByText(/No report at this address is shared with you/)
    ).toBeTruthy();
    expect(screen.queryByText(/no such report/)).toBeNull();
    expect(screen.queryByText(/exists/)).toBeNull();
  });

  it("reads the report once on open: one list and one view, the blocks loading nothing of their own", async () => {
    serve({ editor: false });
    render(<Page />);
    await opened();
    expect(await screen.findAllByRole("tab")).toHaveLength(3);
    const reportsLists = api.listResource.mock.calls.filter(
      ([path]) => path === "reports"
    );
    expect(reportsLists).toHaveLength(1);
    expect(api.fetchReportView).toHaveBeenCalledTimes(1);
  });

  it("does not show a withdrawn stop when the re-read after the withdraw fails", async () => {
    serve({ editor: true });
    api.fetchReportView
      .mockResolvedValueOnce(reportView({ report: report() }))
      .mockRejectedValue(new Error("GET /reports/x/view failed: 503 - down"));
    api.updateResource.mockResolvedValue(stops([2])[1]);
    render(<Page />);
    await opened();
    expect(await screen.findAllByRole("tab")).toHaveLength(3);
    fireEvent.click(withdrawStop2());
    fireEvent.change(screen.getByLabelText(/Why is .* being withdrawn/), {
      target: { value: "Wrong data" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /^Confirm withdrawing/ })
    );
    await waitFor(() => expect(screen.queryAllByRole("tab")).toHaveLength(0));
    expect(await screen.findByText(/can.t be read/i)).toBeTruthy();
  });

  it("says why a refused view is refused, and offers no Try again", async () => {
    serve({ editor: false });
    api.fetchReportView.mockRejectedValue(
      new ResourceError(403, "not_shared_with_you", "It isn't shared with you.")
    );
    render(<Page />);
    await screen.findByText("You can't open this report.");
    expect(screen.getByText("It isn't shared with you.")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Try again" })).toBeNull();
  });

  it("gives each stop its own control names", async () => {
    serve({ editor: true, withdrawn: [3] });
    render(<Page />);
    await opened();
    for (const label of ["Baseline review", "Checkpoint 1"]) {
      expect(
        await screen.findByRole("button", {
          name: `Withdraw this stop: ${label}`,
        })
      ).toBeTruthy();
    }
    expect(
      screen.getByRole("button", { name: "Restore this stop: Re-review" })
    ).toBeTruthy();
  });

  it("moves focus into the reason box, back on cancel, and onto the restore button after a withdraw", async () => {
    serve({ editor: true });
    api.updateResource.mockResolvedValue(stops([2])[1]);
    render(<Page />);
    await opened();
    await screen.findByRole("button", {
      name: /^Withdraw this stop: Checkpoint/,
    });
    fireEvent.click(withdrawStop2());
    const box = screen.getByLabelText(/Why is Checkpoint 1 being withdrawn/);
    expect(document.activeElement).toBe(box);
    fireEvent.click(
      screen.getByRole("button", { name: "Cancel withdrawing Checkpoint 1" })
    );
    await waitFor(() => expect(document.activeElement).toBe(withdrawStop2()));
    fireEvent.click(withdrawStop2());
    fireEvent.change(screen.getByLabelText(/Why is Checkpoint 1/), {
      target: { value: "Wrong data" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: "Confirm withdrawing Checkpoint 1" })
    );
    const restore = await screen.findByRole("button", {
      name: "Restore this stop: Checkpoint 1",
    });
    await waitFor(() => expect(document.activeElement).toBe(restore));
  });

  it("refuses a reason past the server limit before asking the server", async () => {
    serve({ editor: true });
    render(<Page />);
    await opened();
    await screen.findByRole("button", {
      name: /^Withdraw this stop: Checkpoint/,
    });
    fireEvent.click(withdrawStop2());
    fireEvent.change(screen.getByLabelText(/Why is Checkpoint 1/), {
      target: { value: "x".repeat(301) },
    });
    expect(screen.getByText(/Too long: keep it to 300/)).toBeTruthy();
    const confirm = screen.getByRole("button", {
      name: /^Confirm withdrawing/,
    }) as HTMLButtonElement;
    expect(confirm.disabled).toBe(true);
    fireEvent.submit(confirm.closest("form")!);
    expect(api.updateResource).not.toHaveBeenCalled();
    fireEvent.change(screen.getByLabelText(/Why is Checkpoint 1/), {
      target: { value: "x".repeat(300) },
    });
    expect(screen.getByText("300 of 300 characters")).toBeTruthy();
    expect(confirm.disabled).toBe(false);
  });

  it("refuses an over-long reason from an automated walk too", async () => {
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
    const registry = seen.registry as {
      getAllComponents(): {
        id: string;
        actions?: {
          id: string;
          handler: (p?: unknown) => Promise<boolean>;
        }[];
      }[];
    };
    const withdraw = await waitFor(() => {
      const found = registry
        .getAllComponents()
        .find((c) => c.id === "overview.reports.stops.stop-2.actions")
        ?.actions?.find((a) => a.id === "withdraw");
      expect(found).toBeDefined();
      return found!;
    });
    expect(await withdraw.handler({ reason: "x".repeat(301) })).toBe(false);
    expect(api.updateResource).not.toHaveBeenCalled();
  });

  it("shows a notice and opens no editor on a withheld narrative", async () => {
    serve({
      editor: true,
      record: report({
        body_md: "[withheld]",
        withheld: [{ slot: "body_md", reason: "confidential_term" }],
      }),
    });
    render(<Page />);
    await opened();
    expect(
      await screen.findByText(
        "The text of this report can't be edited here: the text is withheld from you, because it names something this project keeps confidential."
      )
    ).toBeTruthy();
    expect(screen.queryByText(/confidential_term/)).toBeNull();
    expect(screen.getByText(/Part of this report is withheld/)).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Edit:/ })).toBeNull();
  });

  it("says when the stops list reached the server cap, and so may be incomplete", async () => {
    serve({ editor: false });
    const many = Array.from({ length: 500 }, (_, i) => ({
      ...stops()[0]!,
      id: `many-${i}`,
      seq: i + 1,
    }));
    api.listResource.mockImplementation(async (path: string) => {
      const items = path === "reports" ? [report()] : many;
      return { items, total: items.length, can_edit: false, degraded: null };
    });
    render(<Page />);
    expect(
      await screen.findByText(/Any newer ones are not shown/)
    ).toBeTruthy();
  });

  it.each(["title", "summary"])(
    "opens no editor on the text while the %s is withheld, and names it",
    async (slot) => {
      serve({
        editor: true,
        record: report({
          [slot]: "[withheld]",
          withheld: [{ slot, reason: "confidential_term" }],
        }),
      });
      render(<Page />);
      expect(
        await screen.findByText(
          new RegExp(`can't be edited here: the ${slot} is withheld from you`)
        )
      ).toBeTruthy();
      await waitFor(() => expect(api.fetchCatalog).toHaveBeenCalled());
      expect(screen.queryByRole("button", { name: /^Edit:/ })).toBeNull();
    }
  );

  it("does not tell a reader who could never edit that the text can't be edited", async () => {
    serve({
      editor: false,
      record: report({
        title: "[withheld]",
        withheld: [{ slot: "title", reason: "confidential_term" }],
      }),
    });
    render(<Page />);
    expect(
      await screen.findByText(/Part of this report is withheld/)
    ).toBeTruthy();
    await waitFor(() => expect(api.fetchCatalog).toHaveBeenCalled());
    expect(screen.queryByText(/can't be edited here/)).toBeNull();
  });

  it("keeps the writer's text when a conflict brings back a copy with a withheld title", async () => {
    serve({ editor: true });
    api.updateResource.mockRejectedValue(
      new VersionConflictError(
        report({
          title: "[withheld]",
          version: 2,
          withheld: [{ slot: "title", reason: "confidential_term" }],
        })
      )
    );
    render(<Page />);
    await opened();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit:/ }));
    fireEvent.change(screen.getByLabelText(/^Text of/), {
      target: { value: "My words about the review." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText(
        "Somebody else changed this while you were editing"
      )
    ).toBeTruthy();
    expect(
      screen.getAllByText(/My words about the review/).length
    ).toBeGreaterThan(0);
    // The editor is still open, so the notice speaks of saving, not editing.
    expect(
      screen.getByText(
        /What you wrote is still in the editor, but it can't be saved here: the title is withheld/
      )
    ).toBeTruthy();
    expect(screen.queryByText(/can't be edited here/)).toBeNull();
  });

  it("moves focus to the withheld notice when the editor closes on a withheld copy", async () => {
    serve({ editor: true });
    api.updateResource.mockRejectedValue(
      new VersionConflictError(
        report({
          title: "[withheld]",
          version: 2,
          withheld: [{ slot: "title", reason: "confidential_term" }],
        })
      )
    );
    render(<Page />);
    await opened();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit:/ }));
    fireEvent.change(screen.getByLabelText(/^Text of/), {
      target: { value: "My words about the review." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Discard mine, keep theirs" })
    );
    const notice = await screen.findByText(
      /The text of this report can't be edited here/
    );
    await waitFor(() => expect(document.activeElement).toBe(notice));
    expect(screen.queryByRole("button", { name: /^Edit:/ })).toBeNull();
  });

  it("offers no way to overwrite a conflicting text withheld from the writer", async () => {
    serve({ editor: true });
    api.updateResource.mockRejectedValue(
      new VersionConflictError(
        report({
          body_md: "[withheld]",
          version: 2,
          withheld: [{ slot: "body_md", reason: "confidential_term" }],
        })
      )
    );
    render(<Page />);
    await opened();
    fireEvent.click(await screen.findByRole("button", { name: /^Edit:/ }));
    fireEvent.change(screen.getByLabelText(/^Text of/), {
      target: { value: "My words about the review." },
    });
    fireEvent.click(screen.getByRole("button", { name: "Save" }));
    expect(
      await screen.findByText(/Their text is withheld from you/)
    ).toBeTruthy();
    expect(
      screen.queryByRole("button", { name: "Save mine over theirs" })
    ).toBeNull();
    expect(document.body.textContent).not.toContain("[withheld]");
  });

  it("shows no withheld marker anywhere on the page, its stops or its history", async () => {
    const hidden = report({
      title: "[withheld]",
      summary: "[withheld]",
      body_md: "[withheld]",
      version: 2,
      withheld: ["title", "summary", "body_md"].map((slot) => ({
        slot,
        reason: "confidential_term",
      })),
    });
    serve({ editor: true, record: hidden });
    api.listResource.mockImplementation(async (path: string) => {
      const items =
        path === "reports"
          ? [hidden]
          : stops().map((stop) => ({
              ...stop,
              label: "[withheld]",
              method_label: "[withheld]",
            }));
      return { items, total: items.length, can_edit: true, degraded: null };
    });
    api.fetchReportVersions.mockResolvedValue({
      versions: [2, 1].map((version) => ({
        version,
        title: "[withheld]",
        created_at: "2026-11-20T00:00:00Z",
        created_by: null,
      })),
      current_version: 2,
    });
    api.fetchReportVersion.mockResolvedValue({
      version: 1,
      title: "[withheld]",
      summary: "[withheld]",
      body_md: "[withheld]",
    });
    render(<Page />);
    // Each stop's control keeps a name of its own.
    fireEvent.click(
      await screen.findByRole("button", { name: "Withdraw this stop: stop 2" })
    );
    expect(screen.getByLabelText(/Why is stop 2 being withdrawn/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: /^Version history/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Read version 1" })
    );
    await screen.findByText(/^Summary:/);
    expect(document.body.innerHTML).not.toContain("[withheld]");
  });

  it("dates a stop in the list the way the report's blocks do", async () => {
    serve({ editor: false });
    render(<Page />);
    await opened();
    const list = within(await screen.findByRole("region", { name: "Stops" }));
    expect((await list.findAllByText(/^13 Oct 2026 · /)).length).toBe(1);
  });

  it("finds the report when the address is percent-encoded", async () => {
    route.slug = "Pl%C3%A1tform-Review";
    serve({ editor: false });
    render(<Page />);
    await opened();
    expect(api.listResource).toHaveBeenCalledWith(
      "reports",
      { slug: SLUG },
      { pin: undefined }
    );
  });

  it.each(["list", "record"])(
    "says the project's reports are not shared when the server refuses the %s read, never that this one exists",
    async (which) => {
      serve({ editor: false });
      const refused = new ResourceError(
        403,
        "not_shared_with_you",
        "This part of the overview isn't shared with you."
      );
      if (which === "list") api.listResource.mockRejectedValue(refused);
      else api.getResource.mockRejectedValue(refused);
      render(<Page />);
      expect(
        await screen.findByText(
          /This project.s reports are not shared with you/
        )
      ).toBeTruthy();
      expect(screen.queryByText(/This report exists/)).toBeNull();
      expect(screen.queryByRole("alert")).toBeNull();
    }
  );

  it("words a failed read by its status", async () => {
    serve({ editor: false });
    api.listResource.mockRejectedValue(
      new ResourceError(401, null, "The server's sentence.")
    );
    render(<Page />);
    expect(await screen.findByText(/Your session has expired/)).toBeTruthy();
  });

  it("says which rule a withdraw reason broke, in plain words", async () => {
    serve({ editor: true });
    api.updateResource.mockRejectedValue(
      new ResourceError(
        422,
        "snapshot_rejected",
        "The withdrawal breaks the report contract in 1 place(s)",
        [{ slot: "withdrawn_reason", kind: "email" }]
      )
    );
    render(<Page />);
    await opened();
    await screen.findByRole("button", {
      name: /^Withdraw this stop: Checkpoint/,
    });
    fireEvent.click(withdrawStop2());
    expect(
      screen.getByText("Everyone who can read this report sees the reason.")
    ).toBeTruthy();
    fireEvent.change(screen.getByLabelText(/Why is Checkpoint 1/), {
      target: { value: "Ask someone@example.com" },
    });
    fireEvent.click(
      screen.getByRole("button", { name: /^Confirm withdrawing/ })
    );
    expect(
      await screen.findByText(
        "It wasn't saved. The reason contains an email address."
      )
    ).toBeTruthy();
  });

  it("says a withheld withdraw reason is not shown, never its marker", async () => {
    serve({ editor: false });
    const withheld = stops([3]).map((stop) =>
      stop.withdrawn ? { ...stop, withdrawn_reason: "[withheld]" } : stop
    );
    api.listResource.mockImplementation(async (path: string) => {
      const items = path === "reports" ? [report()] : withheld;
      return { items, total: items.length, can_edit: false, degraded: null };
    });
    render(<Page />);
    expect(
      await screen.findByText("Withdrawn; the reason is not shown.")
    ).toBeTruthy();
    expect(screen.queryByText(/\[withheld\]/)).toBeNull();
  });

  it("shows a past version's summary, and reads the view again once it is restored", async () => {
    const now = report({ version: 2 });
    serve({ editor: true, record: now });
    api.fetchReportVersions.mockResolvedValue({
      versions: [2, 1].map((version) => ({
        version,
        title: now.title,
        created_at: "2026-11-20T00:00:00Z",
        created_by: null,
      })),
      current_version: 2,
    });
    api.fetchReportVersion.mockResolvedValue({
      version: 1,
      title: now.title,
      summary: "How it read at first.",
      body_md: "The first text.",
    });
    api.revertReport.mockResolvedValue({
      ...now,
      summary: "How it read at first.",
      version: 3,
    });
    render(<Page />);
    await opened();
    fireEvent.click(screen.getByRole("button", { name: /^Version history/ }));
    fireEvent.click(
      await screen.findByRole("button", { name: "Read version 1" })
    );
    expect(
      await screen.findByText("Summary: How it read at first.")
    ).toBeTruthy();
    const reads = api.fetchReportView.mock.calls.length;
    fireEvent.click(
      await screen.findByRole("button", { name: "Restore this version" })
    );
    await waitFor(() =>
      expect(api.fetchReportView.mock.calls.length).toBe(reads + 1)
    );
    expect(api.fetchReportVersions).toHaveBeenCalledWith(now.id, {
      pin: undefined,
    });
    expect(api.fetchReportVersion).toHaveBeenCalledWith(now.id, 1, {
      pin: undefined,
    });
    // Version 1 is restored, written on version 2, never the other way round.
    expect(api.revertReport).toHaveBeenCalledWith(now.id, 1, 2, {
      pin: undefined,
    });
  });
});

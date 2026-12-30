/**
 * The two pages that show one test run outside a project's own pages. A run
 * says which project it belongs to, so neither page asks which one is selected.
 */

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  api,
  renderWithQueries,
  RUN_ID,
  testingService,
} from "@/test/executionApiFixture";

const push = vi.hoisted(() => vi.fn());
/** What the gate of the pages that need a selected project goes by. */
const projects = vi.hoisted(() => ({
  read: { data: [{ id: "project-1" }], isLoading: false, error: null } as {
    data?: { id: string }[];
    isLoading: boolean;
    error: Error | null;
  },
}));

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useParams: () => ({ id: RUN_ID }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/use-projects", () => ({ useProjects: () => projects.read }));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: null, states: [] }),
}));

/** The panels below the steps draw other runs, and have a reading of their own. */
const panel = vi.hoisted(() => (name: string) => {
  function Panel(of: { projectId: string; workflowId: string }) {
    return <p>{`${name} of ${of.projectId}, ${of.workflowId}`}</p>;
  }
  return Panel;
});
vi.mock("@/components/testing/StateGraphVisualization", () => ({
  StateGraphVisualization: panel("State graph"),
}));
vi.mock("@/components/testing/StateCoverageHeatMap", () => ({
  StateCoverageHeatMap: panel("Heat map"),
}));
vi.mock("@/components/testing/CoverageSummaryCard", () => ({
  CoverageSummaryCard: panel("Coverage card"),
}));

import { describeGoingRun } from "@/test/goingRunCases";
import QaRunPage from "@/app/(app)/qa-dashboard/runs/[id]/page";
import TestingRunPage from "@/app/(app)/testing/runs/[id]/page";

beforeEach(() => {
  api.reset();
  push.mockReset();
  projects.read = {
    data: [{ id: "project-1" }],
    isLoading: false,
    error: null,
  };
});
afterEach(() => vi.restoreAllMocks());

describe.each([
  ["/testing/runs/[id]", TestingRunPage, "/testing/runs", ["State graph"]],
  [
    "/qa-dashboard/runs/[id]",
    QaRunPage,
    "/qa-dashboard/runs",
    ["Coverage card", "Heat map", "State graph"],
  ],
])("%s", (_address, Page, runs, panels) => {
  const header = () => within(screen.getByRole("banner"));

  describeGoingRun(() => renderWithQueries(<Page />));

  it("shows the run in a browser that remembers no project", async () => {
    api.record();
    renderWithQueries(<Page />);

    expect(await screen.findByText("Order a book")).toBeInTheDocument();
    expect(screen.queryByText(/No project/)).not.toBeInTheDocument();
  });

  it("says why there is no run, also when the projects cannot be read", async () => {
    projects.read = {
      isLoading: false,
      error: new Error("GET /api/v1/projects failed: 500 - {}"),
    };
    api.failsWith = () => 500;
    renderWithQueries(<Page />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load this run."
    );
    expect(screen.getByText(/isn't responding right now/)).toBeVisible();
    expect(screen.queryByText(/No projects yet/)).not.toBeInTheDocument();
  });

  it("reads the run once, for itself and for the details", async () => {
    api.record();
    renderWithQueries(<Page />);
    await screen.findByText(new RegExp(`^${panels[0]} of`));
    await screen.findByText("Order a book");

    expect(
      api.requests.filter(({ pathname }) => pathname.endsWith(`/${RUN_ID}`))
    ).toHaveLength(1);
  });

  it("draws its panels for the project and the workflow of the run", async () => {
    api.record();
    renderWithQueries(<Page />);

    for (const name of panels) {
      expect(
        await screen.findByText(`${name} of project-1, flow-1`)
      ).toBeInTheDocument();
    }
  });

  it("exports the run from its header, once at a time", async () => {
    api.record();
    const exported = vi
      .spyOn(testingService, "exportTestRun")
      .mockReturnValue(new Promise(() => {}));
    renderWithQueries(<Page />);
    await screen.findByText("Order a book");

    await userEvent.click(header().getByRole("button", { name: "Export" }));

    expect(exported).toHaveBeenCalledExactlyOnceWith(RUN_ID, "json");
    await waitFor(() =>
      expect(header().getByRole("button", { name: /Export/ })).toBeDisabled()
    );
  });

  it("leads back to the runs of the run's project", async () => {
    api.record();
    renderWithQueries(<Page />);
    await screen.findByText("Order a book");

    await userEvent.click(header().getByRole("button", { name: "Back" }));

    // Without a project in its address the list says that there are no runs.
    expect(push).toHaveBeenCalledWith(`${runs}?project=project-1`);
  });

  it("offers the way back, and no export of a run that is not there", async () => {
    renderWithQueries(<Page />);
    await screen.findByText(/^This run was not found/);

    expect(
      header().queryByRole("button", { name: "Export" })
    ).not.toBeInTheDocument();
    await userEvent.click(header().getByRole("button", { name: "Back" }));

    expect(push).toHaveBeenCalledWith(runs);
  });
});

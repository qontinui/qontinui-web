/**
 * The page of a run outside a project's own pages. A run says which project it
 * belongs to, so the page does not ask which one is selected.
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

import {
  describeGoingRun,
  describeRunDetails,
  describeStateGraph,
} from "@/test/runPageCases";
import TestRunPage from "@/app/(app)/testing/runs/[id]/page";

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

describe("/testing/runs/[id]", () => {
  const header = () => within(screen.getByRole("banner"));

  describeGoingRun(() => renderWithQueries(<TestRunPage />));
  describeStateGraph(() => renderWithQueries(<TestRunPage />));
  describeRunDetails(() => renderWithQueries(<TestRunPage />));

  it("shows the run in a browser that remembers no project", async () => {
    api.record();
    renderWithQueries(<TestRunPage />);

    expect(await screen.findByText("Order a book")).toBeInTheDocument();
    expect(screen.queryByText(/No project/)).not.toBeInTheDocument();
  });

  it("says why there is no run, also when the projects cannot be read", async () => {
    projects.read = {
      isLoading: false,
      error: new Error("GET /api/v1/projects failed: 500 - {}"),
    };
    api.failsWith = () => 500;
    renderWithQueries(<TestRunPage />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load this run."
    );
    expect(screen.getByText(/isn't responding right now/)).toBeVisible();
    expect(screen.queryByText(/No projects yet/)).not.toBeInTheDocument();
  });

  it("reads the run once, for itself and for the details", async () => {
    api.record();
    renderWithQueries(<TestRunPage />);
    await screen.findByText("Order a book");

    expect(
      api.requests.filter(({ pathname }) => pathname.endsWith(`/${RUN_ID}`))
    ).toHaveLength(1);
  });

  it("exports the run from its header, once at a time", async () => {
    api.record();
    const exported = vi
      .spyOn(testingService, "exportTestRun")
      .mockReturnValue(new Promise(() => {}));
    renderWithQueries(<TestRunPage />);
    await screen.findByText("Order a book");

    await userEvent.click(header().getByRole("button", { name: "Export" }));

    expect(exported).toHaveBeenCalledExactlyOnceWith(RUN_ID, "json");
    await waitFor(() =>
      expect(header().getByRole("button", { name: /Export/ })).toHaveAttribute(
        "aria-disabled",
        "true"
      )
    );
  });

  it("leads back to the runs of the run's project", async () => {
    api.record();
    renderWithQueries(<TestRunPage />);
    await screen.findByText("Order a book");

    await userEvent.click(header().getByRole("button", { name: "Back" }));

    // Without a project in its address the list says that there are no runs.
    expect(push).toHaveBeenCalledWith("/testing/runs?project=project-1");
  });

  it("offers the way back, and no export of a run that is not there", async () => {
    renderWithQueries(<TestRunPage />);
    await screen.findByText(/^This run was not found/);

    expect(
      header().queryByRole("button", { name: "Export" })
    ).not.toBeInTheDocument();
    await userEvent.click(header().getByRole("button", { name: "Back" }));

    expect(push).toHaveBeenCalledWith("/testing/runs");
  });
});

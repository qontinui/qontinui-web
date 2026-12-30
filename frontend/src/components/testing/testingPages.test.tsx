/** Each of the two sets of testing pages leads to its own pages. */

import { screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, renderWithQueries, RUN_ID } from "@/test/executionApiFixture";

const chosen = vi.hoisted(() => ({ project: "project-1" as string | null }));

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn() }),
  useParams: () => ({ projectId: "project-1" }),
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    data: [{ id: "project-1" }],
    isLoading: false,
    error: null,
  }),
}));
// Imported data open the gate also where no project is known.
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: chosen.project, states: [{}] }),
}));

import ProjectTestingPage from "@/app/(app)/projects/[projectId]/testing/page";
import ProjectRunsPage from "@/app/(app)/projects/[projectId]/testing/runs/page";
import TestingPage from "@/app/(app)/testing/page";
import RunsPage from "@/app/(app)/testing/runs/page";

beforeEach(() => {
  api.reset();
  chosen.project = "project-1";
});

describe.each([
  [
    "/testing",
    TestingPage,
    RunsPage,
    "/testing/runs?project=project-1",
    "/testing/deficiencies?project=project-1",
    `/testing/runs/${RUN_ID}`,
  ],
  [
    "/projects/<projectId>/testing",
    ProjectTestingPage,
    ProjectRunsPage,
    "/projects/project-1/testing/runs",
    "/projects/project-1/testing/deficiencies",
    `/projects/project-1/testing/runs/${RUN_ID}`,
  ],
])("%s", (_set, Dashboard, Runs, runs, deficiencies, run) => {
  it("leads from the dashboard to its runs and its deficiencies", async () => {
    api.record({}, [], [{}]);
    renderWithQueries(<Dashboard />);

    expect(
      await screen.findByRole("link", { name: "1 open deficiency" })
    ).toHaveAttribute("href", deficiencies);
    expect(screen.getByRole("link", { name: "All runs" })).toHaveAttribute(
      "href",
      runs
    );
    expect(
      screen.getByRole("heading", { level: 1, name: "Your automations" })
    ).toBeInTheDocument();
  });

  it("leads from the list to its own page of a run", async () => {
    api.record();
    renderWithQueries(<Runs />);

    expect(
      await screen.findByRole("link", { name: "Order a book" })
    ).toHaveAttribute("href", run);
  });
});

it("leads to the integration tests from the runs of a project", () => {
  renderWithQueries(<ProjectRunsPage />);

  expect(
    screen.getByRole("link", { name: "Integration Tests" })
  ).toHaveAttribute("href", "/projects/project-1/testing/integration");
});

it.each([
  ["/testing", TestingPage],
  ["/testing/runs", RunsPage],
])("%s asks nothing while no project is known, and says so", (_name, Page) => {
  chosen.project = null;
  renderWithQueries(<Page />);

  expect(
    screen.getByText("Choose a project to see its runs.")
  ).toBeInTheDocument();
  expect(api.requests).toHaveLength(0);
});

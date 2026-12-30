/**
 * The pages behind the project gate show the project that the gate let
 * through: that of the address, else the one chosen last. Their links carry it
 * on, so that the next page shows the same one.
 */

import type { ReactElement } from "react";
import { screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, renderWithQueries } from "@/test/executionApiFixture";

const push = vi.hoisted(() => vi.fn());
const known = vi.hoisted(() => ({
  address: "",
  chosenLast: null as string | null,
}));
const asked = vi.hoisted(() => ({
  listTasks: vi.fn(),
  variables: vi.fn(),
  listRecordings: vi.fn(),
  getSessionsForProject: vi.fn(),
}));

vi.mock("@/services/service-factory", async () => ({
  ...(await import("@/test/executionApiFixture")),
  taskRunsService: { listTasks: asked.listTasks },
  httpClient: { fetch: asked.variables },
  recordingService: { listRecordings: asked.listRecordings },
  captureService: { getSessionsForProject: asked.getSessionsForProject },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(known.address),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    data: [{ id: "chosen" }, { id: "linked" }],
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@/stores/page-state", () => ({
  useVariablesBridge: () => ({
    isHydrating: false,
    searchQuery: "",
    selectedVariableIds: [],
    setSearchQuery: vi.fn(),
    setSelectedVariables: vi.fn(),
  }),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: known.chosenLast, states: [] }),
}));

import AITasksPage from "@/app/(app)/ai-tasks/page";
import VariablesPage from "@/app/(app)/automation-builder/variables/page";
import CapturesPage from "@/app/(app)/captures/page";
import RecordingsPage from "@/app/(app)/recordings/page";
import DeficienciesPage from "@/app/(app)/testing/deficiencies/page";
import TestingPage from "@/app/(app)/testing/page";
import TestRunsPage from "@/app/(app)/testing/runs/page";

beforeEach(() => {
  vi.clearAllMocks();
  api.reset();
  known.address = "";
  known.chosenLast = null;
  asked.listTasks.mockResolvedValue({ tasks: [], pagination: null });
  asked.variables.mockImplementation(async () =>
    Response.json({ variables: [] })
  );
  asked.listRecordings.mockResolvedValue({ recordings: [], total: 0 });
  asked.getSessionsForProject.mockResolvedValue({ sessions: [] });
});

const ofTheApi = () =>
  api.requests.map((url) => url.searchParams.get("project_id"));

const PAGES: [string, () => ReactElement, () => unknown[]][] = [
  ["/testing", () => <TestingPage />, ofTheApi],
  ["/testing/runs", () => <TestRunsPage />, ofTheApi],
  ["/testing/deficiencies", () => <DeficienciesPage />, ofTheApi],
  [
    "/ai-tasks",
    () => <AITasksPage />,
    () => asked.listTasks.mock.calls.map(([filters]) => filters.projectId),
  ],
  [
    "/automation-builder/variables",
    () => <VariablesPage />,
    () =>
      asked.variables.mock.calls.map(([address]) =>
        new URL(address, "https://api.test").searchParams.get("project_id")
      ),
  ],
  [
    "/recordings",
    () => <RecordingsPage />,
    () => asked.listRecordings.mock.calls.map(([project]) => project),
  ],
  [
    "/captures",
    () => <CapturesPage />,
    () => asked.getSessionsForProject.mock.calls.map(([project]) => project),
  ],
];

describe.each(PAGES)("%s", (_address, page, projectsAsked) => {
  it("shows the project chosen last when its address names none", async () => {
    known.chosenLast = "chosen";
    renderWithQueries(page());

    await waitFor(() => expect(projectsAsked()).not.toHaveLength(0));
    expect(new Set(projectsAsked())).toEqual(new Set(["chosen"]));
  });

  it("shows the project of its address, whichever was chosen last", async () => {
    known.chosenLast = "chosen";
    known.address = "project=linked";
    renderWithQueries(page());

    await waitFor(() => expect(projectsAsked()).not.toHaveLength(0));
    expect(new Set(projectsAsked())).toEqual(new Set(["linked"]));
  });
});

it("asks for the AI tasks of another project from their first page", async () => {
  known.address = "project=chosen";
  asked.listTasks.mockImplementation(async ({ offset }) => ({
    tasks: [
      {
        id: "task-1",
        taskName: "Tidy up",
        status: "complete",
        createdAt: "2026-12-29T08:00:00Z",
      },
    ],
    pagination: { total: 30, limit: 10, offset },
  }));
  const { rerender } = renderWithQueries(<AITasksPage />);
  await userEvent.click(await screen.findByRole("button", { name: "Next" }));
  await screen.findByText("Page 2 of 3");

  known.address = "project=linked";
  rerender(<AITasksPage />);

  await waitFor(() =>
    expect(asked.listTasks).toHaveBeenLastCalledWith(
      expect.objectContaining({ projectId: "linked", offset: 0 })
    )
  );
});

describe("the links carry the project on", () => {
  beforeEach(() => {
    known.address = "project=linked";
    known.chosenLast = "chosen";
  });

  it.each([
    [
      "/testing/runs",
      "Back",
      "/testing?project=linked",
      () => <TestRunsPage />,
    ],
    [
      "/testing/deficiencies",
      "Back",
      "/testing?project=linked",
      () => <DeficienciesPage />,
    ],
  ])("from %s with %s to %s", async (_from, name, address, page) => {
    renderWithQueries(page());

    await userEvent.click(screen.getByRole("button", { name }));

    expect(push).toHaveBeenCalledExactlyOnceWith(address);
  });

  it.each([
    ["All runs", "/testing/runs?project=linked"],
    ["1 open deficiency", "/testing/deficiencies?project=linked"],
  ])("from /testing with %s to %s", async (name, address) => {
    api.record({ project_id: "linked" }, [], [{}]);
    renderWithQueries(<TestingPage />);

    expect(await screen.findByRole("link", { name })).toHaveAttribute(
      "href",
      address
    );
  });

  // The page of a capture saves pictures into the project it is opened with.
  it("from the captures to one of them", async () => {
    asked.getSessionsForProject.mockResolvedValue({
      sessions: [
        {
          id: "1",
          sessionId: "session-1",
          name: "Checkout",
          startedAt: "2026-12-29T08:00:00Z",
          createdAt: "2026-12-29T08:00:00Z",
          tags: [],
          isComplete: true,
          stats: {},
        },
      ],
    });
    renderWithQueries(<CapturesPage />);
    await screen.findByText("Checkout");

    const [view] = screen
      .getAllByRole("button")
      .filter((button) => button.querySelector(".lucide-eye"));
    await userEvent.click(view!);

    expect(push).toHaveBeenCalledExactlyOnceWith(
      "/captures/session-1?project=linked"
    );
  });
});

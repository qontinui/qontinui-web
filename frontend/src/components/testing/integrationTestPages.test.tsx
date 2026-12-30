/**
 * The two pages for integration tests share one list of runs. It says of each
 * run what the list of runs says, and a run has an address of its own.
 */

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, renderWithQueries, RUN_ID } from "@/test/executionApiFixture";

const push = vi.hoisted(() => vi.fn());
const address = vi.hoisted(() => ({ query: "" }));

vi.mock("@/services/service-factory", async () => ({
  ...(await import("@/test/executionApiFixture")),
  httpClient: {
    get: (url: string) => api.get(url),
    fetch: async (url: string) => Response.json(await api.get(url)),
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useParams: () => ({ projectId: "project-1" }),
  useSearchParams: () => new URLSearchParams(address.query),
}));
vi.mock("@/components/require-project", () => ({
  RequireProject: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: "project-1" }),
}));
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ user: USER }),
}));
const USER = vi.hoisted(() => ({ id: "user-1" }));
const TARGET = vi.hoisted(() => ({}));
vi.mock("@/contexts/active-runner-context", () => ({
  useRunnerTarget: () => TARGET,
  useNewWorkRefusal: () => null,
}));
vi.mock("@/lib/runner/api-client", () => ({
  runnerRequest: async () => new Response(null, { status: 503 }),
}));
vi.mock("@/hooks/automation/useProject", () => ({
  useProject: () => ({ projectId: "project-1" }),
}));
vi.mock("@/hooks/automation/useWorkflows", () => ({
  useWorkflows: () => ({ workflows: [] }),
}));
vi.mock("@/hooks/use-project-loader", () => ({
  useProjectLoader: () => ({ isLoading: false }),
}));
vi.mock("@/components/testing/IntegrationTestControlPanel", () => ({
  IntegrationTestControlPanel: () => null,
}));
vi.mock("@/components/testing/IntegrationTestResults", () => ({
  IntegrationTestResults: ({ run }: { run: { workflow_name: string } }) => (
    <p>Result of {run.workflow_name}</p>
  ),
}));
vi.mock("@/components/testing/VisualPlayback", () => ({
  VisualPlayback: () => null,
}));

import IntegrationTestingPage from "@/app/(app)/integration-testing/page";
import ProjectIntegrationPage from "@/app/(app)/projects/[projectId]/testing/integration/page";

beforeEach(() => {
  api.reset();
  push.mockReset();
  address.query = "";
  vi.spyOn(console, "error").mockImplementation(() => {});
});

/** Records a run of the automation "Order a book". */
const record = (
  fields: Parameters<typeof api.record>[0] = {},
  ...rows: [
    Parameters<typeof api.record>[1]?,
    Parameters<typeof api.record>[2]?,
  ]
) =>
  api.record(
    {
      workflow_metadata: {
        workflow_id: "flow-1",
        workflow_name: "Order a book",
        total_states: 0,
        total_transitions: 0,
      },
      ...fields,
    },
    ...rows
  );

/** The card of a run, by the name of its automation. */
const card = async (name = "Order a book") =>
  within(
    (await screen.findByText(name)).closest<HTMLElement>(
      "[data-slot=card], li"
    )!
  );

describe.each([
  [
    "/integration-testing",
    IntegrationTestingPage,
    `/integration-testing?project=project-1&run=${RUN_ID}`,
  ],
  [
    "/projects/<projectId>/testing/integration",
    ProjectIntegrationPage,
    `/projects/project-1/testing/integration?run=${RUN_ID}`,
  ],
])("%s", (_path, Page, runHref) => {
  it("counts the steps and the deficiencies of a run, without a percentage", async () => {
    record(
      {},
      [
        {},
        { action_name: "Pay", status: "failed", error_message: "No button" },
        ...Array.from({ length: 10 }, () => ({})),
      ],
      [{}, {}]
    );
    renderWithQueries(<Page />);

    const run = await card();
    expect(run.getByText("1 failed of 12")).toBeInTheDocument();
    expect(run.getByText("2 deficiencies")).toBeInTheDocument();
    expect(run.getByText("No button").closest("p")).toHaveTextContent(
      "First failed step: 2 of 12, Pay (click): No button"
    );
    expect(run.getByText("Completed").className).toMatch(/red/);
    expect(document.body).not.toHaveTextContent(/%|Coverage|Success/);
  });

  it("says of a run without a step that it has none", async () => {
    record();
    renderWithQueries(<Page />);

    expect((await card()).getByText("no steps")).toBeInTheDocument();
  });

  it("gives no duration to a run that is still going", async () => {
    record({ status: "running", ended_at: null, duration_seconds: null });
    renderWithQueries(<Page />);

    const run = await card();
    expect(run.getByText("Running")).toBeInTheDocument();
    expect(run.getByText("not finished")).toBeInTheDocument();
    expect(run.queryByText(/0ms/)).not.toBeInTheDocument();
  });

  it.each([
    ["live_automation", "Automation"],
    ["integration_test", "Integration test"],
    ["recording", "Recording"],
  ] as const)("calls a run of the type %s %s", async (run_type, word) => {
    record({ run_type });
    renderWithQueries(<Page />);

    expect((await card()).getByText(word)).toBeInTheDocument();
  });

  it.each([
    ["timeout", "Timed out", "No end was reported."],
    ["cancelled", "Cancelled", "Stopped by the user."],
  ] as const)(
    "gives the word and the reason of a run that ended as %s",
    async (status, word, error_message) => {
      record({ status, error_message }, [{}]);
      renderWithQueries(<Page />);

      const run = await card();
      expect(run.getByText(word)).toBeInTheDocument();
      expect(run.getByText(error_message)).toBeInTheDocument();
    }
  );

  it("opens a run by a link, and by a click on its card", async () => {
    record({ duration_seconds: 65 });
    renderWithQueries(<Page />);

    expect(
      await screen.findByRole("link", { name: "Order a book" })
    ).toHaveAttribute("href", runHref);
    await userEvent.click(screen.getByText("1m 5s"));
    expect(push).toHaveBeenCalledExactlyOnceWith(runHref);
  });

  it("shows the run of its address", async () => {
    record();
    address.query = `run=${RUN_ID}`;
    renderWithQueries(<Page />);

    expect(
      await screen.findByText("Result of Order a book")
    ).toBeInTheDocument();
  });

  it("says that the run of its address could not be read, above the list", async () => {
    record();
    address.query = `run=${RUN_ID}`;
    api.failsWith = (path) => (path.endsWith(RUN_ID) ? 500 : undefined);
    renderWithQueries(<Page />);

    expect(
      await screen.findByText("Couldn’t load this run.")
    ).toBeInTheDocument();
    expect(
      await screen.findByRole("link", { name: "Order a book" })
    ).toBeInTheDocument();
  });

  it("does not call a list empty that could not be read", async () => {
    api.failsWith = () => 500;
    renderWithQueries(<Page />);

    expect(
      await screen.findByText("Couldn’t load the runs.")
    ).toBeInTheDocument();
    expect(
      screen.queryByText("No Integration Tests Yet")
    ).not.toBeInTheDocument();
  });

  it("says that there is no run, and reads the list again when asked", async () => {
    renderWithQueries(<Page />);
    expect(
      await screen.findByText("No Integration Tests Yet")
    ).toBeInTheDocument();

    record();
    await userEvent.click(screen.getByRole("button", { name: "Refresh" }));

    await waitFor(() =>
      expect(screen.getByText("Order a book")).toBeInTheDocument()
    );
  });
});

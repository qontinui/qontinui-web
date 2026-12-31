/**
 * The two pages for integration tests share one list of runs. It says of each
 * run what the list of runs says, and leads to the page of the run.
 */

import type { Ref } from "react";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import { api, renderWithQueries, RUN_ID } from "@/test/executionApiFixture";

const push = vi.hoisted(() => vi.fn());
const replace = vi.hoisted(() => vi.fn());
const service = vi.hoisted(() => ({ run: vi.fn() }));
/** The project that is loaded, and how its load goes. */
const loaded = vi.hoisted(() => ({
  projectId: "project-1" as string | null,
  error: null as string | null,
}));
const address = vi.hoisted(() => ({ query: "" }));

vi.mock("@/services/service-factory", async () => ({
  ...(await import("@/test/executionApiFixture")),
  httpClient: {
    get: (url: string) => api.get(url),
    fetch: async (url: string) => Response.json(await api.get(url)),
  },
}));
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push, replace }),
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
  useProject: () => ({ projectId: loaded.projectId }),
}));
const WORKFLOWS = vi.hoisted(() => [
  { id: "flow-1", name: "Check out", category: "Main" },
]);
vi.mock("@/hooks/automation/useWorkflows", () => ({
  useWorkflows: () => ({ workflows: WORKFLOWS }),
}));
vi.mock("@/hooks/use-project-loader", () => ({
  useProjectLoader: () => ({ isLoading: false, error: loaded.error }),
}));
vi.mock("@/services/integration-testing", () => {
  const runner = {
    checkApiHealth: async () => true,
    runIntegrationTest: service.run,
  };
  return { useIntegrationTestingService: () => runner };
});
vi.mock("@/components/testing/IntegrationTestResults", () => ({
  IntegrationTestResults: ({
    run,
    headingRef,
  }: {
    run: { workflow_name: string };
    headingRef: Ref<HTMLHeadingElement>;
  }) => <h2 ref={headingRef}>Result of {run.workflow_name}</h2>,
}));
vi.mock("@/components/testing/VisualPlayback", () => ({
  VisualPlayback: () => null,
}));

import IntegrationTestingPage from "@/app/(app)/integration-testing/page";
import ProjectIntegrationPage from "@/app/(app)/projects/[projectId]/testing/integration/page";

beforeEach(() => {
  api.reset();
  push.mockReset();
  replace.mockReset();
  service.run.mockReset();
  service.run.mockResolvedValue({ workflow_name: "the test just run" });
  loaded.projectId = "project-1";
  loaded.error = null;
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
  ["/integration-testing", IntegrationTestingPage, `/testing/runs/${RUN_ID}`],
  [
    "/projects/<projectId>/testing/integration",
    ProjectIntegrationPage,
    `/projects/project-1/testing/runs/${RUN_ID}`,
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
      "First failed step: 2 of 12, Pay (Click): No button"
    );
    expect(run.getByText("Completed").className).toMatch(/red/);
    expect(document.body).not.toHaveTextContent(/%|Coverage|Success/);
  });

  it("has no grey text on its lighter cards", async () => {
    record();
    renderWithQueries(<Page />);

    const row = (await screen.findByText("Order a book")).closest("li")!;
    expect(row).toHaveClass("bg-muted");
    expect(row.querySelector('[class*="text-muted-foreground"]')).toBeNull();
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

  it("leads to the page of a run by a link, and by a click on its card", async () => {
    record({ duration_seconds: 65 });
    renderWithQueries(<Page />);

    expect(
      await screen.findByRole("link", { name: "Order a book" })
    ).toHaveAttribute("href", runHref);
    await userEvent.click(screen.getByText("1m 5s"));
    expect(push).toHaveBeenCalledExactlyOnceWith(runHref);
  });

  it.each([
    ["", ""],
    ["project=project-1&", "?project=project-1"],
  ])(
    "sends an old address of a run on to its page (%s)",
    async (project, kept) => {
      record();
      address.query = `${project}run=${RUN_ID}`;
      renderWithQueries(<Page />);

      expect(await screen.findByRole("status")).toHaveTextContent("Loading…");
      expect(replace).toHaveBeenCalledExactlyOnceWith(runHref + kept);
      expect(api.requests).toEqual([]);
      expect(screen.queryByText("Test Run History")).not.toBeInTheDocument();
    }
  );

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

  it("leads from the result of a test back to the runs", async () => {
    record();
    renderWithQueries(<Page />);
    const run = await screen.findByRole("button", { name: /Run.* Test/ });
    await waitFor(() => expect(run).toBeEnabled());
    await userEvent.click(run);
    expect(
      await screen.findByText("Result of the test just run")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("link", { name: "Order a book" })
    ).not.toBeInTheDocument();

    await userEvent.click(
      screen.getByRole("button", { name: "Back to the runs" })
    );

    expect(
      await screen.findByRole("link", { name: "Order a book" })
    ).toBeInTheDocument();
    expect(push).not.toHaveBeenCalled();
  });

  describe("the focus", () => {
    it("goes back to the list from a test that was just run", async () => {
      renderWithQueries(<Page />);
      const run = await screen.findByRole("button", { name: /Run.* Test/ });
      await waitFor(() => expect(run).toBeEnabled());
      await userEvent.click(run);
      const result = await screen.findByText("Result of the test just run");
      // On the page of a project the button has not gone.
      expect(run.isConnected ? run : result).toHaveFocus();

      await userEvent.click(
        screen.getByRole("button", { name: "Back to the runs" })
      );
      expect(
        await screen.findByRole("heading", { name: "Test Run History" })
      ).toHaveFocus();
    });

    it("stays where it is when the page is opened", async () => {
      record();
      renderWithQueries(<Page />);

      await screen.findByText("Order a book");
      await act(async () => {});
      expect(document.body).toHaveFocus();
    });
  });
});

describe("/integration-testing", () => {
  const runButton = () =>
    screen.findByRole("button", { name: /Run Integration Test/ });

  it("drops the result of the old project when another one is chosen", async () => {
    address.query = "project=project-1";
    const { rerender } = renderWithQueries(<IntegrationTestingPage />);
    const run = await runButton();
    await waitFor(() => expect(run).toBeEnabled());
    await userEvent.click(run);
    await screen.findByText("Result of the test just run");

    address.query = "project=project-2";
    loaded.projectId = "project-2";
    rerender(<IntegrationTestingPage />);
    // Its check of the runner ends.
    await act(async () => {});

    expect(
      screen.queryByText("Result of the test just run")
    ).not.toBeInTheDocument();
  });

  it.each([
    [null, "The project is still loading."],
    [
      "404",
      "No test can run, because this project could not be loaded. Reload the page to try again.",
    ],
  ])(
    "runs no test of another project than the one it shows (its load failed with: %s)",
    async (error, why) => {
      address.query = "project=project-2";
      loaded.error = error;
      renderWithQueries(<IntegrationTestingPage />);

      expect(await screen.findByText(why)).toBeVisible();
      const run = await runButton();
      expect(run).toBeDisabled();
      await userEvent.click(run);
      expect(service.run).not.toHaveBeenCalled();
    }
  );
});

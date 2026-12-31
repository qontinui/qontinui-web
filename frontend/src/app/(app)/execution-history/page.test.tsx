/**
 * The history: which runs it offers for an automation, and what it says of the
 * run that is opened.
 */

import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  api,
  OTHER_RUN_ID,
  renderWithQueries,
  RUN_ID,
} from "@/test/executionApiFixture";

const tree = vi.hoisted(() => ({ read: vi.fn() }));

vi.mock("@/services/service-factory", async () => ({
  ...(await import("@/test/executionApiFixture")),
  httpClient: {
    get: (url: string) =>
      url.endsWith("/tree") ? tree.read(url) : api.get(url),
    fetch: async (url: string) => Response.json(await api.get(url)),
  },
}));
/** Next's own `useSearchParams` follows `history.replaceState`, too. */
vi.mock("next/navigation", async () => {
  const { useSyncExternalStore } = await import("react");
  const readers = new Set<() => void>();
  const replaceState = window.history.replaceState.bind(window.history);
  window.history.replaceState = (...address) => {
    replaceState(...address);
    readers.forEach((read) => read());
  };
  return {
    useRouter: () => ({ push: vi.fn() }),
    useSearchParams: () =>
      new URLSearchParams(
        useSyncExternalStore(
          (read) => {
            readers.add(read);
            return () => readers.delete(read);
          },
          () => window.location.search
        )
      ),
  };
});
vi.mock("@/components/require-project", () => ({
  RequireProject: ({ children }: { children: React.ReactNode }) => children,
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: "project-1" }),
}));

import ExecutionHistoryPage from "./page";

const automation = (
  workflow_id: string | null,
  workflow_name: string | null,
  run_count = 1
) =>
  ({
    workflow_id,
    workflow_name,
    run_count,
    last_run_at: "2026-12-29T08:00:00Z",
    last_ended_run: null,
    recent_runs: [],
    first_ended_run_at: null,
    long_pauses: [],
    active_run: null,
  }) satisfies (typeof api.automations)[number];

const workflow = (workflow_id: string, workflow_name: string) => ({
  workflow_id,
  workflow_name,
  total_states: 0,
  total_transitions: 0,
});

const open = (query = "") => {
  window.history.replaceState({}, "", `/execution-history${query}`);
  return renderWithQueries(<ExecutionHistoryPage />);
};

const selector = (index: number) =>
  waitFor(() => {
    const found = screen.getAllByRole("combobox")[index];
    expect(found).toBeDefined();
    return found!;
  });

async function chooseAutomation(name: RegExp, index = 0) {
  await userEvent.click(await selector(0));
  await userEvent.click(
    (await screen.findAllByRole("option", { name }))[index]!
  );
}

/** What the API was asked for in the last request for a list of runs. */
const lastAsked = () =>
  Object.fromEntries(
    api.requests
      .filter(({ pathname }) => pathname === "/api/v1/execution/runs")
      .at(-1)?.searchParams ?? []
  );
const inAddress = () =>
  Object.fromEntries(new URLSearchParams(window.location.search));

beforeEach(() => {
  api.reset();
  api.automations = [automation("flow-1", "Order import")];
  tree.read.mockReset();
  tree.read.mockResolvedValue({
    run_id: RUN_ID,
    root_nodes: [],
    total_events: 0,
    workflow_name: "Order import",
    // What the events say. It is not how the run ended.
    status: "pending",
    duration_ms: null,
    initial_state_ids: [],
  });
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("the choice", () => {
  it("keeps the runs of two automations with one name apart", async () => {
    api.automations = [
      automation("flow-1", "Order import", 1),
      automation("flow-2", "Order import", 2),
    ];
    api.record({ workflow_metadata: workflow("flow-1", "Order import") });
    api.record({
      id: OTHER_RUN_ID,
      status: "cancelled",
      workflow_metadata: workflow("flow-2", "Order import"),
    });
    open();
    await chooseAutomation(/Order import/, 1);

    await userEvent.click(await selector(1));
    const [run, ...others] = await screen.findAllByRole("option");
    expect(others).toEqual([]);
    expect(run).toHaveTextContent("Cancelled");
    expect(lastAsked()).toMatchObject({ workflow_id: "flow-2" });
    expect(lastAsked()).not.toHaveProperty("workflow_name");
    expect(inAddress()).toEqual({ workflow: "flow-2" });
  });

  it("tells an automation without an id from one with an id and the same name", async () => {
    api.automations = [
      automation("flow-1", "Order import"),
      automation(null, "Order import"),
    ];
    api.record({ workflow_metadata: workflow("flow-1", "Order import") });
    api.record({
      id: OTHER_RUN_ID,
      status: "cancelled",
      workflow_metadata: workflow("", "Order import"),
    });
    open();
    await chooseAutomation(/^Order import \(no id\)/);

    await userEvent.click(await selector(1));
    const [run, ...others] = await screen.findAllByRole("option");
    expect(others).toEqual([]);
    expect(run).toHaveTextContent("Cancelled");
  });

  it("leads to the list of runs when it does not offer them all", async () => {
    for (let n = 0; n < 101; n++) {
      api.record({
        id: `${String(n).padStart(8, "0")}-0000-4000-8000-000000000001`,
        workflow_metadata: workflow("flow-1", "Order import"),
      });
    }
    open("?project=project-1&workflow=flow-1");

    expect(await screen.findByText(/^The newest 100 runs\./)).toBeVisible();
    expect(screen.getByRole("link", { name: "All runs" })).toHaveAttribute(
      "href",
      "/testing/runs?project=project-1"
    );
  });

  it("does not speak of the newest runs when it offers them all", async () => {
    api.record({ workflow_metadata: workflow("flow-1", "Order import") });
    open("?workflow=flow-1");

    await selector(1);
    expect(screen.queryByText(/newest/)).not.toBeInTheDocument();
  });

  it.each([
    ["/workflows", "Couldn’t load the workflows."],
    ["/runs", "Couldn’t load the runs."],
  ])("can be tried again when %s could not be read", async (path, text) => {
    api.record({ workflow_metadata: workflow("flow-1", "Order import") });
    api.failsWith = (asked) => (asked.endsWith(path) ? 500 : undefined);
    open("?workflow=flow-1");
    expect(await screen.findByText(text)).toBeVisible();

    api.failsWith = () => undefined;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await selector(1)).toHaveTextContent("Select a run...");
    expect(screen.queryByText(text)).not.toBeInTheDocument();
  });

  it("asks for an automation without an id by its name", async () => {
    api.automations = [automation(null, "Invoices")];
    open();
    await chooseAutomation(/Invoices/);

    await waitFor(() =>
      expect(lastAsked()).toMatchObject({
        workflow_name: "Invoices",
        without_workflow_id: "true",
      })
    );
    expect(lastAsked()).not.toHaveProperty("workflow_id");
  });

  it("leaves out the runs that name no automation", async () => {
    api.automations = [
      automation("flow-1", "Order import"),
      automation(null, null),
    ];
    open();
    await userEvent.click(await selector(0));

    const options = await screen.findAllByRole("option");
    expect(options).toHaveLength(1);
    expect(options[0]).toHaveTextContent("Order import");
  });

  it("finds the automation of an address that names it, as it was written before", async () => {
    api.record({ workflow_metadata: workflow("flow-1", "Order import") });
    open("?workflow=Order+import");

    expect(await selector(0)).toHaveTextContent("Order import");
    await waitFor(() =>
      expect(lastAsked()).toMatchObject({ workflow_id: "flow-1" })
    );
    expect(inAddress()).toEqual({ workflow: "flow-1" });
  });

  it("says of each run how it ended, and how many steps failed", async () => {
    api.record({ workflow_metadata: workflow("flow-1", "Order import") }, [
      {},
      { status: "failed" },
    ]);
    open("?workflow=flow-1");

    await userEvent.click(await selector(1));
    const run = within(await screen.findByRole("option"));
    expect(run.getByText("1 failed of 2")).toBeInTheDocument();
    expect(run.getByText("Completed").className).toMatch(/red/);
  });
});

it("shows neither the run nor the automation of the old project when another one is chosen", async () => {
  api.record({ workflow_metadata: workflow("flow-1", "Order import") });
  open(`?project=project-1&workflow=flow-1&runId=${RUN_ID}`);
  await screen.findByText("Run ID:");

  act(() =>
    window.history.replaceState({}, "", "/execution-history?project=project-2")
  );

  expect(screen.queryByText("Run ID:")).not.toBeInTheDocument();
  expect(await selector(0)).toHaveTextContent("Select a workflow...");
  expect(inAddress()).toEqual({ project: "project-2" });
});

it("asks to select a workflow only when there is one", async () => {
  const first = /^Select a workflow first$/;
  let answer = () => {};
  api.waitsFor = () => new Promise((resolve) => (answer = resolve));
  api.failsWith = () => 500;
  open();
  await act(async () => {});
  expect(screen.queryByText(first)).not.toBeInTheDocument();
  answer();
  await screen.findByText("Couldn’t load the workflows.");
  expect(screen.queryByText(first)).not.toBeInTheDocument();

  api.waitsFor = () => undefined;
  api.failsWith = () => undefined;
  api.automations = [];
  await userEvent.click(screen.getByRole("button", { name: "Try again" }));
  await screen.findByText("No workflows with execution history found");
  expect(screen.queryByText(first)).not.toBeInTheDocument();
});

it("asks to select a workflow when none is chosen", async () => {
  open();

  await selector(0);
  expect(screen.getByText("Select a workflow first")).toBeInTheDocument();
});

describe("the focus", () => {
  const heading = () => screen.findByRole("heading", { name: /^Run ID:/ });

  it("goes to the heading of a run that is chosen, and back to the choice", async () => {
    api.record({ workflow_metadata: workflow("flow-1", "Order import") });
    open("?workflow=flow-1");
    await userEvent.click(await selector(1));
    await userEvent.click(await screen.findByRole("option"));

    expect(await heading()).toHaveFocus();

    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    expect(
      await screen.findByRole("combobox", { name: "Execution Run" })
    ).toHaveFocus();
  });

  it("goes back to the choice of workflows from a run opened by address", async () => {
    api.record();
    open(`?runId=${RUN_ID}`);
    await heading();
    expect(document.body).toHaveFocus();

    // The workflows are not read yet.
    await userEvent.click(screen.getByRole("button", { name: "Back" }));

    await waitFor(() =>
      expect(screen.getByText("Select Execution Run")).toHaveFocus()
    );
  });
});

describe("the run that is opened", () => {
  const step = (name: string) => ({
    id: name,
    node_type: "action",
    name,
    timestamp: 1,
    duration: 5,
    status: "success",
    metadata: {},
    children: [],
    is_expanded: false,
    level: 0,
  });
  const goTo = (runId: string) =>
    act(() =>
      window.history.replaceState({}, "", `/execution-history?runId=${runId}`)
    );

  it("starts with its steps folded, whatever was open in another one", async () => {
    api.record();
    api.record({ id: OTHER_RUN_ID });
    tree.read.mockImplementation(async (url: string) => ({
      run_id: url,
      root_nodes: [step(url.includes(RUN_ID) ? "Step of one" : "Step of two")],
      initial_state_ids: [],
    }));
    const isOpen = (name: string) =>
      screen
        .getAllByText(name)[0]!
        .closest("[aria-expanded]")!
        .getAttribute("aria-expanded");
    open(`?runId=${RUN_ID}`);
    await screen.findAllByText("Step of one");
    goTo(OTHER_RUN_ID);
    await userEvent.click((await screen.findAllByText("Step of two"))[0]!);
    expect(isOpen("Step of two")).toBe("true");

    // This one is still known, so it is there at once.
    goTo(RUN_ID);

    expect(isOpen("Step of one")).toBe("false");
  });

  const STOPPED = [
    ["cancelled", "Cancelled", "Stopped by the user after step 3 of 12."],
    ["timeout", "Timed out", "No end was reported."],
  ] as const;

  it.each(STOPPED)(
    "that ended as %s has its word and its reason, chosen from the list",
    async (status, word, error_message) => {
      api.record({
        status,
        error_message,
        workflow_metadata: workflow("flow-1", "Order import"),
      });
      open();
      await chooseAutomation(/Order import/);
      await userEvent.click(await selector(1));
      await userEvent.click(await screen.findByRole("option"));

      expect(await screen.findByText(word)).toBeInTheDocument();
      expect(screen.getByText(error_message)).toBeInTheDocument();
      expect(inAddress()).toEqual({ workflow: "flow-1", runId: RUN_ID });
    }
  );

  it.each(STOPPED)(
    "that ended as %s has its word and its reason, opened by address",
    async (status, word, error_message) => {
      api.record({ status, error_message });
      open(`?runId=${RUN_ID}`);

      expect(await screen.findByText(word)).toBeInTheDocument();
      expect(screen.getByText(error_message)).toBeInTheDocument();
      expect(screen.queryByText("Pending")).not.toBeInTheDocument();
    }
  );

  it("is red when one of its steps failed", async () => {
    api.record({}, [{}, { status: "error" }]);
    open(`?runId=${RUN_ID}`);

    expect((await screen.findByText("Completed")).className).toMatch(/red/);
  });

  it.each([
    [500, /Couldn’t load this run\./],
    [404, /This run was not found\./],
  ])(
    "says so when it cannot be read (%s), and keeps the way back",
    async (status, text) => {
      api.record();
      api.failsWith = (path) => (path.endsWith(RUN_ID) ? status : undefined);
      tree.read.mockRejectedValue(new Error("no tree"));
      open(`?runId=${RUN_ID}`);

      expect(await screen.findByText(text)).toBeInTheDocument();
      await userEvent.click(screen.getByRole("button", { name: "Back" }));

      expect(await selector(0)).toBeInTheDocument();
      expect(inAddress()).toEqual({});
    }
  );

  it("keeps the focus on Refresh, which waits until both reads have ended", async () => {
    api.record();
    tree.read.mockReturnValue(new Promise(() => {}));
    open(`?runId=${RUN_ID}`);
    await screen.findByText("Completed");
    const refresh = screen.getByRole("button", { name: "Refresh" });

    await userEvent.click(refresh);

    expect(refresh).toHaveAttribute("aria-disabled", "true");
    expect(refresh).toHaveFocus();
    expect(tree.read).toHaveBeenCalledTimes(1);
  });

  it("is read again, with its steps, on Refresh", async () => {
    api.record();
    open(`?runId=${RUN_ID}`);
    await screen.findByText("No Execution Steps");
    const refresh = screen.getByRole("button", { name: "Refresh" });
    await waitFor(() =>
      expect(refresh).toHaveAttribute("aria-disabled", "false")
    );
    const before = api.requests.length;

    await userEvent.click(refresh);

    await waitFor(() => expect(tree.read).toHaveBeenCalledTimes(2));
    expect(api.requests).toHaveLength(before + 1);
  });

  describe("and cannot be read, and neither can its steps", () => {
    const RUN = "Couldn’t load this run.";
    const STEPS = "Couldn’t load the steps of this run.";
    const messages = () =>
      screen.queryAllByText(/^Couldn’t load/).map((text) => text.textContent);

    beforeEach(() => {
      api.record();
      api.failsWith = () => 500;
      tree.read.mockRejectedValue(new Error("no tree"));
    });

    it("says it once, when both reads have ended", async () => {
      let answer = () => {};
      api.waitsFor = () => new Promise((resolve) => (answer = resolve));
      open(`?runId=${RUN_ID}`);
      await waitFor(() => expect(tree.read).toHaveBeenCalled());
      await act(async () => {});
      expect(messages()).toEqual([]);

      answer();

      await screen.findByText(RUN);
      expect(messages()).toEqual([RUN]);
    });

    it("reads both again with one press, and then moves the focus on", async () => {
      open(`?runId=${RUN_ID}`);
      const again = await screen.findByRole("button", { name: "Try again" });
      api.failsWith = () => undefined;
      tree.read.mockResolvedValue({
        run_id: RUN_ID,
        root_nodes: [],
        initial_state_ids: [],
      });

      await userEvent.click(again);

      expect(await screen.findByText("No Execution Steps")).toBeInTheDocument();
      expect(screen.getByText("Completed")).toBeInTheDocument();
      expect(messages()).toEqual([]);
      expect(screen.getByRole("heading", { name: /^Run ID:/ })).toHaveFocus();
    });

    it("keeps the focus on the button while its steps still fail", async () => {
      open(`?runId=${RUN_ID}`);
      const again = await screen.findByRole("button", { name: "Try again" });
      api.failsWith = () => undefined;

      await userEvent.click(again);

      expect(await screen.findByText(STEPS)).toBeInTheDocument();
      expect(messages()).toEqual([STEPS]);
      expect(screen.getByRole("button", { name: "Try again" })).toBe(again);
      expect(again).toHaveFocus();
    });
  });

  it("keeps the message and the focus until the next try has worked", async () => {
    api.record();
    tree.read.mockRejectedValueOnce(new Error("no tree"));
    open(`?runId=${RUN_ID}`);
    const again = await screen.findByRole("button", { name: "Try again" });
    let answer: (tree: unknown) => void = () => {};
    tree.read.mockReturnValue(new Promise((resolve) => (answer = resolve)));

    await userEvent.click(again);

    expect(
      screen.getByText("Couldn’t load the steps of this run.")
    ).toBeInTheDocument();
    expect(again).toHaveFocus();
    expect(again).toHaveTextContent("Trying again…");

    answer({ run_id: RUN_ID, root_nodes: [], initial_state_ids: [] });
    await waitFor(() =>
      expect(
        screen.queryByText("Couldn’t load the steps of this run.")
      ).not.toBeInTheDocument()
    );
  });

  it("says so when only its steps cannot be read, and tries again", async () => {
    api.record({ status: "cancelled", error_message: "Stopped by the user." });
    tree.read.mockRejectedValueOnce(new Error("no tree"));
    open(`?runId=${RUN_ID}`);

    expect(
      await screen.findByText("Couldn’t load the steps of this run.")
    ).toBeInTheDocument();
    expect(await screen.findByText("Cancelled")).toBeInTheDocument();
    expect(screen.getByRole("button", { name: "Back" })).toBeInTheDocument();
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("No Execution Steps")).toBeInTheDocument();
  });
});

/**
 * The list of runs, from the API's answer to the screen: every run with its
 * type, how it ended and why; what the filters ask for; and what the list does
 * when a read fails, a page is empty or another project is chosen.
 */

import { onlineManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_CONNECTION_MESSAGE } from "@/services/http-client";
import {
  api,
  OTHER_RUN_ID,
  renderWithQueries,
  RUN_ID,
} from "@/test/executionApiFixture";
import { textIsWiderThanItsPlace } from "@/test/textWidth";

const push = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
vi.mock("sonner", () => ({ toast }));

import { TestRunsList } from "./TestRunsList";

const RUNS = "/api/v1/execution/runs";
const AUTOMATIONS = "/api/v1/execution/runs/workflows";

type RecordedRun = NonNullable<Parameters<typeof api.record>[0]>;

const automation = (workflow_id: string | null, workflow_name: string | null) =>
  ({
    workflow_id,
    workflow_name,
    run_count: 1,
    last_run_at: "2026-12-29T08:00:00Z",
    last_ended_run: null,
    recent_runs: [],
    first_ended_run_at: null,
    long_pauses: [],
    active_run: null,
  }) satisfies (typeof api.automations)[number];

/** Records `count` runs with ids of their own, named "Run 1", "Run 2", … */
function recordRuns(count: number, fields: RecordedRun = {}, name = "Run") {
  for (let n = 1; n <= count; n++) {
    api.record({
      id: `${String(n).padStart(8, "0")}-0000-4000-8000-${(fields.project_id ?? "project-1").padStart(12, "0").replace(/[^0-9a-f]/g, "0")}`,
      run_name: `${name} ${n}`,
      ...fields,
    });
  }
}

const list = (projectId = "project-1") => (
  <TestRunsList projectId={projectId} runHref={(id) => `/testing/runs/${id}`} />
);
const showList = () => renderWithQueries(list());

/** The row of a run, by its name. */
const row = async (name: string) =>
  within((await screen.findByText(name)).closest("tr")!);

/** The requests for the list itself. */
const asked = () => api.requests.filter(({ pathname }) => pathname === RUNS);
const lastAsked = () => Object.fromEntries(asked().at(-1)!.searchParams);

async function choose(filter: string, option: string) {
  await userEvent.click(screen.getByRole("combobox", { name: filter }));
  await userEvent.click(await screen.findByRole("option", { name: option }));
}

/** The failure of the list alone. */
const listFailsWith = (reason: number | string) => {
  api.failsWith = (path) => (path === RUNS ? reason : undefined);
};

beforeEach(() => {
  api.reset();
  vi.resetAllMocks();
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  onlineManager.setOnline(true);
  vi.restoreAllMocks();
});

describe("the list of runs", () => {
  it.each([
    ["live_automation", "Automation"],
    ["qa_test", "QA test"],
    ["integration_test", "Integration test"],
    ["recording", "Recording"],
    ["debug", "Trial run"],
  ] as const)("shows a run of the type %s as %s", async (run_type, word) => {
    api.record({ run_type });
    showList();

    expect((await row("Order a book")).getByText(word)).toBeInTheDocument();
    expect(lastAsked()).not.toHaveProperty("run_type");
  });

  it("asks for one page, and gives each parameter once", async () => {
    showList();
    await waitFor(() => expect(asked()).toHaveLength(1));

    expect([...asked()[0]!.searchParams]).toEqual([
      ["project_id", "project-1"],
      ["limit", "10"],
      ["offset", "0"],
    ]);
  });

  it.each([
    ["completed", "Completed"],
    ["failed", "Failed"],
    ["timeout", "Timed out"],
    ["cancelled", "Cancelled"],
    ["running", "Running"],
    ["paused", "Paused"],
    ["pending", "Pending"],
  ] as const)("calls a run that was reported %s %s", async (status, word) => {
    api.record({ status });
    showList();

    const badge = (await row("Order a book")).getByText(word);
    expect(badge.className).not.toMatch(/green/);
  });

  it.each([
    [65, "1m 5s"],
    [null, "not finished"],
  ])("gives a duration of %s seconds as %s", async (seconds, text) => {
    api.record({ duration_seconds: seconds });
    showList();

    expect((await row("Order a book")).getByText(text)).toBeInTheDocument();
  });

  it("says how many steps failed, which was the first, and its error", async () => {
    api.record({}, [
      { action_name: "Log in" },
      { action_name: "Pay", status: "error", error_message: "No button" },
      ...Array.from({ length: 499 }, () => ({})),
    ]);
    showList();

    const run = await row("Order a book");
    expect(run.getByText("1 failed of 501")).toBeInTheDocument();
    expect(run.getByText("No button").closest("p")).toHaveTextContent(
      "First failed step: 2 of 501, Pay (Click): No button"
    );
    expect(run.getByText("Completed").className).toMatch(/red/);
  });

  it("gives the reason of a run that was stopped", async () => {
    api.record({ status: "cancelled", error_message: "Stopped by the user." }, [
      {},
    ]);
    showList();

    const run = await row("Order a book");
    expect(run.getByText("0 failed of 1")).toBeInTheDocument();
    expect(run.getByText("Stopped by the user.")).toBeInTheDocument();
  });

  it("says that a run that failed recorded no reason", async () => {
    api.record({ status: "failed" });
    showList();

    const run = await row("Order a book");
    expect(run.getByText("no steps")).toBeInTheDocument();
    expect(run.getByText("No reason was recorded.")).toBeInTheDocument();
  });

  it("gives no reason where nothing went wrong", async () => {
    api.record({}, [{}]);
    showList();

    expect(
      (await row("Order a book")).queryByText(/reason/)
    ).not.toBeInTheDocument();
  });

  it("counts the deficiencies of a run that has any", async () => {
    api.record({}, [{}], [{}, {}]);
    api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp" }, [{}]);
    showList();

    expect(
      (await row("Order a book")).getByText("2 deficiencies")
    ).toBeInTheDocument();
    expect(
      (await row("Order a lamp")).queryByText(/deficienc/)
    ).not.toBeInTheDocument();
  });

  it.each(["mock", "screenshot"])(
    "calls a run in the mode %s simulated",
    async (execution_mode) => {
      api.record({ configuration: { execution_mode } });
      showList();

      expect(
        (await row("Order a book")).getByText("Simulated")
      ).toBeInTheDocument();
    }
  );

  it("opens a run of its own set of pages from the keyboard", async () => {
    api.record();
    renderWithQueries(
      <TestRunsList
        projectId="project-1"
        runHref={(id) => `/projects/project-1/testing/runs/${id}`}
      />
    );
    const link = await screen.findByRole("link", { name: "Order a book" });
    expect(link).toHaveAttribute(
      "href",
      `/projects/project-1/testing/runs/${RUN_ID}`
    );

    // The three filters come first.
    for (let n = 0; n < 5 && document.activeElement !== link; n++) {
      await userEvent.tab();
    }
    expect(link).toHaveFocus();
    const opened = vi.fn((event: Event) => event.preventDefault());
    link.addEventListener("click", opened);
    await userEvent.keyboard("{Enter}");

    expect(opened).toHaveBeenCalledTimes(1);
  });

  it("opens a run by a click on its row, but not on what the row holds", async () => {
    api.record({ status: "failed", error_message: "x".repeat(1000) });
    textIsWiderThanItsPlace();
    showList();
    const run = await row("Order a book");

    await userEvent.click(run.getByRole("button", { name: "Show more" }));
    expect(push).not.toHaveBeenCalled();

    await userEvent.click(run.getByText("1m 5s"));
    expect(push).toHaveBeenCalledExactlyOnceWith(`/testing/runs/${RUN_ID}`);
  });
});

describe("the filters", () => {
  beforeEach(() => {
    api.automations = [
      automation("flow-1", "Order import"),
      automation(null, "Invoices"),
      // The runs that name no automation: the API has no filter for them.
      automation(null, null),
    ];
  });

  it.each([
    ["Completed", "completed"],
    ["Failed", "failed"],
    ["Timed out", "timeout"],
    ["Cancelled", "cancelled"],
    ["Running", "running"],
    ["Paused", "paused"],
    ["Pending", "pending"],
  ])("ask the API for the runs that are %s", async (option, status) => {
    showList();
    await choose("Status", option);

    await waitFor(() => expect(lastAsked()).toMatchObject({ status }));
  });

  it("ask the API for one type", async () => {
    showList();
    await choose("Type", "Trial run");

    await waitFor(() =>
      expect(lastAsked()).toMatchObject({ run_type: "debug" })
    );
  });

  it("ask the API for one automation, by its id or else by its name", async () => {
    showList();
    await waitFor(() =>
      expect(api.requests.map((url) => url.pathname)).toContain(AUTOMATIONS)
    );

    await userEvent.click(screen.getByRole("combobox", { name: "Automation" }));
    expect(
      (await screen.findAllByRole("option")).map((option) => option.textContent)
    ).toEqual(["All automations", "Order import", "Invoices"]);
    await userEvent.click(screen.getByRole("option", { name: "Order import" }));
    await waitFor(() =>
      expect(lastAsked()).toMatchObject({ workflow_id: "flow-1" })
    );
    expect(lastAsked()).not.toHaveProperty("workflow_name");

    await choose("Automation", "Invoices");
    await waitFor(() =>
      expect(lastAsked()).toMatchObject({ workflow_name: "Invoices" })
    );
    expect(lastAsked()).not.toHaveProperty("workflow_id");
  });

  it("tell automations with one name apart", async () => {
    api.automations = [
      automation("flow-1", "Order import"),
      automation(null, "Order import"),
      automation("flow-2", "Invoices"),
      automation("flow-3", "Invoices"),
    ];
    api.record({
      run_name: "With an id",
      workflow_metadata: {
        workflow_id: "flow-1",
        workflow_name: "Order import",
        total_states: 0,
        total_transitions: 0,
      },
    });
    showList();
    await waitFor(() =>
      expect(api.requests.map((url) => url.pathname)).toContain(AUTOMATIONS)
    );

    await userEvent.click(screen.getByRole("combobox", { name: "Automation" }));
    expect(
      (await screen.findAllByRole("option")).map((option) => option.textContent)
    ).toEqual([
      "All automations",
      "Order import",
      "Order import (no id)",
      "Invoices (flow-2)",
      "Invoices (flow-3)",
    ]);
    await userEvent.click(
      screen.getByRole("option", { name: "Order import (no id)" })
    );

    expect(
      await screen.findByText("No run fits these filters.")
    ).toBeInTheDocument();
    expect(lastAsked()).toMatchObject({
      workflow_name: "Order import",
      without_workflow_id: "true",
    });
  });

  it("say when the automations could not be read", async () => {
    api.failsWith = (path) => (path === AUTOMATIONS ? 500 : undefined);
    showList();

    await userEvent.click(screen.getByRole("combobox", { name: "Automation" }));

    expect(
      await screen.findByRole("option", {
        name: "Couldn't load the automations.",
      })
    ).toHaveAttribute("aria-disabled", "true");
  });

  it("start again at the first page", async () => {
    recordRuns(11);
    showList();
    await userEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByText("Run 11");

    await choose("Status", "Completed");

    await waitFor(() =>
      expect(lastAsked()).toMatchObject({ status: "completed", offset: "0" })
    );
    expect(await screen.findByText("Page 1 of 2")).toBeInTheDocument();
  });
});

describe("another project", () => {
  it("shows no row of the old one, and starts again", async () => {
    recordRuns(11, { status: "failed" });
    recordRuns(11, { project_id: "project-2" }, "Other run");
    const { rerender } = showList();
    await choose("Status", "Failed");
    await userEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByText("Run 11");
    api.waitsFor = () => new Promise(() => {});

    rerender(list("project-2"));

    expect(screen.queryByText("Run 11")).not.toBeInTheDocument();
    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(lastAsked()).toEqual({
      project_id: "project-2",
      limit: "10",
      offset: "0",
    });
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent(
      "All statuses"
    );
  });
});

describe("a list that cannot be read", () => {
  const FAILED = "Couldn’t load the runs.";
  const NONE = "No automation has run in this project yet.";

  it("says so without a connection, and reads itself when it is back", async () => {
    api.record();
    listFailsWith(NO_CONNECTION_MESSAGE);
    act(() => onlineManager.setOnline(false));
    showList();

    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    expect(screen.getByText(/no internet connection/)).toBeInTheDocument();
    expect(screen.queryByText(NONE)).not.toBeInTheDocument();

    api.failsWith = () => undefined;
    act(() => onlineManager.setOnline(true));

    expect(await screen.findByText("Order a book")).toBeInTheDocument();
    expect(screen.queryByText(FAILED)).not.toBeInTheDocument();
  });

  it("keeps rows, filters and page buttons when a refresh fails", async () => {
    recordRuns(11);
    const { client } = showList();
    await screen.findByText("Run 1");
    listFailsWith(500);

    await act(() => client.refetchQueries({ queryKey: ["testing", "runs"] }));

    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    expect(screen.getByText("Run 1")).toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Status" })).toBeVisible();
    expect(screen.getByText("Page 1 of 2")).toBeInTheDocument();
  });

  it("keeps filters and page buttons when the next page fails", async () => {
    recordRuns(11);
    showList();
    await screen.findByText("Run 1");
    listFailsWith(500);

    await userEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(await screen.findByText(FAILED)).toBeInTheDocument();
    // The rows of page 1 are not those of page 2.
    expect(screen.queryByText("Run 1")).not.toBeInTheDocument();
    expect(screen.getByRole("combobox", { name: "Status" })).toBeVisible();
    expect(screen.getByText("Page 2 of 2")).toBeInTheDocument();

    await userEvent.click(screen.getByRole("button", { name: "Previous" }));

    expect(await screen.findByText("Run 1")).toBeInTheDocument();
  });

  it("keeps the message while it tries again", async () => {
    recordRuns(11);
    showList();
    await screen.findByText("Run 1");
    listFailsWith(500);
    await userEvent.click(screen.getByRole("button", { name: "Next" }));
    await screen.findByText(FAILED);
    api.waitsFor = () => new Promise(() => {});

    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(
      await screen.findByRole("button", { name: "Trying again…" })
    ).toHaveFocus();
    expect(screen.getByText(FAILED)).toBeInTheDocument();
    expect(screen.queryByText("Run 1")).not.toBeInTheDocument();
  });

  it("puts the focus on its heading after a try that worked", async () => {
    api.record();
    listFailsWith(500);
    showList();
    const again = await screen.findByRole("button", { name: "Try again" });
    api.failsWith = () => undefined;

    await userEvent.click(again);

    expect(await screen.findByText("Order a book")).toBeInTheDocument();
    await waitFor(() =>
      expect(screen.getByRole("heading", { name: "Runs" })).toHaveFocus()
    );
  });

  it("keeps the last rows while another page is read", async () => {
    recordRuns(11);
    showList();
    await screen.findByText("Run 1");
    api.waitsFor = () => new Promise(() => {});

    await userEvent.click(screen.getByRole("button", { name: "Next" }));

    expect(screen.getByText("Run 1")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });
});

describe("a page without a run", () => {
  it("gives way to the last page that has one", async () => {
    recordRuns(11, { status: "running" });
    const { client } = showList();
    await choose("Status", "Running");
    await userEvent.click(await screen.findByRole("button", { name: "Next" }));
    await screen.findByText("Run 11");

    api.reset();
    recordRuns(10, { status: "running" });
    await act(() => client.refetchQueries({ queryKey: ["testing", "runs"] }));

    expect(await screen.findByText("Run 1")).toBeInTheDocument();
    expect(lastAsked()).toMatchObject({ status: "running", offset: "0" });
    expect(screen.queryByText(/No run fits/)).not.toBeInTheDocument();
  });

  it("says that no run fits, and clears the filters", async () => {
    api.record();
    showList();
    await screen.findByText("Order a book");
    await choose("Status", "Paused");
    await choose("Type", "Recording");

    expect(
      await screen.findByText("No run fits these filters.")
    ).toBeInTheDocument();
    await userEvent.click(
      screen.getByRole("button", { name: "Clear the filters" })
    );

    expect(await screen.findByText("Order a book")).toBeInTheDocument();
    expect(screen.getByRole("heading", { name: "Runs" })).toHaveFocus();
    expect(screen.getByRole("combobox", { name: "Status" })).toHaveTextContent(
      "All statuses"
    );
  });

  it("says that nothing has run in the project", async () => {
    showList();

    expect(
      await screen.findByText("No automation has run in this project yet.")
    ).toBeInTheDocument();
    expect(
      screen.queryByRole("button", { name: "Clear the filters" })
    ).not.toBeInTheDocument();
  });
});

describe("exporting a run of the list", () => {
  beforeEach(() => {
    const started_at = new Date(
      new Date().getFullYear(),
      0,
      2,
      22,
      10
    ).toISOString();
    api.record({ started_at });
    api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp", started_at });
  });
  const exportButton = (name: string) =>
    screen.findByRole("button", { name: `Export ${name}, 2 Jan 22:10` });

  it("names the run, cannot be started twice, and leaves the others alone", async () => {
    showList();
    const book = await exportButton("Order a book");
    const lamp = await exportButton("Order a lamp");
    api.requests = [];
    api.waitsFor = () => new Promise(() => {});

    await userEvent.click(book);

    expect(book).toHaveAttribute("aria-disabled", "true");
    expect(lamp).toHaveAttribute("aria-disabled", "false");
    await userEvent.click(book);
    expect(api.requests.map(({ pathname }) => pathname)).toEqual([
      `/api/v1/execution/runs/${RUN_ID}`,
    ]);
    // A click on the button is no click on the row, which opens the run.
    expect(push).not.toHaveBeenCalled();
  });

  it("says when it failed", async () => {
    showList();
    const button = await exportButton("Order a book");
    api.failsWith = () => 500;

    await userEvent.click(button);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledExactlyOnceWith(
        "Couldn't export the run.",
        expect.objectContaining({
          description: expect.stringContaining("isn't responding right now"),
        })
      )
    );
    expect(button).toBeEnabled();
  });
});

/**
 * A test run on the page, from the API's answers to the screen: what it says
 * of a run that was read, and what it says of a part that was not.
 */

import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  api,
  FAILED_READS,
  renderWithQueries,
  RUN_ID,
} from "@/test/executionApiFixture";

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);

import { TestRunDetails } from "./TestRunDetails";
import { NO_STATE } from "./utils";

/** One look for an image that found nothing, as the runner records it. */
const LOOK = {
  action_type: "find",
  action_name: "Find banner",
  status: "failed",
  duration_ms: 0,
} as const;

/** Every way a step can end but one: 2 succeeded, 1 failed. */
const STEPS = [
  { action_name: "Open shop" },
  { action_name: "Open menu", status: "skipped" as const },
  LOOK,
  {
    action_name: "Submit order",
    status: "failed" as const,
    error_message: "Element not found",
  },
  { action_name: "Open cart" },
];

const showRun = (runId = RUN_ID) =>
  renderWithQueries(<TestRunDetails runId={runId} />);

const openTab = (name: string) =>
  userEvent.click(screen.getByRole("tab", { name }));

const rows = () =>
  within(screen.getByRole("tabpanel")).getAllByRole("listitem");

/** The steps are read after the run; its failed step carries this error. */
const stepsAreRead = () => screen.findAllByText("Element not found");

/** Fails the requests for one list of the run. */
const failList = (list: string, reason: number | string = 500) => {
  api.failsWith = (path) => (path.endsWith(list) ? reason : undefined);
};
const answerAll = () => {
  api.failsWith = () => undefined;
};

beforeEach(() => api.reset());

describe("a run that was read", () => {
  it("says what was reported, how the steps ended and which failed first", async () => {
    api.record({}, STEPS);
    showRun();

    expect(
      await screen.findByText(
        "2 succeeded, 1 failed, 1 skipped, 1 image search found nothing, of 5 steps"
      )
    ).toBeInTheDocument();
    expect(screen.getByText(/^First failed step/)).toHaveTextContent(
      "First failed step: 4 of 5, Submit order (Click): Element not found"
    );
    // A run that ended with a failed step: not a green word on its own.
    expect(screen.getByText("Completed").className).toMatch(/red/);
  });

  it("numbers its steps, so that the first failed one can be found", async () => {
    api.record({}, STEPS);
    showRun();
    await stepsAreRead();

    expect(rows()).toHaveLength(5);
    const row = within(rows()[3]!);
    expect(row.getByText("4")).toBeInTheDocument();
    expect(row.getByText("Failed")).toBeInTheDocument();
    expect(row.getByText("Submit order")).toBeInTheDocument();
    expect(row.getByText("Element not found")).toBeInTheDocument();
  });

  it("keeps a long error short in the summary and whole in its row", async () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
    api.record({}, [{ status: "failed", error_message: lines.join("\n") }]);
    showRun();

    const summary = await screen.findByText(/^First failed step: 1 of 1/);
    expect(summary).toHaveTextContent(/line 3…$/);
    expect(rows()[0]).toHaveTextContent(/line 40$/);
  });

  it("does not mark a skipped step or a look that found nothing as failed", async () => {
    api.record({}, STEPS);
    showRun();
    await stepsAreRead();

    expect(within(rows()[1]!).getByText("skipped")).toBeInTheDocument();
    expect(within(rows()[2]!).getByText("found nothing")).toBeInTheDocument();
    for (const row of [rows()[1]!, rows()[2]!]) {
      expect(within(row).queryByText("Failed")).not.toBeInTheDocument();
    }
  });

  it("has no failed step when only a look for an image found nothing", async () => {
    api.record({}, [{ action_name: "Open shop" }, LOOK]);
    showRun();

    expect(
      await screen.findByText(
        "1 succeeded, 0 failed, 1 image search found nothing, of 2 steps"
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/^First failed step/)).not.toBeInTheDocument();
    expect(screen.getByText("Completed").className).not.toMatch(/red|green/);
  });

  it("stands on the page before its steps are read", async () => {
    api.record({}, STEPS, [{}]);
    api.waitsFor = (path) =>
      path.endsWith("/actions") ? new Promise(() => {}) : undefined;
    showRun();

    expect(await screen.findByText("Order a book")).toBeInTheDocument();
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText("2 of 5 steps succeeded")).toBeInTheDocument();
    expect(
      within(screen.getByRole("tabpanel")).getByText("Loading…")
    ).toBeInTheDocument();
  });

  it.each([
    [65, "1m 5s"],
    [null, "not finished"],
  ])("gives a duration of %s seconds as %s", async (seconds, text) => {
    api.record({ duration_seconds: seconds });
    showRun();

    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it("gives the number of deficiencies that the API counted", async () => {
    // The list is read a moment later and can be ahead of the count.
    api.record({ stats: { total_issues: 0 } }, [], [{}, {}]);
    showRun();

    const tile = (await screen.findByText("Deficiencies", { selector: "div" }))
      .parentElement!;
    await waitFor(() => expect(tile).toHaveTextContent("Deficiencies0"));
  });

  it("lists every deficiency", async () => {
    api.record(
      {},
      [],
      [
        { title: "Button overlaps the total", severity: "critical" },
        { title: "Cart is empty", severity: "low" },
      ]
    );
    showRun();
    await screen.findByText("Order a book");
    await openTab("Deficiencies");

    await waitFor(() => expect(rows()).toHaveLength(2));
    expect(rows()[0]).toHaveTextContent("Button overlaps the total");
    expect(rows()[0]).toHaveTextContent("Critical");
  });

  it("leaves out what was not recorded instead of naming it", async () => {
    api.record(
      {},
      [{ duration_ms: 0, to_state: null }],
      [{ state_name: null }]
    );
    showRun();
    await waitFor(() => expect(rows()[0]).toHaveTextContent("Step 1"));

    expect(rows()[0]).not.toHaveTextContent("0ms");
    await openTab("Deficiencies");
    await waitFor(() => expect(rows()[0]).toHaveTextContent("Issue 1"));
    expect(rows()[0]).not.toHaveTextContent("State:");
    await openTab("States");
    expect(await screen.findByText(NO_STATE)).toBeInTheDocument();
  });

  it("says that it found no deficiency", async () => {
    api.record();
    showRun();
    await screen.findByText("Order a book");
    await openTab("Deficiencies");

    expect(
      await screen.findByText("No deficiencies found in this test run")
    ).toBeInTheDocument();
  });
});

it("calls its steps by one name, in the tab and above the list", async () => {
  api.record({}, STEPS);
  showRun();

  expect(await screen.findByRole("tab", { name: "Steps" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  expect(
    within(screen.getByRole("tabpanel")).getByText("Steps")
  ).toBeInTheDocument();
  expect(screen.queryByText(/transition/i)).not.toBeInTheDocument();
});

describe("the coverage of a run", () => {
  const coverage = {
    coverage_percentage: 80,
    states_covered: 8,
    states_total: 10,
    transitions_covered: 0,
    transitions_total: 0,
  };

  it.each([
    ["a total was recorded", coverage, ["80.0%", "8 / 10 states"]],
    [
      "no total was recorded",
      { ...coverage, coverage_percentage: 0, states_total: 0 },
      ["States visited: 8 (total not recorded)"],
    ],
    // Its steps still tell which states it visited.
    ["nothing was recorded", null, ["States visited: 2 (total not recorded)"]],
  ])("heads its tab when %s", async (_what, recorded, texts) => {
    api.record({ coverage: recorded }, STEPS);
    showRun();
    await stepsAreRead();
    await openTab("States");

    const tab = within(screen.getByRole("tabpanel"));
    for (const text of texts) expect(tab.getByText(text)).toBeInTheDocument();
    expect(
      tab.getByText(
        "A state is a part of your application's screen that the automation recognises."
      )
    ).toBeInTheDocument();
    const states = tab.getByRole("list", { name: "States" });
    expect(within(states).getByText("Cart")).toBeInTheDocument();
    // Only a step's goal is listed; the run began in "Home".
    expect(within(states).queryByText("Home")).not.toBeInTheDocument();
    expect(
      tab.getByText(/^How many steps ended in each state\. A state can be/)
    ).toBeInTheDocument();
  });

  it.each([
    [[300, 0], "Avg: 300ms"],
    [[0], null],
  ])("averages the recorded durations of %j ms", async (durations, average) => {
    api.record(
      {},
      durations.map((duration_ms) => ({ duration_ms }))
    );
    showRun();
    await screen.findByText("Order a book");
    await openTab("States");

    // The arrows of the graph are a list, too.
    const states = await screen.findByRole("list", { name: "States" });
    const state = within(states).getByRole("listitem");
    expect(/Avg.*ms/.exec(state.textContent ?? "")?.[0] ?? null).toBe(average);
  });

  it("stands also when the steps cannot be read, if the run recorded it", async () => {
    api.record({ coverage }, STEPS);
    failList("/actions");
    showRun();
    await screen.findByText("Order a book");
    await openTab("States");

    const tab = within(screen.getByRole("tabpanel"));
    expect(await tab.findByText("Couldn’t load the steps.")).toBeVisible();
    expect(tab.getByText("80.0%")).toBeInTheDocument();
  });

  it("is no part of the summary, and neither is a success rate", async () => {
    api.record({ coverage }, STEPS);
    showRun();
    await stepsAreRead();

    expect(screen.queryByText("Coverage")).not.toBeInTheDocument();
    expect(screen.queryByText("Success Rate")).not.toBeInTheDocument();
    expect(screen.queryByText(/%/)).not.toBeInTheDocument();
  });
});

describe("a run that cannot be shown", () => {
  it("says that it is loading", () => {
    api.record();
    api.waitsFor = () => new Promise(() => {});
    showRun();

    expect(screen.getByRole("status")).toHaveTextContent("Loading…");
  });

  it.each([
    ["nobody has", RUN_ID],
    ["that is no run id", "latest"],
  ])("was not found under an id %s", async (_which, id) => {
    showRun(id);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This run was not found. The link may be wrong, the run may have been deleted, or its project may not be shared with you."
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it.each(FAILED_READS)("says why after a %s", async (reason, cause) => {
    api.record({}, STEPS);
    api.failsWith = () => reason;
    showRun();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Couldn’t load this run.${cause}`
    );
    expect(
      screen.getByRole("button", { name: "Try again" })
    ).toBeInTheDocument();
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it("is there with all its parts after one press on Try again", async () => {
    api.record({}, STEPS, [{}]);
    api.failsWith = () => 500;
    showRun();
    const tryAgain = await screen.findByRole("button", { name: "Try again" });

    answerAll();
    await userEvent.click(tryAgain);

    expect(await screen.findByText("Order a book")).toBeInTheDocument();
    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    await openTab("Deficiencies");
    expect(rows()).toHaveLength(1);
  });
});

describe("a run on the page whose next reading fails", () => {
  it("stays, under the notice", async () => {
    api.record({}, STEPS, [{}]);
    const { client } = showRun();
    await stepsAreRead();

    api.failsWith = () => 500;
    await act(() => client.refetchQueries());

    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("Couldn’t load this run.");
    const name = screen.getByText("Order a book");
    expect(notice.compareDocumentPosition(name)).toBe(
      Node.DOCUMENT_POSITION_FOLLOWING
    );
    expect(screen.getByText("Completed")).toBeInTheDocument();
    expect(screen.getByText(/^First failed step: 4 of 5/)).toBeInTheDocument();
    expect(rows()).toHaveLength(5);
  });
});

describe("a run with a list that cannot be read", () => {
  it.each([
    ["/actions", "the steps", "Steps"],
    ["/actions", "the steps", "States"],
    ["/issues", "the deficiencies", "Deficiencies"],
  ])(
    "keeps the rest when %s fails, and says so for %s under %s",
    async (list, what, tab) => {
      api.record({}, STEPS, [{}, {}]);
      failList(list);
      showRun();
      await screen.findByText("Order a book");
      await openTab(tab);

      const panel = within(screen.getByRole("tabpanel"));
      expect(await panel.findByText(`Couldn’t load ${what}.`)).toBeVisible();
      expect(screen.getByText("Completed")).toBeInTheDocument();
      expect(screen.getByText("1m 5s")).toBeInTheDocument();
      expect(screen.getByText("2")).toBeInTheDocument();
      expect(screen.getByText(/of 5 steps/)).toBeInTheDocument();
      // An unread list is not an empty one.
      expect(screen.queryByText(/^No /)).not.toBeInTheDocument();
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
    }
  );

  it("reads that list again, and nothing else", async () => {
    api.record({}, STEPS);
    failList("/actions");
    showRun();
    const tryAgain = await screen.findByRole("button", { name: "Try again" });

    answerAll();
    api.requests = [];
    await userEvent.click(tryAgain);

    await waitFor(() => expect(rows()).toHaveLength(5));
    expect(api.requests.map(({ pathname }) => pathname)).toEqual([
      `/api/v1/execution/runs/${RUN_ID}/actions`,
    ]);
  });

  it("keeps the rows it had when they are read again", async () => {
    api.record({}, STEPS);
    const { client } = showRun();
    await stepsAreRead();

    failList("/actions");
    await act(() => client.refetchQueries());

    expect(await screen.findByText("Couldn’t load the steps.")).toBeVisible();
    expect(rows()).toHaveLength(5);
  });
});

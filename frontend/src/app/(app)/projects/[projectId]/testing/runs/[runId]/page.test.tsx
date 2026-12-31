/**
 * The page of one test run as a whole. The page, its hooks and the testing
 * service are the real ones; only the HTTP client below them is a stand-in.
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

import {
  describeGoingRun,
  describeRunDetails,
  describeStateGraph,
} from "@/test/runPageCases";
import { NO_STATE } from "@/components/testing/utils";

const address = vi.hoisted(() => ({ projectId: "project-1", runId: "" }));
/** What the gate around the pages of a selected project goes by. */
const browser = vi.hoisted(() => ({
  projects: {} as { data?: { id: string }[]; error: Error | null },
  selectedProject: null as string | null,
}));
const push = vi.hoisted(() => vi.fn());
const toast = vi.hoisted(() => ({ error: vi.fn() }));

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useParams: () => address,
  useSearchParams: () => new URLSearchParams(),
}));
vi.mock("sonner", () => ({ toast }));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({ isLoading: false, ...browser.projects }),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: browser.selectedProject, states: [] }),
}));
vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);

import TestRunDetailPage from "./page";

type Recorded = Parameters<typeof api.record>;
type Run = Recorded[0];
type Step = NonNullable<Recorded[1]>[number];

const OPENED: Step = { action_name: "Open cart" };
const SKIPPED: Step = {
  action_name: "Enter voucher",
  action_type: "type",
  status: "skipped",
  duration_ms: 0,
};
/** One look for an image that found nothing, as the runner records it. */
const LOOK: Step = {
  action_name: "Find banner",
  action_type: "find",
  status: "failed",
  duration_ms: 0,
};
const FAILED: Step = {
  action_name: "Submit order",
  status: "failed",
  error_message: "Element not found",
};

/** Records a run whose own counts differ from its rows, to tell them apart. */
const record = (
  run: Run = {},
  steps: Step[] = [OPENED, SKIPPED, LOOK, FAILED],
  issues: Recorded[2] = [{}, {}]
) =>
  api.record(
    {
      stats: {
        total_actions: 9,
        successful_actions: 5,
        failed_actions: 2,
        skipped_actions: 1,
        timeout_actions: 1,
        total_issues: 7,
        total_screenshots: 0,
      },
      ...run,
    },
    steps,
    issues
  );

const everyReadFails = () => (api.failsWith = () => 500);
const listFails = (list: "actions" | "issues") =>
  (api.failsWith = (path) => (path.endsWith(`/${list}`) ? 500 : undefined));
const apiIsBack = () => (api.failsWith = () => undefined);

/** Holds back the answers to these paths until the test lets them go. */
function holdBack(paths: RegExp) {
  let letGo = () => {};
  const held = new Promise<void>((resolve) => (letGo = resolve));
  api.waitsFor = (path) => (paths.test(path) ? held : undefined);
  return { letGo: () => act(async () => letGo()) };
}

function openPage(runId = RUN_ID) {
  address.runId = runId;
  const { client } = renderWithQueries(<TestRunDetailPage />);
  // What the page does by itself when the reader comes back to its tab.
  return { readAgain: () => act(() => client.refetchQueries()) };
}

const openTab = async (name: RegExp) =>
  userEvent.click(await screen.findByRole("tab", { name }));

const buttons = () =>
  screen.getAllByRole("button").map(({ textContent }) => textContent);

const tryAgain = () => screen.getByRole("button", { name: "Try again" });

const rowsOf = (list: "Steps" | "States" | "Deficiencies") =>
  within(screen.getByRole("list", { name: list })).getAllByRole("listitem");

const failedStepLine = () =>
  screen.getByText(/^First failed step:/, { selector: "p" });

beforeEach(() => {
  api.reset();
  toast.error.mockReset();
  push.mockReset();
  browser.projects = { data: [{ id: "project-1" }], error: null };
  browser.selectedProject = "project-1";
});

describeGoingRun(() => openPage());
describeStateGraph(() => openPage());
describeRunDetails(() => openPage());

it("calls its steps by one name, in the tab and above the list", async () => {
  record();
  openPage();

  expect(await screen.findByRole("tab", { name: "Steps" })).toHaveAttribute(
    "aria-selected",
    "true"
  );
  const panel = within(screen.getByRole("tabpanel"));
  expect(panel.getByText("Steps")).toBeVisible();
  expect(screen.queryByText(/timeline/i)).not.toBeInTheDocument();
});

it("shows every step and deficiency of a run longer than one page of the API", async () => {
  // The API gives at most 500 steps and 100 deficiencies at a time.
  const steps = Array.from({ length: 501 }, (_, index) =>
    index === 500 ? FAILED : OPENED
  );
  record({}, steps, Array(101).fill({}));
  openPage();

  expect(
    await screen.findByText("500 succeeded, 1 failed, of 501 steps")
  ).toBeVisible();
  expect(failedStepLine()).toHaveTextContent(/^First failed step: 501 of 501,/);
  expect(rowsOf("Steps")).toHaveLength(501);
  await openTab(/^Deficiencies/);
  expect(rowsOf("Deficiencies")).toHaveLength(101);
});

it("leaves out what was not recorded instead of naming it", async () => {
  api.record({}, [{ duration_ms: 0, to_state: null }], [{ state_name: null }]);
  openPage();
  await screen.findByRole("list", { name: "Steps" });

  const [step] = rowsOf("Steps");
  expect(step).not.toHaveTextContent("0ms");
  await userEvent.click(within(step!).getByRole("button"));
  expect(step).toHaveTextContent("Durationnot recorded, or under 1ms");
  await openTab(/^Deficiencies/);
  expect(rowsOf("Deficiencies")[0]).not.toHaveTextContent("State:");
  await openTab(/^States$/);
  expect(await screen.findByText(NO_STATE)).toBeVisible();
});

it.each([
  ["a run", () => record()],
  ["a run that is not there", () => {}],
])("leads from %s back to the runs of the project", async (_what, given) => {
  given();
  openPage();

  await userEvent.click(await screen.findByRole("button", { name: "Back" }));

  expect(push).toHaveBeenCalledExactlyOnceWith(
    "/projects/project-1/testing/runs"
  );
});

describe("while something is still read", () => {
  it("says that the run is loading", () => {
    record();
    holdBack(/./);
    openPage();

    expect(screen.getByText(/^Loading/)).toBeVisible();
    expect(buttons()).toEqual(["Back"]);
  });

  it("shows the run with its own counts before its lists are there", async () => {
    record();
    const { letGo } = holdBack(/\/(actions|issues)$/);
    openPage();

    expect(await screen.findByText("Order a book")).toBeVisible();
    expect(screen.getByText("Completed")).toBeVisible();
    expect(screen.getByText("5 of 9 steps succeeded")).toBeVisible();
    expect(screen.getByRole("tab", { name: "Deficiencies (7)" })).toBeVisible();
    expect(screen.getByText("Loading…")).toBeVisible();

    await letGo();

    await waitFor(() => expect(rowsOf("Steps")).toHaveLength(4));
    expect(screen.getByRole("tab", { name: "Deficiencies (7)" })).toBeVisible();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });
});

describe("a run that cannot be shown", () => {
  it.each([
    ["the API has no such run", RUN_ID],
    ["the address holds no run id", "latest"],
  ])("was not found when %s", async (_cause, runId) => {
    openPage(runId);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "This run was not found. The link may be wrong, the run may have been deleted, or its project may not be shared with you."
    );
    expect(
      screen.getByRole("link", { name: "Back to the runs" })
    ).toHaveAttribute("href", "/projects/project-1/testing/runs");
    expect(buttons()).toEqual(["Back"]);
    expect(screen.queryByRole("tab")).not.toBeInTheDocument();
  });

  it.each(FAILED_READS)("could not be loaded: %s", async (reason, cause) => {
    record();
    api.failsWith = () => reason;
    openPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load this run."
    );
    expect(screen.getByText(cause)).toBeVisible();
    expect(tryAgain()).toBeEnabled();
    expect(screen.queryByText(/not found/)).not.toBeInTheDocument();
  });

  it("comes with its lists after one press of Try again", async () => {
    record();
    everyReadFails();
    openPage();
    await screen.findByRole("alert");
    apiIsBack();
    const { letGo } = holdBack(/./);

    await userEvent.click(tryAgain());

    expect(
      await screen.findByRole("button", { name: "Trying again…" })
    ).toHaveAttribute("aria-disabled", "true");
    expect(screen.getByRole("alert")).toBeVisible();

    await letGo();

    expect(await screen.findByText("Order a book")).toBeVisible();
    await waitFor(() => expect(rowsOf("Steps")).toHaveLength(4));
    expect(screen.getByRole("tab", { name: "Deficiencies (7)" })).toBeVisible();
    expect(screen.queryByText(/Couldn’t load/)).not.toBeInTheDocument();
  });
});

describe("a run on screen", () => {
  it("stays when a later read fails, with the notice above it", async () => {
    record();
    const { readAgain } = openPage();
    await waitFor(() => expect(rowsOf("Steps")).toHaveLength(4));
    everyReadFails();

    await readAgain();

    const notice = await screen.findByRole("alert");
    expect(notice).toHaveTextContent("Couldn’t load this run.");
    expect(
      notice.compareDocumentPosition(screen.getByText("Order a book")) &
        Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(rowsOf("Steps")).toHaveLength(4);
    expect(screen.getByRole("tab", { name: "Deficiencies (7)" })).toBeVisible();
  });

  it("stays when its steps cannot be loaded, which can be tried again", async () => {
    record();
    listFails("actions");
    openPage();

    expect(await screen.findByText("Couldn’t load the steps.")).toBeVisible();
    expect(screen.getByText("Order a book")).toBeVisible();
    expect(screen.getByText("Completed")).toBeVisible();
    expect(screen.getByText("5 of 9 steps succeeded")).toBeVisible();
    expect(screen.queryByText(/No step/)).not.toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();

    apiIsBack();
    await userEvent.click(tryAgain());

    await waitFor(() => expect(rowsOf("Steps")).toHaveLength(4));
    expect(screen.queryByText(/Couldn’t load/)).not.toBeInTheDocument();
    // Only what was missing is read again.
    expect(api.requests.map(({ pathname }) => pathname).sort()).toEqual([
      `/api/v1/execution/runs/${RUN_ID}`,
      `/api/v1/execution/runs/${RUN_ID}/actions`,
      `/api/v1/execution/runs/${RUN_ID}/actions`,
      `/api/v1/execution/runs/${RUN_ID}/issues`,
    ]);
  });

  it("stays when its deficiencies cannot be loaded, which can be tried again", async () => {
    record();
    listFails("issues");
    openPage();

    expect(await screen.findByText("Order a book")).toBeVisible();
    await waitFor(() => expect(rowsOf("Steps")).toHaveLength(4));
    await openTab(/^Deficiencies \(7\)$/);
    expect(
      await screen.findByText("Couldn’t load the deficiencies.")
    ).toBeVisible();
    expect(screen.queryByText(/No deficiencies/)).not.toBeInTheDocument();

    apiIsBack();
    await userEvent.click(tryAgain());

    await waitFor(() => expect(rowsOf("Deficiencies")).toHaveLength(2));
    expect(screen.getByRole("tab", { name: "Deficiencies (7)" })).toBeVisible();
    expect(screen.queryByText(/Couldn’t load/)).not.toBeInTheDocument();
  });

  it("stays when its file cannot be made, which a toast says", async () => {
    record();
    openPage();
    const button = await screen.findByRole("button", { name: "Export" });
    everyReadFails();

    await userEvent.click(button);

    await waitFor(() =>
      expect(toast.error).toHaveBeenCalledWith("Couldn't export the run.", {
        description:
          "The service that holds this information isn't responding right now. Try again in a few minutes.",
      })
    );
    expect(screen.getByText("Order a book")).toBeVisible();
  });
});

describe("the summary of a run", () => {
  it("names the first step that failed, and no look that found nothing", async () => {
    record();
    openPage();

    expect(
      await screen.findByText(
        "1 succeeded, 1 failed, 1 skipped, 1 image search found nothing, of 4 steps"
      )
    ).toBeVisible();
    expect(failedStepLine()).toHaveTextContent(
      "First failed step: 4 of 4, Submit order (Click): Element not found"
    );
    expect(screen.getByText("Completed")).toHaveClass("text-red-300");
  });

  it("counts no failed step when a look found nothing", async () => {
    record({}, [OPENED, LOOK, OPENED]);
    openPage();

    expect(
      await screen.findByText(
        "2 succeeded, 0 failed, 1 image search found nothing, of 3 steps"
      )
    ).toBeVisible();
    expect(screen.queryByText(/First failed step/)).not.toBeInTheDocument();
    expect(screen.getByText("Completed")).not.toHaveClass("text-red-300");
  });

  it("gives the reason of a run that ran out of time", async () => {
    record({ status: "timeout", error_message: "No answer for 60 s" }, [
      OPENED,
    ]);
    openPage();

    expect(await screen.findByText("No answer for 60 s")).toBeVisible();
    expect(screen.getByText("Timed out")).toBeVisible();
    expect(
      screen.getByText(/The last recorded step is 1, Open cart \(Click\)/)
    ).toBeVisible();
  });

  it("says that a run that is still going is not finished", async () => {
    record({ status: "running", ended_at: null, duration_seconds: null }, [
      OPENED,
      OPENED,
    ]);
    openPage();

    expect(await screen.findByText("Running")).toBeVisible();
    expect(screen.getByText("not finished")).toBeVisible();
    expect(
      await screen.findByText("2 succeeded, 0 failed, of 2 steps")
    ).toBeVisible();
  });

  it("gives the duration and the deficiencies, also when there are none", async () => {
    record({ stats: { total_issues: 0 } }, [OPENED], []);
    openPage();

    expect(await screen.findByText("1m 5s")).toBeVisible();
    expect(
      await screen.findByRole("tab", { name: "Deficiencies (0)" })
    ).toBeVisible();
    expect(
      screen.getByText("Deficiencies", { selector: "div" }).parentElement
    ).toHaveTextContent("Deficiencies0");
  });
});

describe("the list of steps", () => {
  it("numbers and names every step, and marks only a failed one red", async () => {
    record({}, [
      OPENED,
      SKIPPED,
      LOOK,
      FAILED,
      { action_name: "Close cart", status: "pending" },
    ]);
    openPage();
    await screen.findByText("Open cart");

    const rows = rowsOf("Steps");
    expect(rows.map((row) => row.textContent)).toEqual([
      expect.stringMatching(/^1Succeeded\s*Open cart\s*Click/),
      expect.stringMatching(/^2skipped\s*Enter voucher\s*Type/),
      expect.stringMatching(/^3found nothing\s*Find banner\s*Find/),
      expect.stringMatching(/^4Failed\s*Submit order\s*Click/),
      expect.stringMatching(/^5pending\s*Close cart\s*Click/),
    ]);
    expect(
      rows.map((row) => /\b(red|green)\b/.exec(row.className)?.[0] ?? "neutral")
    ).toEqual(["green", "neutral", "neutral", "red", "neutral"]);
  });

  it("opens a step with its whole error, which the summary cuts off", async () => {
    const lines = Array.from({ length: 40 }, (_, index) => `line ${index + 1}`);
    record({}, [
      { ...FAILED, error_message: lines.join("\n"), to_state: null },
    ]);
    openPage();
    const row = await screen.findByRole("button", { name: /Submit order/ });
    expect(failedStepLine()).toHaveTextContent(/: line 1 line 2 line 3…$/);
    expect(screen.queryByText(/line 40/)).not.toBeInTheDocument();

    await userEvent.click(row);

    expect(row).toHaveAttribute("aria-expanded", "true");
    const [opened] = rowsOf("Steps");
    expect(opened).toHaveTextContent("From StateHome");
    expect(opened).toHaveTextContent("To Statenot recorded");
    expect(opened?.querySelector("pre")).toHaveTextContent(lines.join(" "));
    // red-400 has 4.3:1 on this ground, and 4.5:1 is the least.
    expect(within(opened!).getByText("Error")).toHaveClass("text-red-300");
  });

  it("says when no step was recorded", async () => {
    record({}, []);
    openPage();

    expect(await screen.findByText("No step was recorded.")).toBeVisible();
  });
});

it("has no small grey text on its lighter cards", async () => {
  // `muted-foreground` has 4.0:1 on `bg-muted`, and 4.5:1 is the least.
  record({ coverage: null });
  openPage();
  const greys = () =>
    [
      ...document.body.querySelectorAll('[class*="text-muted-foreground"]'),
    ].filter(
      (element) =>
        element.closest("[data-slot=card].bg-muted") !== null &&
        element.tagName !== "svg"
    );

  await screen.findByRole("list", { name: "Steps" });
  expect(greys()).toEqual([]);
  for (const tab of screen.getAllByRole("tab")) {
    expect(tab.className).not.toContain("text-muted-foreground");
  }
  await openTab(/^States$/);
  await screen.findByRole("list", { name: "States" });
  expect(greys()).toEqual([]);
  await openTab(/^Deficiencies/);
  const list = await screen.findByRole("list", { name: "Deficiencies" });
  expect(greys()).toEqual([]);
  // The component's own colour is the same grey.
  expect(screen.getByText("Deficiencies found in this run")).toHaveClass(
    "text-text-secondary"
  );
  expect(list).toBeInTheDocument();
});

describe("the coverage of a run", () => {
  const recorded = (covered: number, total: number) => ({
    coverage_percentage: total ? (100 * covered) / total : 0,
    states_covered: covered,
    states_total: total,
    transitions_covered: 0,
    transitions_total: 0,
  });
  const EXPLANATION =
    "A state is a part of your application's screen that the automation recognises.";

  it("is a share of all states when their number was recorded", async () => {
    record({ coverage: recorded(8, 10) });
    openPage();
    await openTab(/^States$/);

    expect(await screen.findByText("80.0%")).toBeVisible();
    expect(screen.getByText("8 / 10 states")).toBeVisible();
    expect(screen.getByText(EXPLANATION)).toBeVisible();
    expect(rowsOf("States")).toHaveLength(1);
  });

  it.each([
    [[300, 0], "Avg: 300ms"],
    [[0], null],
  ])("averages the recorded durations of %j ms", async (durations, average) => {
    record(
      {},
      durations.map((duration_ms) => ({ duration_ms }))
    );
    openPage();
    await openTab(/^States$/);
    await screen.findByRole("list", { name: "States" });

    const [state] = rowsOf("States");
    expect(/Avg.*ms/.exec(state?.textContent ?? "")?.[0] ?? null).toBe(average);
  });

  it.each([
    ["the runner sent no total", recorded(4, 0), 4],
    ["the run recorded no coverage", null, 2],
  ])("has no percentage when %s", async (_cause, coverage, visited) => {
    record({ coverage });
    openPage();
    await openTab(/^States$/);

    expect(
      await screen.findByText(`States visited: ${visited} (total not recorded)`)
    ).toBeVisible();
    expect(screen.getByText(EXPLANATION)).toBeVisible();
    // The state the run began in is counted above, and no step ended in it.
    expect(
      screen.getByText(/^How many steps ended in each state\. A state can be/)
    ).toBeVisible();
    expect(screen.queryByText("0.0%")).not.toBeInTheDocument();
  });

  it.each([
    ["is what the run recorded", recorded(8, 10), ["8 / 10 states"]],
    ["is no made-up number", null, []],
  ])("%s when the steps cannot be loaded", async (_name, coverage, shown) => {
    record({ coverage });
    listFails("actions");
    openPage();
    await openTab(/^States$/);

    expect(await screen.findByText("Couldn’t load the steps.")).toBeVisible();
    expect(
      screen
        .queryAllByText(/\d+ states$|^States visited/)
        .map((element) => element.textContent)
    ).toEqual(shown);
    expect(screen.queryByText(NO_STATE)).not.toBeInTheDocument();
  });
});

describe("whatever the browser remembers of projects", () => {
  it("shows the run when no project is selected", async () => {
    browser.selectedProject = null;
    record();
    openPage();

    expect(await screen.findByText("Order a book")).toBeVisible();
    expect(screen.queryByText("No project selected")).not.toBeInTheDocument();
  });

  it("names the cause when the projects cannot be read either", async () => {
    browser.projects = { error: new Error("GET /api/v1/projects failed: 500") };
    browser.selectedProject = null;
    everyReadFails();
    openPage();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load this run."
    );
    expect(
      screen.getByText(/^The service that holds this information isn't/)
    ).toBeVisible();
    expect(tryAgain()).toBeEnabled();
    expect(screen.queryByText("No projects yet")).not.toBeInTheDocument();
  });
});

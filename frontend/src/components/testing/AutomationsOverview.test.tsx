/**
 * The dashboard, from the API's answer to the screen: which automations need
 * someone and why, how their last runs ended, which ones have not run, and
 * what it says when it does not know.
 */

import { focusManager } from "@tanstack/react-query";
import { act, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import type { AutomationSummary } from "@/services/automation-overview";
import { api, renderWithQueries } from "@/test/executionApiFixture";
import { textIsWiderThanItsPlace } from "@/test/textWidth";

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);

import { globalPaths } from "./paths";
import { TestingDashboard } from "./TestingDashboard";

const AUTOMATIONS = "/api/v1/execution/runs/workflows";
const FAILING_STEPS = "/api/v1/execution/analytics/reliability";
const ISSUES = "/api/v1/execution/issues";

/** Wednesday, in the reader's own time. */
const NOW = new Date(2026, 11, 30, 9, 14);

type Ended = AutomationSummary["recent_runs"][number];
type LastRun = NonNullable<AutomationSummary["last_ended_run"]>;

/** So many days ago at 22:10; 1 is last night. */
const night = (daysAgo: number) =>
  new Date(2026, 11, 30 - daysAgo, 22, 10).toISOString();

interface Told {
  id?: string | null;
  /** How the last runs ended, the newest first. */
  ends?: (Ended["status"] | "step failed")[];
  /** The night of the newest one. */
  daysAgo?: number;
  last?: Partial<LastRun>;
  long_pauses?: AutomationSummary["long_pauses"];
  first_ended_run_at?: string;
  active_run?: AutomationSummary["active_run"];
  run_count?: number;
}

/** An automation that runs every night. */
function automation(
  name: string | null,
  {
    id,
    ends = [],
    daysAgo = 1,
    last,
    long_pauses = [],
    first_ended_run_at = ends.length ? night(daysAgo + ends.length - 1) : null,
    active_run = null,
    run_count,
  }: Told = {}
): AutomationSummary {
  const recent_runs = ends.map(
    (end, index): Ended => ({
      id: `${name ?? "none"}-${index}`,
      status: end === "step failed" ? "completed" : end,
      started_at: night(daysAgo + index),
      ended_at: night(daysAgo + index),
      failed_steps: end === "step failed" ? 1 : 0,
    })
  );
  const [newest] = recent_runs;
  return {
    workflow_id: id === undefined ? name : id,
    workflow_name: name,
    run_count: run_count ?? ends.length,
    last_run_at: active_run?.started_at ?? night(daysAgo),
    last_ended_run: newest
      ? {
          id: newest.id,
          project_id: "project-1",
          run_type: "live_automation",
          run_name: "",
          status: newest.status,
          started_at: newest.started_at,
          ended_at: newest.ended_at,
          created_at: newest.started_at,
          runner_metadata: {
            runner_version: "1.0.0",
            os: "linux",
            hostname: "desk",
          },
          steps: {
            total: 12,
            succeeded: 12 - newest.failed_steps,
            failed: newest.failed_steps,
            skipped: 0,
          },
          issue_count: 0,
          error_message: null,
          first_failed_step: null,
          execution_mode: null,
          ...last,
        }
      : null,
    recent_runs,
    long_pauses,
    first_ended_run_at,
    active_run,
  };
}

const ten = (
  first: Ended["status"] | "step failed",
  ...rest: (Ended["status"] | "step failed")[]
) =>
  Array.from(
    { length: 10 },
    (_, index) => [first, ...rest][index] ?? ("completed" as const)
  );

const didItsJob = (name: string, told: Told = {}) =>
  automation(name, { ends: ten("completed"), ...told });

const failedAt = (name: string, error_message: string | null) =>
  automation(name, {
    ends: ten("step failed", "failed"),
    last: {
      first_failed_step: {
        number: 3,
        name: "Pay",
        type: "click",
        error_message,
      },
    },
  });

const dashboard = () => (
  <TestingDashboard projectId="project-1" paths={globalPaths("project-1")} />
);
const show = (automations: AutomationSummary[] = []) => {
  api.automations = automations;
  return renderWithQueries(dashboard());
};

/** The sentences at the top. */
const says = (text: string | RegExp) => screen.findByText(text);
const rows = () =>
  within(screen.getByRole("list", { name: "Automations" }))
    .getAllByRole("listitem")
    .filter((item) => item.dataset.automation !== undefined);
const row = (name: string) =>
  within(rows().find((item) => item.dataset.automation === name)!);

const reads = (path: string) =>
  api.requests.filter(({ pathname }) => pathname === path).length;

beforeEach(() => {
  api.reset();
  vi.useFakeTimers({ toFake: ["Date"], now: NOW });
  vi.spyOn(console, "error").mockImplementation(() => {});
});
afterEach(() => {
  focusManager.setFocused(undefined);
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("seven automations of which two need someone", () => {
  beforeEach(() =>
    show([
      didItsJob("One"),
      didItsJob("Two"),
      failedAt("Order import", "The button was not there"),
      didItsJob("Three"),
      automation("Invoices", {
        ends: ten("cancelled"),
        last: { error_message: "Stopped by the user after step 3 of 12." },
      }),
      didItsJob("Four"),
      didItsJob("Five"),
    ])
  );

  it("says so, and puts the two first", async () => {
    expect(
      await screen.findByRole("heading", {
        name: "2 of 7 automations need you.",
      })
    ).toBeInTheDocument();
    expect(rows().map((item) => item.dataset.automation)).toEqual([
      "Order import",
      "Invoices",
      "One",
      "Two",
      "Three",
      "Four",
      "Five",
    ]);
    expect(
      screen.getByText("An automation that has never run is not here.")
    ).toBeInTheDocument();
  });

  it("names the failed step with its error, and the reason of the stop", async () => {
    await says("2 of 7 automations need you.");

    expect(
      row("Order import").getByText("The button was not there").closest("p")
    ).toHaveTextContent(
      "First failed step: 3 of 12, Pay (Click): The button was not there"
    );
    expect(row("Order import").getByText("11 hours ago")).toBeInTheDocument();
    expect(
      row("Invoices").getByText("Stopped by the user after step 3 of 12.")
    ).toBeInTheDocument();
    expect(row("Invoices").getByText("Cancelled")).toBeInTheDocument();
  });

  it("marks the last ten runs, oldest first, each with a text and a link", async () => {
    await says("2 of 7 automations need you.");

    const marks = within(
      row("Order import").getByRole("list", { name: /last 10 runs/i })
    ).getAllByRole("link");
    expect(marks).toHaveLength(10);
    expect(marks.at(-1)).toHaveAccessibleName(
      "Completed, 1 step failed, 29 Dec 22:10"
    );
    expect(marks.at(-1)).toHaveAttribute(
      "href",
      "/testing/runs/Order import-0"
    );
    expect(marks.at(-2)).toHaveAccessibleName("Failed, 28 Dec 22:10");
    expect(marks[0]).toHaveAccessibleName("Completed, 20 Dec 22:10");

    expect(row("Order import").getByText("8 of 10")).toBeInTheDocument();
    expect(
      row("Invoices").getByText("9 of 10, 1 cancelled")
    ).toBeInTheDocument();
    expect(row("One").getByText("10 of 10")).toBeInTheDocument();
  });

  it("gives done, not done and cancelled a form of their own", async () => {
    await says("2 of 7 automations need you.");
    const form = (name: string, mark: RegExp) =>
      row(name).getAllByRole("link", { name: mark })[0]!.querySelector("svg")!
        .innerHTML;

    const forms = [
      form("Order import", /^Failed/),
      form("Order import", /^Completed, 2/),
      form("Invoices", /^Cancelled/),
    ];
    expect(new Set(forms).size).toBe(3);
  });

  it("leads from the two to the run and to the comparison", async () => {
    await says("2 of 7 automations need you.");

    expect(
      row("Order import").getByRole("link", { name: /^Open this run/ })
    ).toHaveAttribute("href", "/testing/runs/Order import-0");
    const compare = new URL(
      row("Order import")
        .getByRole("link", { name: /^Compare with the run before/ })
        .getAttribute("href")!,
      "https://web.test"
    );
    expect(Object.fromEntries(compare.searchParams)).toEqual({
      project: "project-1",
      automation: "Order import",
      run1: "Order import-1",
      run2: "Order import-0",
    });
    expect(
      row("One").queryByRole("link", { name: /^(Open|Compare)/ })
    ).not.toBeInTheDocument();
  });
});

describe("the sentence", () => {
  it("says that all did their job", async () => {
    show([didItsJob("One"), didItsJob("Two")]);

    expect(
      await says(
        "All 2 automations that have finished a run did their job the last time."
      )
    ).toBeInTheDocument();
    expect(await says("Last read at 09:14.")).toBeInTheDocument();
  });

  it("does not say so while one has not run for longer than usual", async () => {
    // Its last start is two nights ago: 35 hours.
    show([didItsJob("One"), didItsJob("Two", { daysAgo: 2 })]);

    expect(
      await screen.findByRole("heading", {
        name: "1 automation has not run for longer than usual.",
      })
    ).toBeInTheDocument();
    expect(screen.queryByText(/^All \d/)).not.toBeInTheDocument();
    expect(rows()[0]).toHaveAttribute("data-automation", "Two");
    expect(
      row("Two").getByText("1 day ago, longer than usual")
    ).toBeInTheDocument();
    expect(
      row("Two").getByText("Last ran Monday 22:10, usually every day.")
    ).toBeInTheDocument();
  });

  it("puts those that need someone before those that have not run", async () => {
    show([
      didItsJob("One"),
      didItsJob("Late", { daysAgo: 2 }),
      failedAt("Broken", null),
    ]);

    await says("1 of 3 automations needs you.");
    expect(
      screen.getByText("1 has not run for longer than usual.")
    ).toBeVisible();
    expect(rows().map((item) => item.dataset.automation)).toEqual([
      "Broken",
      "Late",
      "One",
    ]);
  });

  it("does not count one that has never ended a run", async () => {
    show([
      didItsJob("One"),
      didItsJob("Two"),
      automation("New", {
        active_run: {
          id: "going",
          status: "running",
          started_at: new Date(2026, 11, 30, 9, 12).toISOString(),
        },
        run_count: 1,
      }),
    ]);

    await says(
      "All 2 automations that have finished a run did their job the last time."
    );
    expect(screen.getByText("1 has not finished a run yet.")).toBeVisible();
    expect(row("New").getByText("running since 09:12")).toBeInTheDocument();
  });

  it("does not say so of one that always rests this long after that weekday", async () => {
    show([
      didItsJob("Two", {
        daysAgo: 2,
        // From Monday to Thursday, a week before.
        long_pauses: [{ began_at: night(9), seconds: 3 * 24 * 3600 }],
      }),
    ]);

    expect(
      await says(
        "The automation that has finished a run did its job the last time."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText(/longer than usual/)).not.toBeInTheDocument();
  });

  it("says so of one that rested this long only once in two weeks", async () => {
    show([
      didItsJob("Two", {
        daysAgo: 2,
        long_pauses: [{ began_at: night(9), seconds: 3 * 24 * 3600 }],
        first_ended_run_at: night(40),
      }),
    ]);

    expect(
      await screen.findByText("Last ran Monday 22:10, usually every day.")
    ).toBeInTheDocument();
  });

  it("says which one needs someone when others have finished no run", async () => {
    show([failedAt("Broken", null), automation("Trial", { run_count: 2 })]);

    expect(
      await screen.findByRole("heading", {
        name: "1 of your automations needs you.",
      })
    ).toBeInTheDocument();
  });

  it("is whole when it begins with those that have not finished a run", async () => {
    const active_run = {
      id: "going",
      status: "running",
      started_at: new Date(2026, 11, 30, 9, 12).toISOString(),
    } as const;
    show([
      automation("New", { active_run, run_count: 1 }),
      automation("Newer", { active_run, run_count: 1 }),
    ]);

    expect(
      await screen.findByRole("heading", {
        name: "2 automations have not finished a run yet.",
      })
    ).toBeInTheDocument();
  });

  it("says that nothing has run", async () => {
    show([]);

    expect(
      await says("No automation has run in this project yet.")
    ).toBeInTheDocument();
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
  });
});

it("judges the last ended run while another one is going, and is not late", async () => {
  show([
    automation("Order import", {
      ends: ten("failed"),
      daysAgo: 3,
      active_run: {
        id: "going",
        status: "running",
        started_at: new Date(2026, 11, 28, 9, 12).toISOString(),
      },
    }),
  ]);

  await says("Your automation needs you.");
  expect(
    row("Order import").getByText("running since 28 Dec 09:12")
  ).toBeInTheDocument();
  expect(row("Order import").getByText("Failed")).toBeInTheDocument();
  expect(screen.queryByText(/longer than usual/)).not.toBeInTheDocument();
});

it("puts one that has only trial runs last, and says so", async () => {
  show([automation("Trial", { run_count: 2 }), didItsJob("One")]);

  await says(
    "The automation that has finished a run did its job the last time."
  );
  expect(rows().map((item) => item.dataset.automation)).toEqual([
    "One",
    "Trial",
  ]);
  expect(
    row("Trial").getByText(
      "Only trial runs, recordings or simulated runs so far."
    )
  ).toBeInTheDocument();
});

it("folds away what is not used any more, and does not count it", async () => {
  show([
    didItsJob("One"),
    automation("Old", { ends: ten("failed"), daysAgo: 40 }),
  ]);

  await says(
    "The automation that has finished a run did its job the last time."
  );
  const summary = screen.getByText(
    "1 automation has not run for more than 30 days"
  );
  expect(screen.getByText("Old")).not.toBeVisible();
  expect(screen.queryByText(/longer than usual/)).not.toBeInTheDocument();

  await userEvent.click(summary);
  expect(screen.getByText("Old")).toBeVisible();
});

it("has one line for the runs that name no automation", async () => {
  show([
    didItsJob("One"),
    automation(null, { ends: ["failed", "completed", "completed"] }),
  ]);

  await says(
    "The automation that has finished a run did its job the last time."
  );
  const line = screen.getByText(/name no automation/);
  expect(line).toHaveTextContent(
    "3 runs name no automation; the last one did not do its job."
  );
  expect(within(line).getByRole("link")).toHaveAttribute(
    "href",
    "/testing/runs?project=project-1"
  );
  expect(rows()).toHaveLength(1);
});

it("tells two automations with one name apart", async () => {
  show([
    didItsJob("Order import", { id: "flow-1" }),
    didItsJob("Order import", { id: null }),
  ]);

  await says(/^All 2/);
  expect(rows()).toHaveLength(2);
});

it("shows a name of 200 characters whole", async () => {
  show([didItsJob("n".repeat(200))]);

  expect(await says("n".repeat(200))).toBeInTheDocument();
});

it("shows the beginning of a long error, and all of it on request", async () => {
  const error = `The button was not there ${"x".repeat(1000)} the end`;
  textIsWiderThanItsPlace();
  show([failedAt("Order import", error)]);

  const text = await screen.findByText(/^The button was not there/);
  expect(text.closest("p")).toHaveClass("line-clamp-2");

  await userEvent.click(screen.getByRole("button", { name: "Show more" }));

  expect(text).toHaveTextContent(error);
  expect(text.closest("p")).not.toHaveClass("line-clamp-2");
});

describe("a read that fails", () => {
  it("is said, and never read as good news", async () => {
    api.failsWith = (path) => (path === AUTOMATIONS ? 500 : undefined);
    show([didItsJob("One")]);

    expect(
      await screen.findByText("Couldn’t load your automations.")
    ).toBeInTheDocument();
    expect(screen.queryByText(/did (its|their) job/)).not.toBeInTheDocument();
    expect(screen.queryByText(/No automation has run/)).not.toBeInTheDocument();
    expect(screen.queryByText(/Last read/)).not.toBeInTheDocument();

    api.failsWith = () => undefined;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    const heading = await screen.findByRole("heading", { name: /did its job/ });
    await waitFor(() => expect(heading).toHaveFocus());
  });
});

describe("the page left open", () => {
  const going = {
    id: "going",
    status: "running",
    started_at: new Date(2026, 11, 30, 9, 12).toISOString(),
  } as const;
  const wait = (seconds: number) =>
    act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

  beforeEach(() => {
    vi.useRealTimers();
    vi.useFakeTimers({ now: NOW });
  });

  it("reads again after 30 seconds while a run is going", async () => {
    show([didItsJob("One", { active_run: going })]);
    await wait(1);
    expect(reads(AUTOMATIONS)).toBe(1);

    await wait(28);
    expect(reads(AUTOMATIONS)).toBe(1);
    api.automations = [automation("One", { ends: ten("failed") })];
    await wait(60);

    // Now that the run has ended, it waits for longer.
    expect(reads(AUTOMATIONS)).toBe(2);
    expect(screen.getByText("Your automation needs you.")).toBeInTheDocument();
  });

  it("reads again after five minutes otherwise", async () => {
    show([didItsJob("One")]);
    await wait(1);
    expect(screen.getByText("Last read at 09:14.")).toBeInTheDocument();

    await wait(290);
    expect(reads(AUTOMATIONS)).toBe(1);
    await wait(15);

    expect(reads(AUTOMATIONS)).toBe(2);
    expect(screen.getByText("Last read at 09:19.")).toBeInTheDocument();
  });

  it("does not read in a hidden window", async () => {
    show([didItsJob("One", { active_run: going })]);
    await wait(1);
    act(() => focusManager.setFocused(false));

    await wait(600);

    expect(reads(AUTOMATIONS)).toBe(1);
  });

  it("keeps rows and time when a read fails", async () => {
    show([didItsJob("One")]);
    await wait(1);
    api.failsWith = (path) => (path === AUTOMATIONS ? 500 : undefined);

    await wait(310);

    expect(
      screen.getByText("Couldn’t load your automations.")
    ).toBeInTheDocument();
    expect(screen.getByText("Last read at 09:14.")).toBeInTheDocument();
    expect(rows()).toHaveLength(1);
  });
});

it("says the day of the last read when it was another one", async () => {
  vi.useRealTimers();
  vi.useFakeTimers({ now: NOW });
  show([didItsJob("One")]);
  await act(() => vi.advanceTimersByTimeAsync(1000));
  api.failsWith = (path) => (path === AUTOMATIONS ? 500 : undefined);

  vi.setSystemTime(new Date(2026, 11, 31, 7));
  await act(() => vi.advanceTimersByTimeAsync(310_000));

  expect(screen.getByText("Last read at 30 Dec 09:14.")).toBeInTheDocument();
});

describe("the ways on", () => {
  it("lead to all runs, and to the open deficiencies when there are any", async () => {
    api.record({}, [], [{}, {}, {}, { status: "resolved" }]);
    show([didItsJob("One")]);

    expect(screen.getByRole("link", { name: "All runs" })).toHaveAttribute(
      "href",
      "/testing/runs?project=project-1"
    );
    expect(
      await screen.findByRole("link", { name: "3 open deficiencies" })
    ).toHaveAttribute("href", "/testing/deficiencies?project=project-1");
  });

  it("do not name deficiencies when none is open", async () => {
    show([didItsJob("One")]);
    await waitFor(() => expect(reads(ISSUES)).toBe(1));
    await says("Last read at 09:14.");

    expect(
      screen.queryByRole("link", { name: /deficienc/i })
    ).not.toBeInTheDocument();
  });

  it("name them without a number when it could not be read", async () => {
    api.failsWith = (path) => (path === ISSUES ? 500 : undefined);
    show([didItsJob("One")]);

    expect(
      await screen.findByRole("link", { name: "Deficiencies" })
    ).toBeInTheDocument();
  });
});

describe("the steps that fail", () => {
  const step = (fields: Partial<(typeof api.failingSteps)[number]> = {}) => ({
    workflow_id: "flow-1",
    workflow_name: "Order import",
    action_name: "Pay",
    action_type: "click",
    runs_looked_at: 10,
    runs_tried: 10,
    runs_failed: 4,
    failed_in_last_run: true,
    last_failure: {
      run_id: "run-7",
      started_at: night(1),
      step_number: 3,
      error_message: "No button",
    },
    ...fields,
  });

  it("name the step, its automation, how often and when, with the error", async () => {
    api.failingSteps = [
      step(),
      step({ action_name: "Log in", runs_failed: 10 }),
    ];
    show([didItsJob("One")]);

    const list = await screen.findByRole("list", { name: "Steps that fail" });
    const [pay, logIn] = within(list).getAllByRole("listitem");
    expect(pay).toHaveTextContent(/Pay \(Click\)/);
    expect(pay).toHaveTextContent(/Order import/);
    expect(pay).toHaveTextContent(/in 4 of 10 runs/);
    expect(pay).toHaveTextContent(/No button/);
    expect(
      within(pay!).getByRole("link", { name: /29 Dec 22:10/ })
    ).toHaveAttribute("href", "/testing/runs/run-7");
    expect(logIn).toHaveTextContent(/in every run/);
  });

  it.each([
    [{ runs_looked_at: 10, runs_tried: 10, runs_failed: 10 }, "in every run"],
    [{ runs_looked_at: 1, runs_tried: 1, runs_failed: 1 }, "in the only run"],
    [
      { runs_looked_at: 10, runs_tried: 1, runs_failed: 1 },
      "in the only run that reached it",
    ],
    [
      { runs_looked_at: 10, runs_tried: 2, runs_failed: 2 },
      "in both runs that reached it",
    ],
    [
      { runs_looked_at: 10, runs_tried: 3, runs_failed: 3 },
      "in all 3 runs that reached it",
    ],
    [
      { runs_looked_at: 10, runs_tried: 3, runs_failed: 1 },
      "in 1 of the 3 runs that reached it",
    ],
  ])("say of %o %s", async (counts, text) => {
    api.failingSteps = [step(counts)];
    show([didItsJob("One")]);

    expect(await screen.findByText(text)).toBeInTheDocument();
  });

  it.each([
    [50, false],
    [51, true],
  ])(
    "are 50 at most: of %i it says that there are more: %s",
    async (n, more) => {
      api.failingSteps = Array.from({ length: n }, (_, index) =>
        step({ action_name: `Step ${index + 1}` })
      );
      show([didItsJob("One")]);

      const list = await screen.findByRole("list", { name: "Steps that fail" });
      expect(within(list).getAllByText(/^Step \d+ \(Click\)$/)).toHaveLength(
        50
      );
      expect(screen.queryAllByText(/There are more\./)).toHaveLength(
        more ? 1 : 0
      );
    }
  );

  it("are not there when no step failed", async () => {
    show([didItsJob("One")]);
    await waitFor(() => expect(reads(FAILING_STEPS)).toBe(1));
    await says("Last read at 09:14.");

    expect(screen.queryByText("Steps that fail")).not.toBeInTheDocument();
  });

  it("say in their own place alone that they could not be read", async () => {
    api.failsWith = (path) => (path === FAILING_STEPS ? 500 : undefined);
    show([didItsJob("One")]);

    expect(
      await screen.findByText("Couldn’t load the steps that fail.")
    ).toBeInTheDocument();
    expect(await says("Last read at 09:14.")).toBeInTheDocument();
    expect(rows()).toHaveLength(1);

    api.failsWith = () => undefined;
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(
      await screen.findByText("No step failed in the last ten runs.")
    ).toBeInTheDocument();
    await waitFor(() =>
      expect(
        screen.getByRole("heading", { name: "Steps that fail" })
      ).toHaveFocus()
    );
  });
});

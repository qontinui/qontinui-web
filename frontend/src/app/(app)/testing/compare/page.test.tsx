/**
 * The comparison of two runs, from its address and the API's answers to the
 * screen: which runs it offers, and what the later run broke.
 */

import { screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import type { AutomationSummary } from "@/services/automation-overview";
import {
  api,
  OTHER_RUN_ID,
  renderWithQueries,
  RUN_ID,
} from "@/test/executionApiFixture";

const browser = vi.hoisted(() => ({
  query: "",
  selectedProject: null as string | null,
}));
const push = vi.hoisted(() => vi.fn());

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push }),
  useSearchParams: () => new URLSearchParams(browser.query),
}));
vi.mock("@/hooks/use-projects", () => ({
  useProjects: () => ({
    data: [{ id: "project-1" }],
    isLoading: false,
    error: null,
  }),
}));
vi.mock("@/contexts/automation-context", () => ({
  useAutomation: () => ({ projectId: browser.selectedProject, states: [] }),
}));

import ComparePage from "./page";

const THIRD_RUN_ID = "3c2b1a09-8f7e-4d6c-8b5a-49382716f5e4";
const EARLIER = "2026-12-27T09:10:00Z";
const LATER = "2026-12-28T09:10:00Z";

type Recorded = Parameters<typeof api.record>;
type Step = NonNullable<Recorded[1]>[number];

const flow = (workflow_id: string | null, workflow_name: string) =>
  ({
    workflow_id,
    workflow_name,
    total_states: 0,
    total_transitions: 0,
  }) as NonNullable<Recorded[0]>["workflow_metadata"];
const IMPORT = flow("flow-1", "Order import");

const OK: Step = { action_name: "Open cart" };
const BROKEN: Step = {
  action_name: "Open cart",
  status: "failed",
  error_message: "No button",
};
/** One look for an image that found nothing, as the runner records it. */
const LOOK: Step = {
  action_name: "Find banner",
  action_type: "find",
  status: "failed",
  duration_ms: 0,
};

const recordEarlier = (steps: Step[] = [OK], said: Recorded[0] = {}) =>
  api.record(
    { started_at: EARLIER, workflow_metadata: IMPORT, ...said },
    steps
  );
const recordLater = (steps: Step[] = [OK], said: Recorded[0] = {}) =>
  api.record(
    {
      id: OTHER_RUN_ID,
      started_at: LATER,
      workflow_metadata: IMPORT,
      ...said,
    },
    steps
  );

/** An automation with these ended runs, newest first. */
const automation = (
  workflow_id: string | null,
  workflow_name: string,
  ended: string[],
  run_count = ended.length
): AutomationSummary => ({
  workflow_id,
  workflow_name,
  run_count,
  last_run_at: LATER,
  last_ended_run: null,
  recent_runs: ended.map((id) => ({
    id,
    status: "completed",
    started_at: LATER,
    ended_at: LATER,
    failed_steps: 0,
  })),
  first_ended_run_at: null,
  long_pauses: [],
  active_run: null,
});

function open(query: string) {
  browser.query = query;
  return renderWithQueries(<ComparePage />);
}

const box = (name: string) => screen.findByRole("combobox", { name });
const choose = async (name: string, option: RegExp | string) => {
  await userEvent.click(await box(name));
  await userEvent.click(await screen.findByRole("option", { name: option }));
};
const pushed = () =>
  Object.fromEntries(
    new URL(push.mock.lastCall![0] as string, "https://web.test").searchParams
  );
const rowsOf = async (list: string) =>
  within(await screen.findByRole("list", { name: list })).getAllByRole(
    "listitem"
  );

beforeEach(() => {
  api.reset();
  push.mockReset();
  browser.selectedProject = null;
  api.automations = [
    automation("flow-1", "Order import", [OTHER_RUN_ID, RUN_ID]),
    automation("flow-2", "Invoices", [THIRD_RUN_ID]),
  ];
});

describe("two runs alone in the address", () => {
  const PAIR = `run1=${RUN_ID}&run2=${OTHER_RUN_ID}`;

  it("are compared in a browser that remembers no project", async () => {
    recordEarlier([OK, OK, OK]);
    recordLater([BROKEN, OK, OK]);
    open(PAIR);

    const [row, ...others] = await rowsOf("Broke");
    expect(others).toEqual([]);
    expect(row).toHaveTextContent("Open cart (Click)");
    expect(row).toHaveTextContent("No button");
    expect(row).not.toHaveTextContent("New in the later run");
    expect(
      screen.getByText("2 other steps succeeded in the later run.")
    ).toBeVisible();
    expect(screen.queryByText(/[Nn]o project/)).not.toBeInTheDocument();
  });

  it("say which automation and runs they are, in the boxes as well", async () => {
    recordEarlier();
    recordLater([BROKEN]);
    // The later one is named first.
    open(`run1=${OTHER_RUN_ID}&run2=${RUN_ID}`);

    expect(await box("Automation")).toHaveTextContent("Order import");
    await waitFor(async () =>
      expect(await box("The earlier run")).toHaveTextContent(
        /^27 Dec( 2026)? \d\d:10, Completed, 0 failed of 1$/
      )
    );
    expect(await box("The later run")).toHaveTextContent(
      /^28 Dec( 2026)? \d\d:10, Completed, 1 failed of 1$/
    );
    expect(await rowsOf("Broke")).toHaveLength(1);
  });

  it("are compared on every step of a long run", async () => {
    recordEarlier(Array(501).fill(OK));
    recordLater([...Array(500).fill(OK), BROKEN]);
    open(PAIR);

    const [row] = await rowsOf("Broke");
    expect(row).toHaveTextContent("step 501 of the later run");
  });

  it("have no percentage and no failed step because of looks for an image", async () => {
    const steps = [OK, OK, ...Array(8).fill(LOOK)];
    recordEarlier(steps);
    recordLater(steps);
    open(PAIR);

    expect(await screen.findByText("Nothing broke.")).toBeVisible();
    expect(
      screen.getByText(
        "8 steps are not compared, because they neither succeeded nor failed in one of the runs."
      )
    ).toBeVisible();
    for (const label of ["The earlier run", "The later run"]) {
      const head = within(screen.getByRole("region", { name: label }));
      expect(head.getByText("0 failed of 10")).toBeVisible();
      expect(head.getByText("Completed").className).not.toMatch(/red/);
    }
    expect(document.body).not.toHaveTextContent("%");
  });

  it("are not compared when they belong to different automations", async () => {
    recordEarlier();
    recordLater([BROKEN], { workflow_metadata: flow("flow-2", "Invoices") });
    open(PAIR);

    expect(
      await screen.findByText(/^These runs belong to different automations/)
    ).toHaveTextContent("“Order import” and “Invoices”");
    expect(screen.queryByRole("list")).not.toBeInTheDocument();
    expect(await box("Automation")).toHaveTextContent("Choose an automation");
  });

  it("lead back to the runs of their project", async () => {
    recordEarlier();
    recordLater();
    open(PAIR);
    await screen.findByText("Nothing broke.");

    await userEvent.click(
      screen.getByRole("button", { name: "Back to the runs" })
    );

    expect(push).toHaveBeenCalledWith("/testing/runs?project=project-1");
  });

  it("follow the browser's own Back", async () => {
    recordEarlier();
    recordLater([BROKEN]);
    api.record(
      { id: THIRD_RUN_ID, started_at: LATER, workflow_metadata: IMPORT },
      [OK]
    );
    const { rerender } = open(PAIR);
    await rowsOf("Broke");

    browser.query = `run1=${RUN_ID}&run2=${THIRD_RUN_ID}`;
    rerender(<ComparePage />);

    expect(await screen.findByText("Nothing broke.")).toBeVisible();
    expect(
      screen.queryByRole("list", { name: "Broke" })
    ).not.toBeInTheDocument();
  });

  it("can be changed one at a time, and not to the same run twice", async () => {
    recordEarlier();
    recordLater();
    api.record(
      {
        id: THIRD_RUN_ID,
        started_at: "2026-12-26T09:10:00Z",
        status: "cancelled",
        workflow_metadata: IMPORT,
      },
      [OK]
    );
    open(PAIR);

    await userEvent.click(await box("The earlier run"));
    expect(
      await screen.findByRole("option", { name: /^28 Dec/ })
    ).toHaveAttribute("aria-disabled", "true");
    await userEvent.click(
      screen.getByRole("option", {
        name: /^26 Dec.*, Cancelled, 0 failed of 1$/,
      })
    );

    expect(push.mock.lastCall![0]).toMatch(/^\/testing\/compare\?/);
    expect(pushed()).toEqual({
      project: "project-1",
      automation: "flow-1",
      run1: THIRD_RUN_ID,
      run2: OTHER_RUN_ID,
    });
  });

  it("say in a box that a run is not among those offered", async () => {
    recordEarlier();
    recordLater();
    const shown = api.get.bind(api);
    vi.spyOn(api, "get").mockImplementation(async (address) => {
      const answer = await shown(address);
      return new URL(address, "https://api.test").pathname.endsWith("/runs")
        ? {
            ...(answer as object),
            runs: (answer as { runs: { id: string }[] }).runs.filter(
              ({ id }) => id !== RUN_ID
            ),
          }
        : answer;
    });
    open(PAIR);

    await waitFor(async () =>
      expect(await box("The earlier run")).toHaveTextContent(
        "Not among the newest 50 runs"
      )
    );
    vi.restoreAllMocks();
  });
});

describe("the address without runs, as the menu has it", () => {
  it("offers the automations of the project that was chosen before", async () => {
    browser.selectedProject = "project-1";
    open("");

    expect(
      await screen.findByText(
        "Choose an automation to compare two of its runs."
      )
    ).toBeVisible();
    await choose("Automation", "Order import");

    // The last ended run and the one before.
    expect(pushed()).toEqual({
      project: "project-1",
      automation: "flow-1",
      run1: RUN_ID,
      run2: OTHER_RUN_ID,
    });
  });

  it("keeps the focus on the choice of the automation", async () => {
    recordEarlier();
    recordLater();
    const { rerender } = open("project=project-1");
    push.mockImplementationOnce((href: string) => {
      browser.query = href.split("?")[1]!;
      rerender(<ComparePage />);
    });

    await choose("Automation", "Order import");

    await screen.findByText("Nothing broke.");
    expect(await box("Automation")).toHaveFocus();
  });

  it.each([
    ["The later run", "run1", RUN_ID, /^28 Dec/],
    ["The earlier run", "run2", OTHER_RUN_ID, /^27 Dec/],
  ])(
    "keeps the focus on “%s” when that makes them two",
    async (name, given, id, option) => {
      recordEarlier();
      recordLater();
      const { rerender } = open(
        `project=project-1&automation=flow-1&${given}=${id}`
      );
      push.mockImplementationOnce((href: string) => {
        browser.query = href.split("?")[1]!;
        rerender(<ComparePage />);
      });

      await choose(name, option);

      await screen.findByText("Nothing broke.");
      expect(await box(name)).toHaveFocus();
    }
  );

  it("asks for a project when none is known", async () => {
    open("");

    expect(await screen.findByText("No project selected")).toBeVisible();
    expect(screen.queryByRole("combobox")).not.toBeInTheDocument();
    expect(api.requests).toEqual([]);
  });

  it("starts with the last two runs of the automation it names", async () => {
    recordEarlier();
    recordLater([BROKEN]);
    open("project=project-1&automation=flow-1");

    expect(await rowsOf("Broke")).toHaveLength(1);
  });

  it("says that one run has nothing to be compared with", async () => {
    open("project=project-1&automation=flow-2");

    expect(
      await screen.findByText(/There is nothing to compare it with yet\.$/)
    ).toBeVisible();
    expect(
      screen.queryByRole("combobox", { name: "The later run" })
    ).not.toBeInTheDocument();
  });

  it("offers the runs of an automation without an id by its name", async () => {
    const named = { workflow_metadata: flow("", "By hand") };
    recordEarlier([OK], named);
    recordLater([OK], named);
    // Another automation has the same name, and an id.
    api.record(
      { id: THIRD_RUN_ID, workflow_metadata: flow("flow-9", "By hand") },
      []
    );
    api.automations = [automation(null, "By hand", [], 2)];
    open("project=project-1&automation=By+hand");

    await userEvent.click(await box("The later run"));

    expect(await screen.findAllByRole("option")).toHaveLength(2);
  });

  it("asks the API for the runs without an id, and names them so", async () => {
    // Between them lie more runs of the other automation than are offered.
    recordEarlier([OK], { workflow_metadata: flow("", "By hand") });
    for (let n = 0; n < 60; n++) {
      api.record({
        id: `${String(n).padStart(8, "0")}-0000-4000-8000-000000000001`,
        workflow_metadata: flow("flow-9", "By hand"),
      });
    }
    recordLater([OK], { workflow_metadata: flow("", "By hand") });
    api.automations = [
      automation("flow-9", "By hand", [], 60),
      automation(null, "By hand", [], 2),
    ];
    open("project=project-1&automation=By+hand");
    expect(await box("Automation")).toHaveTextContent("By hand (no id)");

    await userEvent.click(await box("The later run"));

    expect(await screen.findAllByRole("option")).toHaveLength(2);
  });

  it("asks for an automation when it does not know the one of the address", async () => {
    open("project=project-1&automation=flow-8");

    expect(
      await screen.findByText(
        "Choose an automation to compare two of its runs."
      )
    ).toBeVisible();
    expect(screen.queryByText(/^Two runs are needed/)).not.toBeInTheDocument();
  });

  it("asks for nothing while no automation has run", async () => {
    api.automations = [];
    open("project=project-1");

    expect(
      await screen.findByText("No automation has run in this project yet.")
    ).toBeVisible();
    expect(screen.queryByText(/^Choose an automation/)).not.toBeInTheDocument();
  });

  it.each(["", "&automation=flow-1"])(
    "asks for nothing before the automations are read (%s)",
    async (query) => {
      let answer = () => {};
      api.waitsFor = () => new Promise((resolve) => (answer = resolve));
      open(`project=project-1${query}`);
      await screen.findByRole("status");
      const asks = () =>
        screen.queryByText(/^(Choose an automation|Two runs are needed)/);
      expect(asks()).not.toBeInTheDocument();

      api.failsWith = () => 500;
      answer();
      await screen.findByText("Couldn’t load your automations.");
      expect(asks()).not.toBeInTheDocument();
    }
  );

  it("says in the boxes why they offer no run", async () => {
    let answer = () => {};
    api.waitsFor = (path) =>
      path.endsWith("/runs")
        ? new Promise((resolve) => (answer = resolve))
        : undefined;
    api.automations = [automation("flow-1", "Order import", [], 2)];
    open("project=project-1&automation=flow-1");
    expect(await box("The later run")).toHaveTextContent("Loading…");

    api.failsWith = () => 500;
    answer();
    await screen.findByText("Couldn’t load the runs.");
    expect(await box("The later run")).toHaveTextContent(
      "Couldn’t load the runs"
    );
  });

  it("says when the automations or the runs could not be read", async () => {
    api.failsWith = (path) => (path.endsWith("/workflows") ? 500 : undefined);
    open("project=project-1&automation=flow-1");
    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load your automations."
    );

    api.failsWith = (path) => (path.endsWith("/runs") ? 500 : undefined);
    await userEvent.click(screen.getByRole("button", { name: "Try again" }));

    expect(await screen.findByText("Couldn’t load the runs.")).toBeVisible();
  });
});

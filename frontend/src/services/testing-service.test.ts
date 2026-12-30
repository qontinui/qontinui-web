// @vitest-environment node
/**
 * The testing service reads a run whole, in pages no larger than the API serves.
 *
 * It runs over a stand-in for the HTTP client that keeps to the rules of the
 * execution API. The largest pages are written out here, not imported, so a
 * page size the service gets wrong is refused here as the API refuses it.
 *
 * Under Node because the exports return a `Blob`, and jsdom's has no `text()`.
 */

import { describe, expect, it } from "vitest";

import { loadSnapshotPaths } from "@/lib/api/route-walker";
import type { components } from "@/lib/api-client/generated-types";

import type { HttpClient } from "./http-client";
import { TestingService } from "./testing-service";

type Run = components["schemas"]["ExecutionRunDetailWithReason"];
type ListedRun = components["schemas"]["ExecutionRunResponse"];
type Step = components["schemas"]["ActionExecutionResponse"];
type Issue = components["schemas"]["ExecutionIssueResponse"];
type TrendDay = components["schemas"]["ExecutionTrendDataPoint"];

const RUNS = "/api/v1/execution/runs";
const ISSUES = "/api/v1/execution/issues";

/**
 * Rows the API serves in one request, per list: the largest `limit` it takes,
 * and what it serves without one.
 */
const PAGE_SIZE = {
  runs: { largest: 100, usual: 50 },
  actions: { largest: 500, usual: 100 },
  issues: { largest: 100, usual: 50 },
};

const PROJECT_ID = "project-1";
const RECORDED_AT = "2026-12-29T08:00:00Z";

interface RecordedRun {
  /** Without the counts: the API works those out from the rows. */
  run: Omit<Run, "stats">;
  /** Oldest first, the order the API serves them in. */
  steps: Step[];
  /** Newest first, the order the API serves them in. */
  issues: Issue[];
}

function step(n: number, fields: Partial<Step> = {}): Step {
  return {
    id: `step-${n}`,
    run_id: "run-1",
    sequence_number: n,
    action_type: "click",
    action_name: `Step ${n}`,
    status: "success",
    started_at: RECORDED_AT,
    completed_at: RECORDED_AT,
    duration_ms: 10,
    from_state: "Home",
    to_state: "Cart",
    error_message: null,
    llm_metrics: null,
    ...fields,
  };
}

function issue(n: number, fields: Partial<Issue> = {}): Issue {
  return {
    id: `issue-${n}`,
    run_id: "run-1",
    issue_type: "visual",
    severity: "high",
    status: "open",
    source: "automation",
    title: `Issue ${n}`,
    description: "",
    state_name: "Cart",
    screenshot_count: 0,
    created_at: RECORDED_AT,
    updated_at: RECORDED_AT,
    ...fields,
  };
}

function recordedRun(
  { id = "run-1", steps = 0, issues = 0 } = {},
  fields: Partial<Run> = {}
): RecordedRun {
  const upTo = (count: number) =>
    Array.from({ length: count }, (_, index) => index + 1);
  const run: RecordedRun["run"] = {
    id,
    project_id: PROJECT_ID,
    run_type: "qa_test",
    run_name: "Order a book",
    status: "completed",
    started_at: RECORDED_AT,
    ended_at: RECORDED_AT,
    duration_seconds: 60,
    runner_metadata: { runner_version: "1.0.0", os: "linux", hostname: "desk" },
    workflow_metadata: null,
    configuration: {},
    coverage: null,
    error_message: null,
    created_at: RECORDED_AT,
    updated_at: RECORDED_AT,
    ...fields,
  };
  return {
    run,
    steps: upTo(steps).map((n) => step(n, { run_id: id })),
    issues: upTo(issues)
      .reverse()
      .map((n) => issue(n, { run_id: id })),
  };
}

/** What a run recorded about its coverage, as the API sends it. */
const coverage = (
  coverage_percentage: number,
  states_covered: number,
  states_total: number
) => ({
  coverage_percentage,
  states_covered,
  states_total,
  transitions_covered: 0,
  transitions_total: 0,
});

/** The list serves a run with what was counted, and without its coverage. */
const listed = ({ run, steps, issues }: RecordedRun): ListedRun => ({
  id: run.id,
  project_id: run.project_id,
  run_type: run.run_type,
  run_name: run.run_name,
  status: run.status,
  started_at: run.started_at,
  ended_at: run.ended_at,
  duration_seconds: run.duration_seconds,
  runner_metadata: run.runner_metadata,
  workflow_metadata: run.workflow_metadata,
  created_at: run.created_at,
  steps: {
    total: steps.length,
    succeeded: steps.length,
    failed: 0,
    skipped: 0,
  },
  issue_count: issues.length,
  error_message: run.error_message ?? null,
  first_failed_step: null,
  execution_mode: null,
});

/** Answers `get` as the execution API does behind the real HTTP client. */
class FakeExecutionApi {
  readonly requests: URL[] = [];
  /** The most requests that were open at the same time. */
  mostOpen = 0;
  /** The status a request fails with; `undefined` answers it. */
  failsWith: (url: URL) => number | undefined = () => undefined;
  /** Runs when an answer is on its way, before the next request. */
  afterAnswer: () => void = () => {};
  /** Say `has_more: true` on every page, the last one included. */
  alwaysHasMore = false;

  private open = 0;

  constructor(private readonly recorded: RecordedRun[]) {}

  async get(address: string): Promise<unknown> {
    const url = new URL(address, "https://api.test");
    this.requests.push(url);
    // A reading that never ends would hang the test run instead of failing.
    if (this.requests.length > 50) throw new Error("The reading does not end");

    this.open++;
    this.mostOpen = Math.max(this.mostOpen, this.open);
    await Promise.resolve();
    this.open--;

    const status = this.failsWith(url);
    if (status) throw this.failure(url, status, { message: "Out of order" });
    const body = JSON.stringify(this.answer(url));
    this.afterAnswer();
    return JSON.parse(body);
  }

  private answer(url: URL): unknown {
    const asked = (field: string, value: string) =>
      (url.searchParams.get(field) ?? value) === value;

    if (url.pathname === RUNS) {
      const runs = this.recorded
        .map(listed)
        .filter(
          (run) =>
            asked("project_id", run.project_id) && asked("status", run.status)
        );
      return this.page(url, "runs", runs);
    }
    if (url.pathname === ISSUES) {
      const issues = this.recorded
        .filter(({ run }) => asked("project_id", run.project_id))
        .flatMap((recorded) => recorded.issues)
        .filter(
          ({ run_id, severity, status }) =>
            asked("run_id", run_id) &&
            asked("severity", severity) &&
            asked("status", status)
        );
      return this.page(url, "issues", issues);
    }

    const [id, list] = url.pathname.slice(`${RUNS}/`.length).split("/");
    const found = this.recorded.find(({ run }) => run.id === id);
    if (!found) {
      throw this.failure(url, 404, {
        error: "NOT_FOUND",
        message: `Execution run ${id} not found`,
      });
    }
    if (list === "actions") return this.page(url, "actions", found.steps);
    if (list === "issues") return this.page(url, "issues", found.issues);
    const ended = (...statuses: Step["status"][]) =>
      found.steps.filter((row) => statuses.includes(row.status)).length;
    return {
      ...found.run,
      stats: {
        total_actions: found.steps.length,
        successful_actions: ended("success"),
        failed_actions: ended("failed", "timeout", "error"),
        total_issues: found.issues.length,
      },
    };
  }

  private page(url: URL, list: keyof typeof PAGE_SIZE, rows: unknown[]) {
    const { largest, usual } = PAGE_SIZE[list];
    const limit = Number(url.searchParams.get("limit") ?? usual);
    const offset = Number(url.searchParams.get("offset") ?? 0);
    if (limit > largest) {
      throw this.failure(url, 422, {
        error: "VALIDATION_ERROR",
        message: "Invalid request data",
        details: [
          {
            field: "query.limit",
            message: `Input should be less than or equal to ${largest}`,
            type: "less_than_equal",
          },
        ],
      });
    }
    return {
      [list]: rows.slice(offset, offset + limit),
      pagination: {
        total: rows.length,
        limit,
        offset,
        has_more: this.alwaysHasMore || offset + limit < rows.length,
      },
    };
  }

  /** What the HTTP client throws for an answer that is no success. */
  private failure(url: URL, status: number, body: object): Error {
    const sent = { ...body, timestamp: 1798531200.5, path: url.href };
    return new Error(
      `GET ${url.pathname}${url.search} failed: ${status} - ${JSON.stringify(sent)}`
    );
  }
}

function serviceOver(...recorded: RecordedRun[]) {
  const api = new FakeExecutionApi(recorded);
  return { api, service: new TestingService(api as unknown as HttpClient) };
}

const ids = (rows: { id: string }[]) => rows.map(({ id }) => id);

/** Fails the page of one list that starts at `offset`. */
const failPage = (list: string, offset: number) => (url: URL) =>
  url.pathname.endsWith(list) &&
  url.searchParams.get("offset") === String(offset)
    ? 500
    : undefined;

describe("reading a run", () => {
  it("reads every step and every issue of a run within the API limits", async () => {
    const recorded = recordedRun({ steps: 501, issues: 101 });
    const { service } = serviceOver(recorded);

    const run = await service.getTestRun("run-1");

    expect(run.transitions).toHaveLength(501);
    expect(ids(run.transitions)).toEqual(ids(recorded.steps));
    expect(run.deficiencies).toHaveLength(101);
    expect(ids(run.deficiencies)).toEqual(ids(recorded.issues));
  });

  it.each([
    [0, 0, 1],
    [1, 1, 1],
    [499, 99, 1],
    // A full page may have more behind it.
    [500, 100, 2],
  ])(
    "reads %i steps and %i issues with %i request(s) for each list",
    async (steps, issues, requests) => {
      const recorded = recordedRun({ steps, issues });
      const { api, service } = serviceOver(recorded);

      const run = await service.getTestRun("run-1");

      expect(ids(run.transitions)).toEqual(ids(recorded.steps));
      expect(ids(run.deficiencies)).toEqual(ids(recorded.issues));
      expect(api.requests).toHaveLength(1 + 2 * requests);
    }
  );

  it("asks for the run first, then for both lists at the same time", async () => {
    const { api, service } = serviceOver(recordedRun({ steps: 1, issues: 1 }));

    await service.getTestRun("run-1");

    expect(api.requests[0]?.pathname).toBe(`${RUNS}/run-1`);
    expect(api.mostOpen).toBe(2);
  });

  it("works the state coverage out from every step", async () => {
    const recorded = recordedRun({ steps: 501 });
    recorded.steps[500] = step(501, { status: "failed", duration_ms: 511 });
    const { service } = serviceOver(recorded);

    const { state_coverage } = await service.getTestRunSteps("run-1");

    expect(state_coverage).toEqual([
      {
        state_name: "Cart",
        times_visited: 501,
        successful_visits: 500,
        failed_visits: 1,
        average_duration_ms: 11,
      },
    ]);
  });

  it.each([
    [
      "steps",
      failPage("/actions", 499),
      (service: TestingService) => service.getTestRunSteps("run-1"),
    ],
    [
      "deficiencies",
      failPage("/issues", 99),
      (service: TestingService) => service.getTestRunDeficiencies("run-1"),
    ],
  ] as const)(
    "fails the whole list when the second page of the %s fails",
    async (_list, fails, read) => {
      const { api, service } = serviceOver(
        recordedRun({ steps: 501, issues: 101 })
      );
      api.failsWith = fails;

      await expect(read(service)).rejects.toThrow("failed: 500 - ");
      // The HTTP client repeats what is worth repeating; nothing here does.
      expect(api.requests).toHaveLength(2);

      await expect(service.getTestRun("run-1")).rejects.toThrow(
        "failed: 500 - "
      );
      await expect(service.getTestRunOverview("run-1")).resolves.toMatchObject({
        id: "run-1",
        workflow_name: "Order a book",
        total_transitions: 501,
        successful_transitions: 501,
        deficiencies_found: 101,
      });
    }
  );

  it("returns a row once when a new one pushes it onto the next page", async () => {
    const recorded = recordedRun({ issues: 101 });
    const { api, service } = serviceOver(recorded);
    const before = ids(recorded.issues);
    api.afterAnswer = () => {
      if (api.requests.length === 1) recorded.issues.unshift(issue(102));
    };

    const deficiencies = await service.getTestRunDeficiencies("run-1");

    expect(ids(deficiencies)).toEqual(before);
  });

  it("ends when nothing follows, whatever has_more says", async () => {
    const recorded = recordedRun({ steps: 3 });
    const { api, service } = serviceOver(recorded);
    api.alwaysHasMore = true;

    const { transitions } = await service.getTestRunSteps("run-1");

    expect(ids(transitions)).toEqual(ids(recorded.steps));
    expect(api.requests).toHaveLength(2);
  });

  it("asks for the largest page the API states for each list", async () => {
    const paths = loadSnapshotPaths();
    const largestPage = (route: string) => {
      const { parameters } = paths[route]?.get as {
        parameters: { name: string; schema: { maximum?: number } }[];
      };
      const limit = parameters.find(({ name }) => name === "limit");
      return String(limit?.schema.maximum);
    };
    const { api, service } = serviceOver(recordedRun({ steps: 1, issues: 1 }));

    await service.getTestRun("run-1");
    await service.exportDeficiencies({}, "json");

    const limits = Object.fromEntries(
      api.requests.map((url) => [url.pathname, url.searchParams.get("limit")])
    );
    expect(limits).toEqual({
      [`${RUNS}/run-1`]: null,
      [`${RUNS}/run-1/actions`]: largestPage(`${RUNS}/{run_id}/actions`),
      [`${RUNS}/run-1/issues`]: largestPage(`${RUNS}/{run_id}/issues`),
      [ISSUES]: largestPage(ISSUES),
    });
  });

  it.each([
    ["The application closed", "The application closed"],
    [null, null],
    [undefined, null],
  ])(
    "carries the reason the run recorded: %s",
    async (error_message, reason) => {
      const recorded = recordedRun();
      recorded.run.error_message = error_message;
      const { service } = serviceOver(recorded);

      const run = await service.getTestRunOverview("run-1");

      expect(run.error_message).toBe(reason);
    }
  );

  it("carries each step as the API recorded it", async () => {
    const recorded = recordedRun();
    recorded.steps = [
      step(1, {
        action_type: "go_to_state",
        action_name: "Open cart",
        status: "timeout",
        error_message: "Cart did not appear",
      }),
      step(2, { status: "pending", from_state: null, to_state: null }),
    ];
    const { service } = serviceOver(recorded);

    const { transitions } = await service.getTestRunSteps("run-1");

    expect(transitions).toEqual([
      {
        id: "step-1",
        test_run_id: "run-1",
        from_state: "Home",
        to_state: "Cart",
        action_type: "go_to_state",
        action_name: "Open cart",
        status: "timeout",
        duration_ms: 10,
        error_message: "Cart did not appear",
        executed_at: RECORDED_AT,
      },
      expect.objectContaining({
        status: "pending",
        from_state: "",
        to_state: "",
        error_message: null,
      }),
    ]);
  });

  it("counts a visit only for a step that went to the state", async () => {
    const recorded = recordedRun();
    const look = { action_type: "find", duration_ms: 0 } as const;
    recorded.steps = [
      step(1, { duration_ms: 30 }),
      step(2, { status: "error", duration_ms: 50 }),
      step(3, { status: "skipped", duration_ms: 0 }),
      step(4, { status: "pending", duration_ms: 0 }),
      step(5, { status: "failed", ...look }),
      step(6, { status: "skipped", to_state: "Checkout" }),
    ];
    const { service } = serviceOver(recorded);

    const { state_coverage } = await service.getTestRunSteps("run-1");

    expect(state_coverage).toEqual([
      {
        state_name: "Cart",
        times_visited: 2,
        successful_visits: 1,
        failed_visits: 1,
        average_duration_ms: 40,
      },
    ]);
  });

  it("averages only the durations that were recorded", async () => {
    const recorded = recordedRun();
    recorded.steps = [
      step(1, { duration_ms: 300 }),
      step(2, { duration_ms: 0 }),
      step(3, { to_state: "Checkout", duration_ms: 0 }),
    ];
    const { service } = serviceOver(recorded);

    const { state_coverage } = await service.getTestRunSteps("run-1");

    expect(state_coverage).toEqual([
      expect.objectContaining({ state_name: "Cart", average_duration_ms: 300 }),
      expect.objectContaining({
        state_name: "Checkout",
        average_duration_ms: null,
      }),
    ]);
  });

  it("counts the state a run began in among the visited ones", async () => {
    const recorded = recordedRun({});
    recorded.steps = [
      step(1, { from_state: "Login", to_state: "Home" }),
      step(2, { from_state: "Home", to_state: "Cart", status: "failed" }),
      step(3, { from_state: "Cart", to_state: "Paid", status: "skipped" }),
    ];
    const { service } = serviceOver(recorded);

    const { state_coverage, states_visited } =
      await service.getTestRunSteps("run-1");

    expect(state_coverage.map(({ state_name }) => state_name)).toEqual([
      "Home",
      "Cart",
    ]);
    expect(states_visited).toBe(3);
  });

  it("counts the failed steps from the rows", async () => {
    const recorded = recordedRun();
    recorded.steps = [
      step(1),
      step(2, { status: "failed" }),
      step(3, { status: "timeout" }),
      step(4, { status: "error" }),
      step(5, { status: "skipped" }),
      step(6, { status: "failed", action_type: "find", duration_ms: 0 }),
    ];
    const { service } = serviceOver(recorded);

    const run = await service.getTestRun("run-1");

    expect(run).toMatchObject({
      total_transitions: 6,
      successful_transitions: 1,
      failed_transitions: 3,
    });
  });

  it("keeps the counts of the API, also a 0, when a row came since", async () => {
    const recorded = recordedRun({}, { status: "running" });
    const { api, service } = serviceOver(recorded);
    api.afterAnswer = () => {
      if (api.requests.length > 1) return;
      recorded.steps.push(step(1));
      recorded.issues.push(issue(1));
    };

    const run = await service.getTestRun("run-1");

    expect(run.transitions).toHaveLength(1);
    expect(run.deficiencies).toHaveLength(1);
    expect(run).toMatchObject({
      total_transitions: 0,
      successful_transitions: 0,
      deficiencies_found: 0,
    });
  });

  it.each([
    ["a total", coverage(80, 8, 10), [80, 8, 10]],
    ["a total and no visit", coverage(0, 0, 10), [0, 0, 10]],
    // The runner does not know the total and sends 0 for it.
    ["no total", coverage(0, 4, 0), [null, 4, null]],
    ["nothing", null, [null, null, null]],
  ])(
    "gives the coverage of a run that recorded %s",
    async (_what, recorded, [percentage, covered, total]) => {
      const { service } = serviceOver(recordedRun({}, { coverage: recorded }));

      const run = await service.getTestRunOverview("run-1");

      expect(run).toMatchObject({
        coverage_percentage: percentage,
        states_covered: covered,
        total_states: total,
      });
    }
  );

  it("counts the visited states of a run that recorded no coverage", async () => {
    const recorded = recordedRun({ steps: 2 });
    recorded.steps.push(step(3, { from_state: "Cart", to_state: "Checkout" }));
    const { service } = serviceOver(recorded);

    const run = await service.getTestRun("run-1");

    expect(run).toMatchObject({
      coverage_percentage: null,
      states_covered: 3,
      total_states: null,
    });
  });

  it.each([
    "pending",
    "running",
    "completed",
    "failed",
    "timeout",
    "cancelled",
    "paused",
  ] as const)("reads a run reported as %s back as that", async (status) => {
    const { service } = serviceOver(recordedRun({}, { status }));

    expect(await service.getTestRunOverview("run-1")).toMatchObject({ status });
    const list = await service.getTestRuns({ status });
    expect(list.items).toEqual([expect.objectContaining({ status })]);
  });

  it("exports the whole run", async () => {
    const { service } = serviceOver(recordedRun({ steps: 501, issues: 101 }));

    const file = await service.exportTestRun("run-1", "json");

    const run = JSON.parse(await file.text());
    expect(run.transitions).toHaveLength(501);
    expect(run.deficiencies).toHaveLength(101);
    expect(run.deficiencies[100]).toMatchObject({
      id: "issue-1",
      project_id: PROJECT_ID,
    });
    // One number of visited states, not a second one that can differ from it.
    expect(Object.keys(run).filter((key) => key.startsWith("states_"))).toEqual(
      ["states_covered"]
    );
  });

  it("compares two runs on every step", async () => {
    const before = recordedRun({ id: "run-1", steps: 501 });
    const after = recordedRun({ id: "run-2", steps: 501 });
    before.steps[500] = step(501, { to_state: "Checkout" });
    after.steps[500] = step(501, {
      to_state: "Checkout",
      status: "failed",
      error_message: "Element not found",
    });
    const { service } = serviceOver(before, after);

    const { comparison } = await service.compareTestRuns("run-1", "run-2");

    expect(comparison.regressions).toEqual([
      expect.objectContaining({
        from_state: "Home",
        to_state: "Checkout",
        run2_error: "Element not found",
      }),
    ]);
  });

  it("compares the numbers both runs recorded", async () => {
    const before = recordedRun(
      { id: "run-1", steps: 2 },
      { duration_seconds: 60, coverage: coverage(50, 5, 10) }
    );
    const after = recordedRun(
      { id: "run-2", steps: 3, issues: 1 },
      { duration_seconds: 90, coverage: coverage(80, 8, 10) }
    );
    const { service } = serviceOver(before, after);

    const { comparison } = await service.compareTestRuns("run-1", "run-2");

    expect(comparison).toMatchObject({
      coverage_diff: {
        percentage_change: 30,
        states_gained: 3,
        transitions_gained: 1,
      },
      execution_time_diff: { seconds_change: 30, percentage_change: 50 },
      deficiencies_diff: { new_count: 1, resolved_count: 0 },
    });
  });

  it.each([
    ["the first run", ["run-2", "run-1"]],
    ["the second run", ["run-1", "run-2"]],
  ] as const)(
    "gives no difference where %s has no number",
    async (_which, [run1, run2]) => {
      const { service } = serviceOver(
        recordedRun(
          { id: "run-1" },
          { duration_seconds: 60, coverage: coverage(50, 5, 10) }
        ),
        recordedRun(
          { id: "run-2" },
          {
            status: "running",
            ended_at: null,
            duration_seconds: null,
            coverage: coverage(0, 4, 0),
          }
        )
      );

      const { comparison } = await service.compareTestRuns(run1, run2);

      expect(comparison.coverage_diff.percentage_change).toBeNull();
      expect(comparison.execution_time_diff).toEqual({
        seconds_change: null,
        percentage_change: null,
      });
    }
  );

  it.each([
    [-62, 65],
    [65, -62],
  ])("works nothing out from a negative duration (%i, %i)", async (...both) => {
    const { service } = serviceOver(
      recordedRun({ id: "run-1" }, { duration_seconds: both[0] }),
      recordedRun({ id: "run-2" }, { duration_seconds: both[1] })
    );

    const { comparison } = await service.compareTestRuns("run-1", "run-2");

    expect(comparison.execution_time_diff).toEqual({
      seconds_change: null,
      percentage_change: null,
    });
  });

  it("gives no share of a run that took no time", async () => {
    const { service } = serviceOver(
      recordedRun({ id: "run-1" }, { duration_seconds: 0 }),
      recordedRun({ id: "run-2" }, { duration_seconds: 5 })
    );

    const { comparison } = await service.compareTestRuns("run-1", "run-2");

    expect(comparison.execution_time_diff).toEqual({
      seconds_change: 5,
      percentage_change: null,
    });
  });

  it("compares runs with the status each reported", async () => {
    const { service } = serviceOver(
      recordedRun({ id: "run-1" }, { status: "timeout" }),
      recordedRun({ id: "run-2" }, { status: "paused" })
    );

    const { run1, run2 } = await service.compareTestRuns("run-1", "run-2");

    expect([run1.status, run2.status]).toEqual(["timeout", "paused"]);
  });

  it("calls only a failed step a regression, and only its repair fixed", async () => {
    const before = recordedRun({ id: "run-1" });
    const after = recordedRun({ id: "run-2" });
    const look = {
      status: "failed",
      action_type: "find",
      duration_ms: 0,
    } as const;
    before.steps = [
      step(1, { to_state: "Skipped later" }),
      step(2, { to_state: "Not found later" }),
      step(3, { to_state: "Not found before", ...look }),
      step(4, { to_state: "Broken later" }),
      step(5, { to_state: "Broken before", status: "timeout" }),
      step(6, { to_state: "Gone later", ...look }),
      step(7, { to_state: "Never run", status: "skipped" }),
    ];
    after.steps = [
      step(1, { to_state: "Skipped later", status: "skipped" }),
      step(2, { to_state: "Not found later", ...look }),
      step(3, { to_state: "Not found before" }),
      step(4, { to_state: "Broken later", status: "error" }),
      step(5, { to_state: "Broken before" }),
      step(7, { to_state: "Never run", status: "skipped" }),
    ];
    const { service } = serviceOver(before, after);

    const { comparison } = await service.compareTestRuns("run-1", "run-2");

    const states = (rows: { to_state: string }[]) =>
      rows.map(({ to_state }) => to_state);
    expect(states(comparison.regressions)).toEqual(["Broken later"]);
    expect(states(comparison.fixed)).toEqual(["Broken before"]);
    expect(states(comparison.new_failures)).toEqual([]);
    expect(comparison.unchanged_count).toBe(1);
  });
});

describe("a run as a CSV file", () => {
  const exported = async (recorded: RecordedRun) => {
    const { service } = serviceOver(recorded);
    const file = await service.exportTestRun("run-1", "csv");
    return (await file.text()).split("\n");
  };

  it("leaves a cell empty where the run recorded nothing", async () => {
    const lines = await exported(
      recordedRun(
        {},
        {
          status: "cancelled",
          ended_at: null,
          duration_seconds: null,
          coverage: coverage(0, 4, 0),
        }
      )
    );

    expect(lines).toEqual([
      "id,project_id,workflow_name,status,start_time,end_time,duration_seconds,coverage_percentage",
      `run-1,${PROJECT_ID},Order a book,cancelled,${RECORDED_AT},,,`,
    ]);
  });

  it("keeps a recorded 0, and a name with quotes in one cell", async () => {
    const [, values] = await exported(
      recordedRun(
        {},
        {
          run_name: 'Order "Dune", twice',
          duration_seconds: 0,
          coverage: coverage(0, 0, 10),
        }
      )
    );

    expect(values).toBe(
      `run-1,${PROJECT_ID},"Order ""Dune"", twice",completed,${RECORDED_AT},${RECORDED_AT},0,0`
    );
  });
});

describe("the list of runs", () => {
  it("holds what the API lists, with what it counted", async () => {
    const { service } = serviceOver(
      recordedRun(
        { steps: 3, issues: 1 },
        {
          status: "running",
          ended_at: null,
          duration_seconds: null,
          run_type: "live_automation",
          error_message: "Waiting for the login",
          workflow_metadata: {
            workflow_id: "flow-1",
            workflow_name: "Checkout",
            total_states: 4,
            total_transitions: 6,
          },
        }
      )
    );

    const list = await service.getTestRuns({ project_id: PROJECT_ID });

    expect(list.items).toEqual([
      {
        id: "run-1",
        project_id: PROJECT_ID,
        run_type: "live_automation",
        workflow_id: "flow-1",
        workflow_name: "Checkout",
        status: "running",
        start_time: RECORDED_AT,
        end_time: null,
        duration_seconds: null,
        error_message: "Waiting for the login",
        created_at: RECORDED_AT,
        steps: { total: 3, succeeded: 3, failed: 0, skipped: 0 },
        issue_count: 1,
        first_failed_step: null,
        execution_mode: null,
      },
    ]);
  });
});

describe("the state graph", () => {
  it("counts every step of a run", async () => {
    const { service } = serviceOver(recordedRun({ steps: 501 }));

    const { nodes, edges } = await service.getStateGraph(PROJECT_ID, "flow-1");

    expect(nodes).toEqual([
      expect.objectContaining({ id: "Cart", visit_count: 501 }),
    ]);
    expect(edges).toEqual([
      expect.objectContaining({ id: "Home->Cart", attempt_count: 501 }),
    ]);
  });

  it("gives success rates as percentages", async () => {
    const recorded = recordedRun();
    recorded.steps = [
      step(1),
      step(2),
      step(3, { from_state: "Cart", to_state: "Checkout" }),
      step(4, { from_state: "Cart", to_state: "Checkout", status: "failed" }),
      step(5, { from_state: "Cart", to_state: "Search", status: "error" }),
    ];
    const { service } = serviceOver(recorded);

    const { nodes, edges } = await service.getStateGraph(PROJECT_ID, "flow-1");

    expect(nodes.map((node) => [node.id, node.success_rate])).toEqual([
      ["Cart", 100],
      ["Checkout", 50],
      ["Search", 0],
    ]);
    expect(edges.map((edge) => [edge.id, edge.success_rate])).toEqual([
      ["Home->Cart", 100],
      ["Cart->Checkout", 50],
      ["Cart->Search", 0],
    ]);
  });

  it.each([
    ["the runs", (url: URL) => url.pathname === RUNS],
    ["the steps of a run", (url: URL) => url.pathname.endsWith("/actions")],
  ] as const)("fails when %s cannot be read", async (_read, fails) => {
    const { api, service } = serviceOver(recordedRun({ steps: 1 }));
    api.failsWith = (url) => (fails(url) ? 500 : undefined);

    await expect(service.getStateGraph(PROJECT_ID, "flow-1")).rejects.toThrow(
      "failed: 500 - "
    );
  });
});

describe("the trend of a project", () => {
  // A chart draws these as heights: 100 times too much covers the whole page.
  it("keeps the percentages the API sends", async () => {
    const day = (date: string, success_rate: number): TrendDay => ({
      date,
      runs_count: 2,
      success_rate,
      avg_duration_seconds: 60,
      total_actions: 9,
      issues_count: 0,
    });
    const answer = {
      data_points: [day("2026-12-28", 80), day("2026-12-29", 100)],
    };
    const client = { get: () => Promise.resolve(answer) };
    const service = new TestingService(client as unknown as HttpClient);

    const days = await service.getCoverageTrends(PROJECT_ID);

    expect(days.map((d) => d.coverage_percentage)).toEqual([80, 100]);
  });
});

describe("deficiencies across runs", () => {
  /** 300 issues of which every second one is critical. */
  const halfCritical = () => {
    const recorded = recordedRun({ issues: 300 });
    recorded.issues = recorded.issues.map((row, index) =>
      index % 2 === 0 ? { ...row, severity: "critical" } : row
    );
    return recorded;
  };

  it.each(["json", "csv"] as const)(
    "exports every deficiency of the filter as %s, not the page on screen",
    async (format) => {
      const recorded = halfCritical();
      const { service } = serviceOver(recorded, recordedRun({ id: "run-2" }));

      const file = await service.exportDeficiencies(
        {
          project_id: PROJECT_ID,
          test_run_id: "run-1",
          severity: "critical",
          status: "open",
          page: 2,
          page_size: 20,
        },
        format
      );

      const text = await file.text();
      const exported: string[] =
        format === "json"
          ? ids(JSON.parse(text))
          : text
              .split("\n")
              .slice(1)
              .map((line) => line.split(",")[0] ?? "");
      expect(exported).toHaveLength(150);
      expect(exported).toEqual(
        ids(recorded.issues.filter((row) => row.severity === "critical"))
      );
    }
  );

  it.each([
    ["others leave the filter", { resolved: [4, 50, 120], reopened: [] }],
    // The total stays the same then.
    ["one leaves it and another enters", { resolved: [4], reopened: [120] }],
  ])(
    "exports every deficiency when %s meanwhile",
    async (_what, { resolved, reopened }) => {
      const recorded = recordedRun({ issues: 150 });
      const inOrder = ids(recorded.issues);
      const set = (indexes: number[], status: "open" | "resolved") => {
        for (const index of indexes) {
          const row = recorded.issues[index];
          if (row) recorded.issues[index] = { ...row, status };
        }
      };
      const { api, service } = serviceOver(recorded);
      set(reopened, "resolved");
      // After the first page, which holds the first hundred.
      api.afterAnswer = () => {
        set(resolved, "resolved");
        set(reopened, "open");
      };

      const file = await service.exportDeficiencies(
        { project_id: PROJECT_ID, status: "open" },
        "json"
      );

      const leftUnread = resolved.filter((index) => index >= 100);
      expect(ids(JSON.parse(await file.text()))).toEqual(
        inOrder.filter((_id, index) => !leftUnread.includes(index))
      );
    }
  );

  it("keeps a title with quotes in one cell of the CSV file", async () => {
    const recorded = recordedRun({ issues: 1 });
    recorded.issues = [issue(1, { title: 'Button "Buy", twice' })];
    const { service } = serviceOver(recorded);

    const file = await service.exportDeficiencies({}, "csv");

    expect((await file.text()).split("\n")).toEqual([
      "id,title,severity,status,state_name,created_at",
      `issue-1,"Button ""Buy"", twice",high,open,Cart,${RECORDED_AT}`,
    ]);
  });

  it.each([
    ['=HYPERLINK("https://x.test")', `"'=HYPERLINK(""https://x.test"")"`],
    ["@SUM(A1:A2)", "'@SUM(A1:A2)"],
    ["-1", "'-1"],
    ["one\rtwo", '"one\rtwo"'],
  ])(
    "writes the title %j as text and not as a formula",
    async (title, cell) => {
      const recorded = recordedRun({ issues: 1 });
      recorded.issues = [issue(1, { title })];
      const { service } = serviceOver(recorded);

      const file = await service.exportDeficiencies({}, "csv");

      expect(await file.text()).toContain(`\nissue-1,${cell},high,`);
    }
  );

  it("lists one page for the screen", async () => {
    const recorded = recordedRun({ issues: 101 });
    const { service } = serviceOver(recorded);

    const list = await service.getDeficiencies({
      project_id: PROJECT_ID,
      page: 2,
      page_size: 20,
    });

    expect(ids(list.items)).toEqual(ids(recorded.issues.slice(20, 40)));
    expect(list).toMatchObject({
      total: 101,
      page: 2,
      page_size: 20,
      total_pages: 6,
    });
  });
});

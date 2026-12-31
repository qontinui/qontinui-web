/**
 * A stand-in for the HTTP client under the testing service, for the tests of
 * the components that show test runs. It answers in the execution API's own
 * words, or fails as the real client does, so such a test covers the whole way
 * from the API's answer to the screen.
 *
 * A test file puts it in place with
 * `vi.mock("@/services/service-factory", () => import("@/test/executionApiFixture"))`.
 */

import type { ReactElement, ReactNode } from "react";
import { QueryClient, QueryClientProvider } from "@tanstack/react-query";
import { render } from "@testing-library/react";

import type { components } from "@/lib/api-client/generated-types";
import { AutomationOverviewService } from "@/services/automation-overview";
import {
  NO_CONNECTION_MESSAGE,
  REQUEST_TIMEOUT_MESSAGE,
  type HttpClient,
} from "@/services/http-client";
import { TestingService } from "@/services/testing-service";

type Run = components["schemas"]["ExecutionRunDetailWithReason"];
type Step = components["schemas"]["ActionExecutionResponse"];
type Issue = components["schemas"]["ExecutionIssueDetail"];
type ListedIssue = components["schemas"]["ExecutionIssueResponse"];
type ListedRun = components["schemas"]["ExecutionRunSummary"];
type Automation = components["schemas"]["AutomationSummary"];
type FailingStep = components["schemas"]["FailingStep"];

/** What a test says of a run. The counts follow from its rows if left out. */
type RunFields = Partial<Omit<Run, "stats">> & {
  stats?: Partial<Run["stats"]>;
};

export const RUN_ID = "7d1f2a34-5b6c-4d7e-8f90-a1b2c3d4e5f6";
export const OTHER_RUN_ID = "0b9c8d7e-6f5a-4b3c-9d2e-1f0a9b8c7d6e";

/** What a read can fail with while the run exists, and what the page says. */
export const FAILED_READS: [reason: number | string, cause: string][] = [
  [
    422,
    "The service refused the request. This is a fault in Qontinui, not in your data.",
  ],
  [
    500,
    "The service that holds this information isn't responding right now. Try again in a few minutes.",
  ],
  [
    NO_CONNECTION_MESSAGE,
    "This device has no internet connection. Check the connection, then try again.",
  ],
  [
    REQUEST_TIMEOUT_MESSAGE,
    "The service took too long to answer. It may be starting up. Try again in a minute.",
  ],
];

const RUNS = "/api/v1/execution/runs";
const AUTOMATIONS = "/api/v1/execution/runs/workflows";
const FAILING_STEPS = "/api/v1/execution/analytics/reliability";
const ISSUES = "/api/v1/execution/issues";
const RECORDED_AT = "2026-12-29T08:00:00Z";

/** What the HTTP client throws for an answer that is no success. */
const refusal = (url: URL, status: number) =>
  new Error(
    `GET ${url.pathname}${url.search} failed: ${status} - {"error":"REFUSED"}`
  );

/** The API refuses a larger page. */
const LARGEST_PAGE = { runs: 100, actions: 500, issues: 100 };

function page(url: URL, list: keyof typeof LARGEST_PAGE, rows: unknown[]) {
  const limit = Number(url.searchParams.get("limit") ?? 50);
  if (limit > LARGEST_PAGE[list]) throw refusal(url, 422);
  const offset = Number(url.searchParams.get("offset") ?? 0);
  return {
    [list]: rows.slice(offset, offset + limit),
    pagination: {
      total: rows.length,
      limit,
      offset,
      has_more: offset + limit < rows.length,
    },
  };
}

/** The statuses that the API counts as failed. */
const FAILED: Step["status"][] = ["failed", "timeout", "error"];

/** What only the answer for one issue has: a list leaves it out. */
const ISSUE_DETAILS = [
  "action_sequence_number",
  "assigned_to",
  "error_details",
  "metadata",
  "reproduction_steps",
  "resolution_notes",
  "screenshots",
] as const;

function listedIssue(issue: Issue): ListedIssue {
  const row = { ...issue };
  for (const field of ISSUE_DETAILS) delete row[field];
  return row;
}

/** A run as the list serves it: with its counts, and without its coverage. */
function listed(run: Run, steps: Step[], issues: Issue[]): ListedRun {
  const failed = steps.filter((step) => FAILED.includes(step.status));
  const succeeded = steps.filter((step) => step.status === "success");
  const [first] = failed;
  const mode = run.configuration?.execution_mode;
  const row = { ...run } as Partial<Run>;
  delete row.coverage;
  delete row.stats;
  return {
    ...(row as Omit<Run, "coverage" | "stats">),
    steps: {
      total: steps.length,
      succeeded: succeeded.length,
      failed: failed.length,
      skipped: steps.length - succeeded.length - failed.length,
    },
    issue_count: issues.length,
    error_message: run.error_message ?? null,
    first_failed_step: first
      ? {
          number: steps.indexOf(first) + 1,
          name: first.action_name,
          type: first.action_type,
          error_message: first.error_message ?? null,
        }
      : null,
    execution_mode: typeof mode === "string" ? mode : null,
  };
}

class FakeExecutionApi {
  /** The address of every request, oldest first. */
  requests: URL[] = [];
  /**
   * What the request for a path fails with: a status of the API, or the text
   * the HTTP client throws when no answer came. `undefined` answers it.
   */
  failsWith: (path: string) => number | string | undefined = () => undefined;
  /** What the API says of the automations and of the steps that fail. */
  automations: Automation[] = [];
  failingSteps: FailingStep[] = [];
  /** What the answer to the request for a path waits for. */
  waitsFor: (path: string) => Promise<void> | undefined = () => undefined;

  private recorded = new Map<
    string,
    { run: Run; steps: Step[]; issues: Issue[] }
  >();

  reset() {
    this.requests = [];
    this.failsWith = () => undefined;
    this.waitsFor = () => undefined;
    this.recorded.clear();
    this.automations = [];
    this.failingSteps = [];
  }

  /** Records a run, oldest step first. What a test leaves out is filled in. */
  record(
    { stats, ...fields }: RunFields = {},
    steps: Partial<Step>[] = [],
    issues: Partial<Issue>[] = []
  ) {
    const id = fields.id ?? RUN_ID;
    const ended = (...statuses: Step["status"][]) =>
      steps.filter((step) => statuses.includes(step.status ?? "success"))
        .length;
    const run: Run = {
      id,
      project_id: "project-1",
      run_type: "qa_test",
      run_name: "Order a book",
      status: "completed",
      started_at: RECORDED_AT,
      ended_at: RECORDED_AT,
      duration_seconds: 65,
      runner_metadata: {
        runner_version: "1.0.0",
        os: "linux",
        hostname: "desk",
      },
      workflow_metadata: {
        workflow_id: "flow-1",
        workflow_name: "",
        total_states: 0,
        total_transitions: 0,
      },
      configuration: {},
      coverage: null,
      error_message: null,
      created_at: RECORDED_AT,
      updated_at: RECORDED_AT,
      stats: {
        total_actions: steps.length,
        successful_actions: ended("success"),
        failed_actions: ended(...FAILED),
        timeout_actions: ended("timeout"),
        skipped_actions: ended("skipped", "pending"),
        total_issues: issues.length,
        total_screenshots: 0,
        unique_actions_executed: 0,
        unique_states_visited: 0,
        ...stats,
      },
      ...fields,
    };

    this.recorded.set(id, {
      run,
      steps: steps.map((step, index) => ({
        id: `${id}-step-${index + 1}`,
        run_id: id,
        sequence_number: index + 1,
        action_type: "click",
        action_name: `Step ${index + 1}`,
        status: "success",
        started_at: RECORDED_AT,
        completed_at: RECORDED_AT,
        duration_ms: 120,
        from_state: "Home",
        to_state: "Cart",
        error_message: null,
        llm_metrics: null,
        ...step,
      })),
      issues: issues.map((issue, index) => ({
        id: `${id}-issue-${index + 1}`,
        run_id: id,
        issue_type: "visual",
        severity: "high",
        status: "open",
        source: "automation",
        title: `Issue ${index + 1}`,
        description: "",
        state_name: "Cart",
        screenshot_count: 0,
        created_at: RECORDED_AT,
        updated_at: RECORDED_AT,
        reproduction_steps: [],
        error_details: {},
        ...issue,
      })),
    });
  }

  async get(address: string): Promise<unknown> {
    const url = new URL(address, "https://api.test");
    this.requests.push(url);
    await this.waitsFor(url.pathname);

    const reason = this.failsWith(url.pathname);
    if (typeof reason === "string") throw new Error(reason);
    if (reason !== undefined) throw refusal(url, reason);
    return this.answer(url);
  }

  /** Changes an issue: the only record that the pages change. */
  async put(address: string, change: Partial<Issue>): Promise<unknown> {
    const url = new URL(address, "https://api.test");
    const reason = this.failsWith(url.pathname);
    if (reason !== undefined) throw refusal(url, Number(reason));
    return listedIssue(Object.assign(this.issue(url), change));
  }

  private issue(url: URL): Issue {
    const id = url.pathname.slice(`${ISSUES}/`.length);
    const found = [...this.recorded.values()]
      .flatMap(({ issues }) => issues)
      .find((issue) => issue.id === id);
    if (!found) throw refusal(url, 404);
    return found;
  }

  private answer(url: URL): unknown {
    const asked = (field: string, value: string | undefined) =>
      (url.searchParams.get(field) ?? value) === value;
    const recorded = [...this.recorded.values()].filter(({ run }) =>
      asked("project_id", run.project_id)
    );
    if (url.pathname === AUTOMATIONS) return this.automations;
    if (url.pathname === FAILING_STEPS) {
      const limit = Number(url.searchParams.get("limit") ?? 50);
      if (limit > 100) throw refusal(url, 422);
      return this.failingSteps.slice(0, limit);
    }
    if (url.pathname === RUNS) {
      const runs = recorded
        .filter(
          ({ run }) =>
            asked("status", run.status) &&
            asked("run_type", run.run_type) &&
            asked("workflow_id", run.workflow_metadata?.workflow_id) &&
            asked("workflow_name", run.workflow_metadata?.workflow_name) &&
            !(
              url.searchParams.get("without_workflow_id") === "true" &&
              run.workflow_metadata?.workflow_id
            )
        )
        .map(({ run, steps, issues }) => listed(run, steps, issues));
      return page(url, "runs", runs);
    }
    if (url.pathname === ISSUES) {
      const search = (url.searchParams.get("search") ?? "").toLowerCase();
      if (search.length > 200) throw refusal(url, 422);
      return page(
        url,
        "issues",
        recorded
          .flatMap(({ issues }) => issues)
          .filter(
            (issue) =>
              asked("run_id", issue.run_id) &&
              asked("status", issue.status) &&
              asked("severity", issue.severity) &&
              [issue.title, issue.description, issue.state_name].some((text) =>
                text?.toLowerCase().includes(search)
              )
          )
          .map(listedIssue)
      );
    }
    if (url.pathname.startsWith(`${ISSUES}/`)) return this.issue(url);

    const [id = "", list] = url.pathname.slice(`${RUNS}/`.length).split("/");
    if (!/^[0-9a-f]{8}(-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(id)) {
      throw refusal(url, 422);
    }
    const found = this.recorded.get(id);
    if (!found) throw refusal(url, 404);
    if (list === "actions") return page(url, "actions", found.steps);
    if (list === "issues")
      return page(url, "issues", found.issues.map(listedIssue));
    return found.run;
  }
}

export const api = new FakeExecutionApi();

/** The real services, over the stand-in. */
export const testingService = new TestingService(api as unknown as HttpClient);
export const automationOverviewService = new AutomationOverviewService(
  api as unknown as HttpClient
);

/** Renders with a query client of its own, which reads each thing once. */
export function renderWithQueries(ui: ReactElement) {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false }, mutations: { retry: false } },
  });
  const wrapper = ({ children }: { children: ReactNode }) => (
    <QueryClientProvider client={client}>{children}</QueryClientProvider>
  );
  return { client, ...render(ui, { wrapper }) };
}

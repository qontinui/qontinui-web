import type { components } from "@/lib/api-client/generated-types";
import { escapeCSVField } from "@/utils/exportCSV";

import { fetchAllPages } from "./fetch-all-pages";
import { HttpClient } from "./http-client";
import { isFailedStep, stepOutcome } from "./test-run-steps";

type ListedRun = components["schemas"]["ExecutionRunSummary"];
type RunDetail = components["schemas"]["ExecutionRunDetailWithReason"];
type RecordedAction = components["schemas"]["ActionExecutionResponse"];

/**
 * Rows read in one request: the most the API serves for each list. It answers
 * 422 to a request for more.
 */
const STEPS_PER_PAGE = 500;
const DEFICIENCIES_PER_PAGE = 100;

// Re-export types for backward compatibility
// These now map to the unified execution types
export type TestRunStatus = components["schemas"]["RunStatus"];
export type TransitionStatus = components["schemas"]["ActionStatus"];
export type DeficiencySeverity =
  | "critical"
  | "high"
  | "medium"
  | "low"
  | "info";
export type DeficiencyStatus = "open" | "in_progress" | "resolved" | "wont_fix";
export type DeficiencyType =
  | "functional"
  | "visual"
  | "performance"
  | "crash"
  | "timeout"
  | "assertion"
  | "state_mismatch"
  | "element_not_found"
  | "other";

export interface Pagination {
  total: number;
  limit: number;
  offset: number;
  has_more: boolean;
}

/**
 * Backend response shape for one issue of a run
 */
interface ExecutionIssueBackend {
  id: string;
  run_id: string;
  issue_type: string;
  severity: string;
  status: string;
  source: string;
  title: string;
  description: string;
  state_name?: string | null;
  action_sequence_number?: number;
  reproduction_steps?: string[];
  created_at: string;
  updated_at: string;
}

/** What a list of runs and a run's own answer have in common. */
export interface TestRun {
  id: string;
  project_id: string;
  run_type: components["schemas"]["RunType"];
  workflow_id: string;
  workflow_name: string;
  /** As it was reported. "completed" says that the run ended, not how. */
  status: TestRunStatus;
  start_time: string;
  end_time: string | null;
  duration_seconds: number | null;
  /** Why the run stopped, or null when it recorded no reason. */
  error_message: string | null;
  created_at: string;
}

/** A run as a list holds it, with what the API counted in its records. */
export interface ListedTestRun
  extends
    TestRun,
    Pick<
      ListedRun,
      "steps" | "issue_count" | "first_failed_step" | "execution_mode"
    > {}

/** The run's own answer: everything but its steps and its deficiencies. */
export interface TestRunOverview extends TestRun {
  total_transitions: number;
  successful_transitions: number;
  deficiencies_found: number;
  /** Null when the run recorded no total to take a share of. */
  coverage_percentage: number | null;
  /** Null when the run recorded no coverage; its steps still tell. */
  states_covered: number | null;
  /** Null when the run recorded no total. */
  total_states: number | null;
  updated_at: string | null;
}

/** Every step of a run, and the state coverage worked out from them. */
export interface TestRunSteps {
  transitions: TransitionResult[];
  state_coverage: StateCoverage[];
  /** With the state the run began in, which no step has to lead to. */
  states_visited: number;
}

export interface TestRunDetail
  extends TestRunOverview, Omit<TestRunSteps, "states_visited"> {
  /**
   * Counted from the steps with `stepOutcome`, which leaves out a look for an
   * image that found nothing. The page of a run with its export, the comparison
   * and the state graph do so; what the API counts for the overview and the
   * lists of runs has such looks as failed. Only the runner's old reporting code
   * sends them. They are left out until Phase 7 of the plan
   * 2026-12-29-the-runner-reports-how-an-automation-run-really-ended.
   */
  failed_transitions: number;
  /** What the run recorded, or else the states its steps visited. */
  states_covered: number;
  deficiencies: Deficiency[];
}

export interface RunWithSteps extends TestRunOverview {
  transitions: TransitionResult[];
}

export interface TransitionResult {
  id: string;
  test_run_id: string;
  from_state: string;
  to_state: string;
  action_type: string;
  action_name: string;
  /** As it was reported; `stepOutcome` says what it means. */
  status: TransitionStatus;
  duration_ms: number;
  error_message: string | null;
  executed_at: string;
}

export interface Deficiency {
  id: string;
  test_run_id: string;
  project_id: string;
  severity: DeficiencySeverity;
  status: DeficiencyStatus;
  title: string;
  description: string;
  state_name: string;
  /** Only `getDeficiency` reads them: a list leaves them out. */
  reproduction_steps?: string[];
  created_at: string;
  updated_at: string;
}

export interface StateCoverage {
  state_name: string;
  times_visited: number;
  successful_visits: number;
  failed_visits: number;
  /** Null when none of its steps has a duration. */
  average_duration_ms: number | null;
}

export interface TestRunFilters {
  project_id?: string;
  workflow_id?: string;
  workflow_name?: string;
  /** Only runs that recorded no id of an automation. */
  without_workflow_id?: boolean;
  /** Every type when left out. */
  run_type?: TestRun["run_type"];
  status?: TestRun["status"];
  start_date?: string;
  end_date?: string;
  page?: number;
  page_size?: number;
}

export interface DeficiencyFilters {
  project_id?: string;
  test_run_id?: string;
  severity?: Deficiency["severity"];
  status?: Deficiency["status"];
  /** In the title, the description or the state. At most 200 characters. */
  search?: string;
  page?: number;
  page_size?: number;
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface DiffRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  change_percentage: number;
  pixel_count?: number;
}

/**
 * Service for managing testing history and results
 */
export class TestingService {
  constructor(private httpClient: HttpClient) {}

  /**
   * Fetch test runs with optional filters
   * Now calls the unified execution API
   */
  async getTestRuns(
    filters?: TestRunFilters
  ): Promise<PaginatedResponse<ListedTestRun>> {
    const params = new URLSearchParams();

    if (filters) {
      // Map test run filters to execution filters
      if (filters.project_id) params.append("project_id", filters.project_id);
      if (filters.workflow_id)
        params.append("workflow_id", filters.workflow_id);
      if (filters.workflow_name)
        params.append("workflow_name", filters.workflow_name);
      if (filters.without_workflow_id)
        params.append("without_workflow_id", "true");
      if (filters.run_type) params.append("run_type", filters.run_type);
      if (filters.status) params.append("status", filters.status);
      if (filters.start_date) params.append("start_date", filters.start_date);
      if (filters.end_date) params.append("end_date", filters.end_date);
      if (filters.page !== undefined) {
        const limit = filters.page_size || 20;
        params.append("limit", String(limit));
        params.append("offset", String((filters.page - 1) * limit));
      } else if (filters.page_size) {
        params.append("limit", String(filters.page_size));
      }
    }

    const queryString = params.toString();
    // Use the new unified execution API
    const url = `/api/v1/execution/runs${queryString ? `?${queryString}` : ""}`;

    // Backend returns: { runs: [...], pagination: { total, limit, offset, has_more } }
    // Frontend expects: { items: [...], total, page, page_size, total_pages }
    const response = await this.httpClient.get<{
      runs: ListedRun[];
      pagination: {
        total: number;
        limit: number;
        offset: number;
        has_more: boolean;
      };
    }>(url);

    const limit = response.pagination.limit || 20;
    const page = Math.floor(response.pagination.offset / limit) + 1;
    const total_pages = Math.ceil(response.pagination.total / limit);

    return {
      items: response.runs.map((run) => ({
        ...this.toTestRun(run),
        steps: run.steps,
        issue_count: run.issue_count,
        first_failed_step: run.first_failed_step,
        execution_mode: run.execution_mode,
      })),
      total: response.pagination.total,
      page,
      page_size: limit,
      total_pages,
    };
  }

  /**
   * Map what a list of runs and a run's own answer have in common
   */
  private toTestRun(run: ListedRun | RunDetail): TestRun {
    return {
      id: run.id,
      project_id: run.project_id,
      run_type: run.run_type,
      workflow_id: run.workflow_metadata?.workflow_id ?? "",
      workflow_name: run.workflow_metadata?.workflow_name || run.run_name,
      status: run.status,
      start_time: run.started_at,
      end_time: run.ended_at ?? null,
      duration_seconds: run.duration_seconds ?? null,
      error_message: run.error_message || null,
      created_at: run.created_at,
    };
  }

  /**
   * Fetch a single test run with every step and every deficiency, for a file
   * that holds all of it. It fails when a part fails.
   */
  async getTestRun(id: string): Promise<TestRunDetail> {
    const run = await this.getTestRunOverview(id);
    const [{ transitions, state_coverage, states_visited }, deficiencies] =
      await Promise.all([
        this.getTestRunSteps(id),
        this.getTestRunDeficiencies(id, run.project_id),
      ]);

    return {
      ...run,
      failed_transitions: transitions.filter(isFailedStep).length,
      states_covered: run.states_covered ?? states_visited,
      transitions,
      deficiencies,
      state_coverage,
    };
  }

  /**
   * Fetch a test run with every step, for a reader that needs both or neither
   */
  async getRunWithSteps(id: string): Promise<RunWithSteps> {
    const [run, { transitions }] = await Promise.all([
      this.getTestRunOverview(id),
      this.getTestRunSteps(id),
    ]);
    return { ...run, transitions };
  }

  /**
   * Fetch what a test run says about itself: name, status, times, the API's
   * counts and the reason it stopped. Its steps and deficiencies are read apart.
   */
  async getTestRunOverview(id: string): Promise<TestRunOverview> {
    const run = await this.httpClient.get<RunDetail>(
      `/api/v1/execution/runs/${id}`
    );
    const { stats, coverage } = run;
    // The runner does not know how many states there are and sends 0.
    const total_states = coverage?.states_total || null;

    return {
      ...this.toTestRun(run),
      total_transitions: stats.total_actions,
      successful_transitions: stats.successful_actions,
      deficiencies_found: stats.total_issues,
      coverage_percentage:
        coverage && total_states ? coverage.coverage_percentage : null,
      states_covered: coverage?.states_covered ?? null,
      total_states,
      updated_at: run.updated_at ?? null,
    };
  }

  /**
   * Fetch every step of a test run, oldest first, and the state coverage worked
   * out from them
   */
  async getTestRunSteps(id: string): Promise<TestRunSteps> {
    const actions = await this.fetchRunActions(id);

    const transitions: TransitionResult[] = actions.map((action) => ({
      id: action.id,
      test_run_id: action.run_id,
      from_state: action.from_state || "",
      to_state: action.to_state || "",
      action_type: action.action_type,
      action_name: action.action_name,
      status: action.status,
      duration_ms: action.duration_ms,
      error_message: action.error_message || null,
      executed_at: action.started_at,
    }));

    // A step that was skipped, is still to come or only looked for an image
    // went to no state, so it counts neither as a visit nor as a failed one.
    const visits = new Map<
      string,
      { total: number; success: number; timed: number; duration: number }
    >();
    const visited = new Set<string>();
    for (const step of transitions) {
      const outcome = stepOutcome(step);
      if (!["succeeded", "failed"].includes(outcome)) continue;
      if (step.from_state) visited.add(step.from_state);
      if (!step.to_state) continue;
      visited.add(step.to_state);
      const state = visits.get(step.to_state) ?? {
        total: 0,
        success: 0,
        timed: 0,
        duration: 0,
      };
      state.total++;
      // The API sends 0 for a duration that nobody recorded.
      if (step.duration_ms > 0) {
        state.timed++;
        state.duration += step.duration_ms;
      }
      if (outcome === "succeeded") state.success++;
      visits.set(step.to_state, state);
    }

    const state_coverage: StateCoverage[] = Array.from(
      visits,
      ([state_name, { total, success, timed, duration }]) => ({
        state_name,
        times_visited: total,
        successful_visits: success,
        failed_visits: total - success,
        average_duration_ms: timed ? Math.round(duration / timed) : null,
      })
    );

    return { transitions, state_coverage, states_visited: visited.size };
  }

  /**
   * Fetch every deficiency of a test run, newest first. The answer does not
   * name the project; pass `projectId` to have it on each deficiency.
   */
  async getTestRunDeficiencies(
    id: string,
    projectId?: string
  ): Promise<Deficiency[]> {
    const issues = await fetchAllPages(
      DEFICIENCIES_PER_PAGE,
      async (limit, offset) => {
        const page = await this.httpClient.get<{
          issues: ExecutionIssueBackend[];
          pagination: Pagination;
        }>(
          `/api/v1/execution/runs/${id}/issues?limit=${limit}&offset=${offset}`
        );
        return {
          items: page.issues,
          hasMore: page.pagination.has_more,
        };
      }
    );
    return issues.map((issue) => this.toDeficiency(issue, projectId));
  }

  /**
   * Fetch every step of a run as the API sends it
   */
  private fetchRunActions(runId: string): Promise<RecordedAction[]> {
    return fetchAllPages(STEPS_PER_PAGE, async (limit, offset) => {
      const page = await this.httpClient.get<{
        actions: RecordedAction[];
        pagination: Pagination;
      }>(
        `/api/v1/execution/runs/${runId}/actions?limit=${limit}&offset=${offset}`
      );
      return {
        items: page.actions,
        hasMore: page.pagination.has_more,
      };
    });
  }

  /**
   * Map an execution issue to a deficiency for backward compatibility
   */
  private toDeficiency(
    issue: ExecutionIssueBackend,
    projectId = ""
  ): Deficiency {
    return {
      id: issue.id,
      test_run_id: issue.run_id,
      project_id: projectId,
      severity: issue.severity as DeficiencySeverity,
      status: issue.status as DeficiencyStatus,
      title: issue.title,
      description: issue.description,
      state_name: issue.state_name || "",
      reproduction_steps: issue.reproduction_steps,
      created_at: issue.created_at,
      updated_at: issue.updated_at,
    };
  }

  /**
   * Map deficiency filters to execution issue filters. The paging of the
   * filters is left to the caller: a list shows one page, an export reads all.
   */
  private issueFilterParams(filters: DeficiencyFilters): URLSearchParams {
    const params = new URLSearchParams();
    if (filters.project_id) params.append("project_id", filters.project_id);
    if (filters.test_run_id) params.append("run_id", filters.test_run_id);
    if (filters.severity) params.append("severity", filters.severity);
    if (filters.status) params.append("status", filters.status);
    if (filters.search) params.append("search", filters.search);
    return params;
  }

  /** Fetch one deficiency with its steps to reproduce. */
  async getDeficiency(id: string): Promise<Deficiency> {
    const issue = await this.httpClient.get<ExecutionIssueBackend>(
      `/api/v1/execution/issues/${id}`
    );
    return this.toDeficiency(issue);
  }

  /**
   * Fetch deficiencies with optional filters
   * Now calls the unified execution issues API
   */
  async getDeficiencies(
    filters?: DeficiencyFilters
  ): Promise<PaginatedResponse<Deficiency>> {
    const params = this.issueFilterParams(filters ?? {});

    if (filters) {
      if (filters.page !== undefined) {
        const limit = filters.page_size || 20;
        params.append("limit", String(limit));
        params.append("offset", String((filters.page - 1) * limit));
      } else if (filters.page_size) {
        params.append("limit", String(filters.page_size));
      }
    }

    const queryString = params.toString();
    // Use the new unified execution issues API
    const url = `/api/v1/execution/issues${queryString ? `?${queryString}` : ""}`;

    const response = await this.httpClient.get<{
      issues: ExecutionIssueBackend[];
      pagination: Pagination;
      summary?: {
        by_severity: Record<string, number>;
        by_status: Record<string, number>;
        by_type: Record<string, number>;
      };
    }>(url);

    const limit = response.pagination.limit || 20;
    const page = Math.floor(response.pagination.offset / limit) + 1;
    const total_pages = Math.ceil(response.pagination.total / limit);

    // Transform execution issues to deficiencies for backward compatibility
    const items = response.issues.map((issue) =>
      this.toDeficiency(issue, filters?.project_id)
    );

    return {
      items,
      total: response.pagination.total,
      page,
      page_size: limit,
      total_pages,
    };
  }

  /**
   * Update a deficiency
   * Now calls the unified execution issues API
   */
  async updateDeficiency(
    id: string,
    data: Partial<Deficiency>
  ): Promise<Deficiency> {
    // Map deficiency fields to execution issue update fields
    const updateData: Record<string, unknown> = {};
    if (data.status) updateData.status = data.status;
    if (data.severity) updateData.severity = data.severity;

    const issue = await this.httpClient.put<ExecutionIssueBackend>(
      `/api/v1/execution/issues/${id}`,
      updateData
    );

    return this.toDeficiency(issue, data.project_id);
  }

  /**
   * Export test run data
   * Note: Export endpoint needs to be implemented in execution API.
   * For now, fetches the run data and converts to requested format client-side.
   */
  async exportTestRun(
    id: string,
    format: "json" | "csv" | "pdf"
  ): Promise<Blob> {
    // Fetch the run data
    const runData = await this.getTestRun(id);

    if (format === "json") {
      return new Blob([JSON.stringify(runData, null, 2)], {
        type: "application/json",
      });
    } else if (format === "csv") {
      // Convert to CSV format
      const headers = [
        "id",
        "project_id",
        "workflow_name",
        "status",
        "start_time",
        "end_time",
        "duration_seconds",
        "coverage_percentage",
      ];
      const values = [
        runData.id,
        runData.project_id,
        runData.workflow_name,
        runData.status,
        runData.start_time,
        runData.end_time ?? "",
        String(runData.duration_seconds ?? ""),
        String(runData.coverage_percentage ?? ""),
      ];
      const csv =
        headers.join(",") + "\n" + values.map(escapeCSVField).join(",");
      return new Blob([csv], { type: "text/csv" });
    } else {
      // PDF export not supported client-side
      throw new Error("PDF export requires server-side implementation");
    }
  }

  /**
   * Export every deficiency the filters match, not only the page on screen
   * Note: Export endpoint needs to be implemented in execution API.
   * For now, fetches the issue data and converts to requested format client-side.
   */
  async exportDeficiencies(
    filters: DeficiencyFilters,
    format: "json" | "csv"
  ): Promise<Blob> {
    const issues = await fetchAllPages(
      DEFICIENCIES_PER_PAGE,
      async (limit, offset) => {
        const params = this.issueFilterParams(filters);
        params.append("limit", String(limit));
        params.append("offset", String(offset));
        const page = await this.httpClient.get<{
          issues: ExecutionIssueBackend[];
          pagination: Pagination;
        }>(`/api/v1/execution/issues?${params.toString()}`);
        return {
          items: page.issues,
          hasMore: page.pagination.has_more,
        };
      }
    );
    const items = issues.map((issue) =>
      this.toDeficiency(issue, filters.project_id)
    );

    if (format === "json") {
      return new Blob([JSON.stringify(items, null, 2)], {
        type: "application/json",
      });
    } else {
      // Convert to CSV format
      const headers = [
        "id",
        "title",
        "severity",
        "status",
        "state_name",
        "created_at",
      ];
      const rows = items.map((item) =>
        [
          item.id,
          item.title,
          item.severity,
          item.status,
          item.state_name,
          item.created_at,
        ]
          .map(escapeCSVField)
          .join(",")
      );
      const csv = headers.join(",") + "\n" + rows.join("\n");
      return new Blob([csv], { type: "text/csv" });
    }
  }
}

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
  /** Counted from the steps: the API's own count leaves some failures out. */
  failed_transitions: number;
  /** What the run recorded, or else the states its steps visited. */
  states_covered: number;
  deficiencies: Deficiency[];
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
  severity: "critical" | "high" | "medium" | "low";
  status: "open" | "in_progress" | "resolved" | "wont_fix";
  title: string;
  description: string;
  state_name: string;
  transition_from: string | null;
  transition_to: string | null;
  error_message: string | null;
  reproduction_steps: string[];
  expected_behavior: string;
  actual_behavior: string;
  assigned_to: string | null;
  resolved_at: string | null;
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

export interface CoverageTrend {
  date: string;
  coverage_percentage: number;
  states_covered: number;
  total_states: number;
  test_run_count: number;
}

export interface ReliabilityStats {
  overall_success_rate: number;
  total_transitions_tested: number;
  successful_transitions: number;
  failed_transitions: number;
  average_transition_time_ms: number;
  most_reliable_transitions: TransitionReliability[];
  least_reliable_transitions: TransitionReliability[];
  state_reliability: StateReliability[];
}

export interface TransitionReliability {
  from_state: string;
  to_state: string;
  action_type: string;
  success_rate: number;
  total_attempts: number;
  average_duration_ms: number;
}

export interface StateReliability {
  state_name: string;
  visit_count: number;
  success_rate: number;
  average_duration_ms: number;
}

export interface StateGraphData {
  nodes: GraphNode[];
  edges: GraphEdge[];
}

export interface GraphNode {
  id: string;
  label: string;
  visit_count: number;
  /** A percentage, 0 to 100. */
  success_rate: number;
  type: "start" | "end" | "normal";
}

export interface GraphEdge {
  id: string;
  source: string;
  target: string;
  label: string;
  /** A percentage, 0 to 100. */
  success_rate: number;
  attempt_count: number;
}

export interface TestRunFilters {
  project_id?: string;
  workflow_id?: string;
  /** For the runs of an automation that recorded no id. */
  workflow_name?: string;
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
  search?: string;
  page?: number;
  page_size?: number;
  sort_by?: "created_at" | "severity" | "status";
  sort_order?: "asc" | "desc";
}

export interface PaginatedResponse<T> {
  items: T[];
  total: number;
  page: number;
  page_size: number;
  total_pages: number;
}

export interface TransitionComparison {
  from_state: string;
  to_state: string;
  status: "passed" | "failed" | "new" | "fixed";
  run1_success: boolean;
  run2_success: boolean;
  run1_error?: string | null;
  run2_error?: string | null;
  error?: string | null;
}

export interface CoverageDiff {
  /** Null unless both runs have a percentage. */
  percentage_change: number | null;
  states_gained: number;
  transitions_gained: number;
}

export interface DeficienciesDiff {
  new_count: number;
  resolved_count: number;
}

export interface ExecutionTimeDiff {
  /** Null unless both runs have a duration that can be right. */
  seconds_change: number | null;
  /** Null, too, when the first run took no time. */
  percentage_change: number | null;
}

export interface DiffRegion {
  x: number;
  y: number;
  width: number;
  height: number;
  change_percentage: number;
  pixel_count?: number;
}

export interface TestRunComparisonData {
  run1: TestRunDetail;
  run2: TestRunDetail;
  comparison: {
    coverage_diff: CoverageDiff;
    deficiencies_diff: DeficienciesDiff;
    execution_time_diff: ExecutionTimeDiff;
    regressions: TransitionComparison[];
    fixed: TransitionComparison[];
    new_failures: TransitionComparison[];
    unchanged_count: number;
  };
}

/**
 * A run's start and end come from two clocks. When they disagree the duration
 * can be negative, and then nothing can be worked out from it.
 */
const possibleDuration = ({ duration_seconds }: TestRunOverview) =>
  duration_seconds !== null && duration_seconds >= 0 ? duration_seconds : null;

/** No difference where one of the two has no number. */
function difference(
  before: number | null,
  after: number | null
): number | null {
  return before === null || after === null ? null : after - before;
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
   * Fetch a single test run with every step and every deficiency, for readers
   * that need all of it, such as export and compare. It fails when a part fails.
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
      severity: issue.severity as "critical" | "high" | "medium" | "low",
      status: issue.status as "open" | "in_progress" | "resolved" | "wont_fix",
      title: issue.title,
      description: issue.description,
      state_name: issue.state_name || "",
      transition_from: null,
      transition_to: null,
      error_message: null,
      reproduction_steps: issue.reproduction_steps || [],
      expected_behavior: "",
      actual_behavior: "",
      assigned_to: null,
      resolved_at: null,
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
    return params;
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
    if (data.assigned_to) updateData.assigned_to_user_id = data.assigned_to;

    const issue = await this.httpClient.put<ExecutionIssueBackend>(
      `/api/v1/execution/issues/${id}`,
      updateData
    );

    return this.toDeficiency(issue, data.project_id);
  }

  /**
   * Fetch coverage trends over time
   * Now calls the unified execution analytics API
   */
  async getCoverageTrends(
    projectId: string,
    startDate?: string,
    endDate?: string
  ): Promise<CoverageTrend[]> {
    const params = new URLSearchParams({ project_id: projectId });

    // Default to last 30 days if not specified
    const now = new Date();
    const thirtyDaysAgo = new Date(now.getTime() - 30 * 24 * 60 * 60 * 1000);
    const defaultStartDate =
      thirtyDaysAgo.toISOString().split("T")[0] ??
      thirtyDaysAgo.toISOString().slice(0, 10);
    const defaultEndDate =
      now.toISOString().split("T")[0] ?? now.toISOString().slice(0, 10);

    params.append("start_date", startDate || defaultStartDate);
    params.append("end_date", endDate || defaultEndDate);
    params.append("run_type", "qa_test");
    params.append("granularity", "daily");

    const queryString = params.toString();
    // Use the new unified execution analytics API
    const url = `/api/v1/execution/analytics/trends${queryString ? `?${queryString}` : ""}`;

    try {
      const response = await this.httpClient.get<{
        project_id: string;
        run_type?: string;
        start_date: string;
        end_date: string;
        granularity: string;
        data_points: Array<{
          date: string;
          runs_count: number;
          success_rate: number;
          avg_duration_seconds: number;
          total_actions: number;
          issues_count: number;
        }>;
        overall_stats: {
          total_runs: number;
          avg_success_rate: number;
          total_actions: number;
          total_issues: number;
        };
      }>(url);

      // Transform execution trends to coverage trends format for backward compatibility
      return response.data_points.map((dp) => ({
        date: dp.date,
        coverage_percentage: dp.success_rate, // Already a percentage
        states_covered: dp.total_actions,
        total_states: dp.total_actions,
        test_run_count: dp.runs_count,
      }));
    } catch (error) {
      // Return empty array if endpoint not available yet
      console.warn("[getCoverageTrends] Failed to fetch trends:", error);
      return [];
    }
  }

  /**
   * Fetch reliability statistics
   * Now calls the unified execution analytics API
   */
  async getReliabilityStats(
    projectId: string,
    workflowId?: string
  ): Promise<ReliabilityStats> {
    const params = new URLSearchParams({ project_id: projectId });

    if (workflowId) params.append("workflow_id", workflowId);

    const queryString = params.toString();
    // Use the new unified execution analytics API
    const url = `/api/v1/execution/analytics/reliability${queryString ? `?${queryString}` : ""}`;

    try {
      const response = await this.httpClient.get<{
        stats: Array<{
          action_name: string;
          action_type: string;
          total_executions: number;
          successful_executions: number;
          failed_executions: number;
          success_rate: number;
          avg_duration_ms: number;
          p50_duration_ms: number;
          p95_duration_ms: number;
          common_errors: Array<{
            error_type: string;
            count: number;
            percentage: number;
          }>;
        }>;
      }>(url);

      // Calculate aggregated stats
      const totalTransitions = response.stats.reduce(
        (sum, t) => sum + t.total_executions,
        0
      );
      const successfulTransitions = response.stats.reduce(
        (sum, t) => sum + t.successful_executions,
        0
      );
      const failedTransitions = response.stats.reduce(
        (sum, t) => sum + t.failed_executions,
        0
      );
      const avgDuration =
        response.stats.length > 0
          ? response.stats.reduce((sum, t) => sum + t.avg_duration_ms, 0) /
            response.stats.length
          : 0;

      // Sort by success rate
      const sortedBySuccess = [...response.stats].sort(
        (a, b) => b.success_rate - a.success_rate
      );

      // Transform to frontend format
      const transformAction = (
        t: (typeof response.stats)[0]
      ): TransitionReliability => ({
        from_state: "",
        to_state: "",
        action_type: t.action_name,
        success_rate: t.success_rate,
        total_attempts: t.total_executions,
        average_duration_ms: t.avg_duration_ms,
      });

      const overallSuccessRate =
        totalTransitions > 0 ? successfulTransitions / totalTransitions : 0;

      return {
        overall_success_rate: overallSuccessRate,
        total_transitions_tested: totalTransitions,
        successful_transitions: successfulTransitions,
        failed_transitions: failedTransitions,
        average_transition_time_ms: avgDuration,
        most_reliable_transitions: sortedBySuccess
          .slice(0, 5)
          .map(transformAction),
        least_reliable_transitions: sortedBySuccess
          .slice(-5)
          .reverse()
          .map(transformAction),
        state_reliability: [],
      };
    } catch (error) {
      // Return default stats if endpoint not available yet
      console.warn("[getReliabilityStats] Failed to fetch reliability:", error);
      return {
        overall_success_rate: 0,
        total_transitions_tested: 0,
        successful_transitions: 0,
        failed_transitions: 0,
        average_transition_time_ms: 0,
        most_reliable_transitions: [],
        least_reliable_transitions: [],
        state_reliability: [],
      };
    }
  }

  /**
   * Fetch state graph data for visualization
   * Note: This endpoint needs to be implemented in the execution API.
   * For now, builds a basic graph from execution run data.
   */
  async getStateGraph(
    projectId: string,
    _workflowId: string // Unused for now - will be used when API supports workflow filtering
  ): Promise<StateGraphData> {
    // Fetch recent runs to build graph data
    const runsResponse = await this.httpClient.get<{
      runs: ListedRun[];
      pagination: Pagination;
    }>(
      `/api/v1/execution/runs?project_id=${projectId}&run_type=qa_test&limit=10`
    );

    // Build graph from run data
    const stateVisits: Map<string, { count: number; successCount: number }> =
      new Map();
    const transitionCounts: Map<
      string,
      { count: number; successCount: number }
    > = new Map();

    for (const run of runsResponse.runs) {
      // Fetch actions to build state graph
      const actions = await this.fetchRunActions(run.id);

      for (const action of actions) {
        if (action.to_state) {
          const existing = stateVisits.get(action.to_state) || {
            count: 0,
            successCount: 0,
          };
          existing.count++;
          if (action.status === "success") existing.successCount++;
          stateVisits.set(action.to_state, existing);
        }

        if (action.from_state && action.to_state) {
          const key = `${action.from_state}->${action.to_state}`;
          const existing = transitionCounts.get(key) || {
            count: 0,
            successCount: 0,
          };
          existing.count++;
          if (action.status === "success") existing.successCount++;
          transitionCounts.set(key, existing);
        }
      }
    }

    // Convert to graph format
    const nodes: GraphNode[] = Array.from(stateVisits.entries()).map(
      ([id, stats]) => ({
        id,
        label: id,
        visit_count: stats.count,
        success_rate:
          stats.count > 0 ? (100 * stats.successCount) / stats.count : 0,
        type: "normal" as const,
      })
    );

    const edges: GraphEdge[] = Array.from(transitionCounts.entries()).map(
      ([key, stats]) => {
        const parts = key.split("->");
        const source = parts[0] ?? "";
        const target = parts[1] ?? "";
        return {
          id: key,
          source,
          target,
          label: `${stats.count} runs`,
          success_rate:
            stats.count > 0 ? (100 * stats.successCount) / stats.count : 0,
          attempt_count: stats.count,
        };
      }
    );

    return { nodes, edges };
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

  /**
   * Compare two test runs
   * Note: Comparison endpoint needs to be implemented in execution API.
   * For now, fetches both runs and computes comparison client-side.
   */
  async compareTestRuns(
    run1Id: string,
    run2Id: string
  ): Promise<TestRunComparisonData> {
    // Fetch both runs
    const [run1, run2] = await Promise.all([
      this.getTestRun(run1Id),
      this.getTestRun(run2Id),
    ]);

    // Build transition comparison
    const run1Transitions = new Map(
      run1.transitions.map((t) => [`${t.from_state}->${t.to_state}`, t])
    );
    const run2Transitions = new Map(
      run2.transitions.map((t) => [`${t.from_state}->${t.to_state}`, t])
    );

    const regressions: TransitionComparison[] = [];
    const fixed: TransitionComparison[] = [];
    const newFailures: TransitionComparison[] = [];

    for (const [key, t1] of run1Transitions) {
      const t2 = run2Transitions.get(key);
      if (t2) {
        if (stepOutcome(t1) === "succeeded" && isFailedStep(t2)) {
          regressions.push({
            from_state: t1.from_state,
            to_state: t1.to_state,
            status: "failed",
            run1_success: true,
            run2_success: false,
            run2_error: t2.error_message,
          });
        } else if (isFailedStep(t1) && stepOutcome(t2) === "succeeded") {
          fixed.push({
            from_state: t1.from_state,
            to_state: t1.to_state,
            status: "fixed",
            run1_success: false,
            run2_success: true,
            run1_error: t1.error_message,
          });
        }
      } else if (isFailedStep(t1)) {
        // Was in run1 but not run2, failed in run1
        newFailures.push({
          from_state: t1.from_state,
          to_state: t1.to_state,
          status: "new",
          run1_success: false,
          run2_success: false,
          run1_error: t1.error_message,
        });
      }
    }

    const seconds_change = difference(
      possibleDuration(run1),
      possibleDuration(run2)
    );

    return {
      run1,
      run2,
      comparison: {
        coverage_diff: {
          percentage_change: difference(
            run1.coverage_percentage,
            run2.coverage_percentage
          ),
          states_gained: run2.states_covered - run1.states_covered,
          transitions_gained: run2.total_transitions - run1.total_transitions,
        },
        deficiencies_diff: {
          new_count: Math.max(
            0,
            run2.deficiencies_found - run1.deficiencies_found
          ),
          resolved_count: Math.max(
            0,
            run1.deficiencies_found - run2.deficiencies_found
          ),
        },
        execution_time_diff: {
          seconds_change,
          percentage_change:
            seconds_change !== null && run1.duration_seconds
              ? (seconds_change / run1.duration_seconds) * 100
              : null,
        },
        regressions,
        fixed,
        new_failures: newFailures,
        unchanged_count: run1.transitions.filter((t) => {
          const key = `${t.from_state}->${t.to_state}`;
          const t2 = run2Transitions.get(key);
          return t2 && stepOutcome(t) === stepOutcome(t2);
        }).length,
      },
    };
  }
}

import type { components } from "@/lib/api-client/generated-types";

import type { HttpClient } from "./http-client";

/** The runs of a project that name the same automation, in the API's words. */
export type AutomationSummary = components["schemas"]["AutomationSummary"];
export type EndedRun = components["schemas"]["EndedRun"];
export type FailingStep = components["schemas"]["FailingStep"];

/** Reads how the automations of a project did in their last runs. */
export class AutomationOverviewService {
  constructor(private httpClient: HttpClient) {}

  /**
   * Every automation that has a run. The runs that name no automation are one
   * last entry without an ID and a name.
   */
  getAutomations(projectId: string): Promise<AutomationSummary[]> {
    return this.httpClient.get(
      `/api/v1/execution/runs/workflows?${new URLSearchParams({ project_id: projectId })}`
    );
  }

  /**
   * The steps that failed in the last ten ended runs of their automation, at
   * most `limit`: those that failed in the last run, then the most frequent.
   */
  getFailingSteps(projectId: string, limit: number): Promise<FailingStep[]> {
    return this.httpClient.get(
      `/api/v1/execution/analytics/reliability?${new URLSearchParams({ project_id: projectId, limit: String(limit) })}`
    );
  }
}

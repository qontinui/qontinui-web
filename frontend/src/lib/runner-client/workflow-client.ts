/**
 * Workflow execution operations for the runner client.
 *
 * Handles runWorkflow and stopWorkflow.
 */

import { runnerRequest } from "@/lib/runner/api-client";
import { BaseClient } from "./base-client";
import type { RunWorkflowResponse } from "./types";

export class WorkflowClient {
  private base: BaseClient;

  constructor(base: BaseClient) {
    this.base = base;
  }

  /**
   * Run a workflow by name
   * Requires a config to be loaded first via loadConfig()
   */
  async runWorkflow(
    workflowName: string,
    options: { monitorIndex?: number; timeoutSeconds?: number } = {}
  ): Promise<RunWorkflowResponse> {
    const timeoutMs = (options.timeoutSeconds ?? 300) * 1000 + 30000; // Add 30s buffer

    try {
      const response = await runnerRequest(this.base.target, "/run-workflow", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
          Accept: "application/json",
        },
        body: JSON.stringify({
          workflow_name: workflowName,
          monitor_index: options.monitorIndex,
          timeout_seconds: options.timeoutSeconds ?? 300,
        }),
        timeoutMs,
      });

      if (!response.ok) {
        const message = await this.base.failureMessage(
          response,
          "Failed to run workflow"
        );
        return {
          success: false,
          workflow_name: workflowName,
          error: message,
        };
      }

      const data = await response.json();
      // The runner wraps the run's result in an envelope whose own `success`
      // says that the request was carried out, not that the run succeeded.
      const result = data.data ?? data;
      return {
        success: result.success === true,
        workflow_name: workflowName,
        execution_time_ms: result.execution_time_ms,
        states_visited: result.states_visited,
        error:
          result.error ??
          data.error ??
          (typeof result.success === "boolean"
            ? undefined
            : "The runner did not say whether the workflow succeeded."),
      };
    } catch (error) {
      return {
        success: false,
        workflow_name: workflowName,
        error:
          error instanceof Error ? error.message : "Failed to run workflow",
      };
    }
  }

  /**
   * Stop the current workflow execution
   */
  async stopWorkflow(): Promise<{ success: boolean; error?: string }> {
    try {
      const response = await runnerRequest(
        this.base.target,
        "/stop-execution",
        {
          method: "POST",
          headers: {
            Accept: "application/json",
          },
          timeoutMs: 10000,
        }
      );

      if (!response.ok) {
        const message = await this.base.failureMessage(
          response,
          "Failed to stop workflow"
        );
        return {
          success: false,
          error: message,
        };
      }

      return { success: true };
    } catch (error) {
      return {
        success: false,
        error:
          error instanceof Error ? error.message : "Failed to stop workflow",
      };
    }
  }
}

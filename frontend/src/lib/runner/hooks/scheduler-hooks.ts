"use client";

import { useRunnerQuery, useRunnerMutation, runnerFetch } from "../api-client";
import type { RunnerTarget } from "../target";
import {
  useDispatchRunnerTarget,
  useRunnerTarget,
  type NewWorkOptions,
} from "@/contexts/active-runner-context";
import type {
  ScheduledTask,
  SchedulerStatus,
  TaskExecutionRecord,
  CreateScheduledTaskRequest,
  UpdateScheduledTaskRequest,
} from "../types/scheduler";

// =============================================================================
// Query Hooks
// =============================================================================

/** Fetch all scheduled tasks */
export function useScheduledTasks() {
  return useRunnerQuery<ScheduledTask[]>(useRunnerTarget(), "/scheduler/tasks");
}

/** Fetch scheduler status with polling */
export function useSchedulerStatus() {
  return useRunnerQuery<SchedulerStatus>(
    useRunnerTarget(),
    "/scheduler/status",
    {
      pollInterval: 30000,
    }
  );
}

/** Fetch execution history for a scheduled task */
export function useTaskHistory(taskId: string | null) {
  return useRunnerQuery<TaskExecutionRecord[]>(
    useRunnerTarget(),
    taskId != null ? `/scheduler/tasks/${taskId}/history` : null,
    { enabled: taskId != null }
  );
}

// =============================================================================
// Mutation Hooks
// =============================================================================

/**
 * Create a new scheduled task — NEW work placed on a runner (it will fire
 * there), so it goes only to the explicit choice or coord's resolved pick.
 * `refusal` is coord's outcome when it may not be placed. Editing / deleting
 * an EXISTING task stays on the read target, where that task lives. A task
 * that drives one machine's screen (a Workflow) passes
 * `workClass: "machine_bound"`, so a refused pick is never re-targeted.
 */
export function useCreateScheduledTask(options: NewWorkOptions = {}) {
  const { target, refusal } = useDispatchRunnerTarget(options);
  return {
    ...useRunnerMutation<CreateScheduledTaskRequest, ScheduledTask>(
      target,
      "/scheduler/tasks"
    ),
    refusal,
    /** Where a create is sent; it can differ from the read target. */
    target,
  };
}

// =============================================================================
// Direct Fetch Functions (for dynamic paths)
// =============================================================================

/** Update an existing scheduled task */
export async function updateScheduledTask(
  target: RunnerTarget,
  id: string,
  data: UpdateScheduledTaskRequest
): Promise<ScheduledTask> {
  return runnerFetch<ScheduledTask>(target, `/scheduler/tasks/${id}`, {
    method: "PUT",
    body: JSON.stringify(data),
  });
}

/** Delete a scheduled task */
export async function deleteScheduledTask(
  target: RunnerTarget,
  id: string
): Promise<void> {
  return runnerFetch<void>(target, `/scheduler/tasks/${id}`, {
    method: "DELETE",
  });
}

/** Trigger immediate execution of a scheduled task */
export async function runScheduledTaskNow(
  target: RunnerTarget,
  id: string
): Promise<void> {
  return runnerFetch<void>(target, `/scheduler/tasks/${id}/run`, {
    method: "POST",
  });
}

/**
 * Turn the runner's scheduler on or off as a whole. While it is off no task
 * fires, whatever its own `enabled` says. The runner reads this body as
 * camelCase (the spelling `GET /scheduler/settings` serves; snake_case is still
 * accepted as an alias and an unknown key is refused with 422). `enabled` has
 * the same spelling in both cases.
 */
export async function setSchedulerEnabled(
  target: RunnerTarget,
  enabled: boolean
): Promise<void> {
  return runnerFetch<void>(target, "/scheduler/settings", {
    method: "PUT",
    body: JSON.stringify({ enabled }),
  });
}

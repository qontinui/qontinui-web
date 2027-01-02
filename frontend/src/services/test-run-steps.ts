/**
 * How the steps of a test run ended. The service and the pages both ask here,
 * so a step counts as failed in every place or in none.
 */

import type { components } from "@/lib/api-client/generated-types";

/** What the rules read of a step, in the API's own words. */
export interface RecordedStep {
  status: components["schemas"]["ActionStatus"];
  action_type: string;
  duration_ms: number;
  error_message?: string | null;
}

/** `not_found` is one look for an image that found nothing. */
export type StepOutcome =
  | "succeeded"
  | "failed"
  | "skipped"
  | "not_found"
  | "pending";

/**
 * The runner records every single look for an image as a `find` step, and one
 * that found nothing as failed, although the next look may find the image or
 * its absence may be what was asked for. Such a step has neither a duration nor
 * an error text; a `find` action that failed has its duration.
 */
function isLookThatFoundNothing(step: RecordedStep): boolean {
  return (
    step.action_type === "find" && !step.duration_ms && !step.error_message
  );
}

export function stepOutcome(step: RecordedStep): StepOutcome {
  switch (step.status) {
    case "success":
      return "succeeded";
    case "skipped":
    case "pending":
      return step.status;
    case "failed":
    case "timeout":
    case "error":
      return isLookThatFoundNothing(step) ? "not_found" : "failed";
  }
}

export function isFailedStep(step: RecordedStep): boolean {
  return stepOutcome(step) === "failed";
}

/** How many steps ended in which way. The counts add up to all steps. */
export function countStepOutcomes(
  steps: RecordedStep[]
): Record<StepOutcome, number> {
  const count = {
    succeeded: 0,
    failed: 0,
    skipped: 0,
    not_found: 0,
    pending: 0,
  };
  for (const step of steps) count[stepOutcome(step)]++;
  return count;
}

/** The first step that failed, and its place in the run, counted from 1. */
export function firstFailedStep<Step extends RecordedStep>(
  steps: Step[]
): { step: Step; number: number } | null {
  const index = steps.findIndex(isFailedStep);
  const step = steps[index];
  return step ? { step, number: index + 1 } : null;
}

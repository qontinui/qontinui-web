/**
 * What two runs of one automation say about each other. It makes no request:
 * the caller has read both runs with all of their steps.
 */

import { stepOutcome } from "./test-run-steps";
import type { TestRunOverview, TransitionResult } from "./testing-service";

export type ComparableRun = Pick<
  TestRunOverview,
  "id" | "workflow_id" | "workflow_name" | "start_time"
> & { transitions: TransitionResult[] };

export interface ComparedStep {
  /** As the later run recorded it. */
  step: TransitionResult;
  /** Its place in the later run, counted from 1. */
  number: number;
  /** The earlier run does not have it. */
  isNew: boolean;
  /** Why it failed: in the earlier run if it is repaired, else in the later. */
  error: string | null;
}

export interface StepComparison {
  broke: ComparedStep[];
  stillFail: ComparedStep[];
  repaired: ComparedStep[];
  /** Steps of the earlier run that the later one does not have. */
  notReached: TransitionResult[];
  /** How many neither succeeded nor failed in one of the runs. */
  notCompared: number;
  /** How many succeeded in the later run and are not repaired. */
  succeeded: number;
}

export interface RunComparison<Run extends ComparableRun> {
  /** The run that started first, whichever was picked first. */
  earlier: Run;
  later: Run;
  /** Null when the runs belong to different automations. */
  steps: StepComparison | null;
}

export function isSameAutomation(a: ComparableRun, b: ComparableRun): boolean {
  // Where a program sends no id, the name takes its place.
  return a.workflow_id || b.workflow_id
    ? a.workflow_id === b.workflow_id
    : a.workflow_name === b.workflow_name;
}

/**
 * Steps by name, type and how many times that pair has come before in the run.
 * The states are no part of it: a step that failed often recorded none.
 */
function byRepeat(steps: TransitionResult[]): Map<string, TransitionResult> {
  const seen = new Map<string, number>();
  return new Map(
    steps.map((step) => {
      const pair = JSON.stringify([step.action_name, step.action_type]);
      const repeat = seen.get(pair) ?? 0;
      seen.set(pair, repeat + 1);
      return [`${repeat}:${pair}`, step];
    })
  );
}

/** Whether a step says anything: a skipped or pending one does not. */
function verdictOf(step: TransitionResult): "succeeded" | "failed" | null {
  const outcome = stepOutcome(step);
  return outcome === "succeeded" || outcome === "failed" ? outcome : null;
}

function compareSteps(
  earlier: TransitionResult[],
  later: TransitionResult[]
): StepComparison {
  const result: StepComparison = {
    broke: [],
    stillFail: [],
    repaired: [],
    notReached: [],
    notCompared: 0,
    succeeded: 0,
  };
  const before = byRepeat(earlier);
  const after = byRepeat(later);

  let number = 0;
  for (const [key, step] of after) {
    number++;
    const old = before.get(key);
    const now = verdictOf(step);
    const was = old && verdictOf(old);
    if (now === null || was === null) {
      result.notCompared++;
      continue;
    }
    const row = { step, number, isNew: !old, error: step.error_message };
    if (now === "failed") {
      (was === "failed" ? result.stillFail : result.broke).push(row);
    } else if (old && was === "failed") {
      result.repaired.push({ ...row, error: old.error_message });
    } else {
      result.succeeded++;
    }
  }

  for (const [key, step] of before) {
    if (after.has(key)) continue;
    if (verdictOf(step) === null) result.notCompared++;
    else result.notReached.push(step);
  }
  return result;
}

export function compareRuns<Run extends ComparableRun>(
  one: Run,
  other: Run
): RunComparison<Run> {
  const isTurned = Date.parse(one.start_time) > Date.parse(other.start_time);
  const [earlier, later] = isTurned ? [other, one] : [one, other];
  return {
    earlier,
    later,
    steps: isSameAutomation(earlier, later)
      ? compareSteps(earlier.transitions, later.transitions)
      : null,
  };
}

"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { countStepOutcomes, firstFailedStep } from "@/services/test-run-steps";
import type {
  TestRunOverview,
  TestRunStatus,
  TransitionResult,
} from "@/services/testing-service";

/** A run that ended like this owes the reader a reason. */
const STOPPED: TestRunStatus[] = ["failed", "timeout", "cancelled"];

/** What is shown of a long error until the reader opens it. */
const FIRST_LINES = 3;
const FIRST_CHARACTERS = 300;

const plural = (count: number, one: string) =>
  `${count} ${count === 1 ? one : `${one}s`}`;

const nameOf = (step: TransitionResult) =>
  `${step.action_name} (${step.action_type})`;

/** Every way a step can end, so that the numbers add up to all steps. */
function describeOutcomes(steps: TransitionResult[]): string {
  const count = countStepOutcomes(steps);
  return [
    `${count.succeeded} succeeded`,
    `${count.failed} failed`,
    count.skipped && `${count.skipped} skipped`,
    count.not_found && `${plural(count.not_found, "image")} not found`,
    count.pending && `${count.pending} pending`,
    `of ${plural(steps.length, "step")}`,
  ]
    .filter(Boolean)
    .join(", ");
}

/** Where the run broke, and the reason that was recorded for it. */
function explain(
  run: TestRunOverview,
  steps: TransitionResult[]
): { text: string; reason: string } | null {
  const failed = firstFailedStep(steps);
  if (failed) {
    return {
      text: `First failed step: ${failed.number} of ${steps.length}, ${nameOf(failed.step)}:`,
      reason: failed.step.error_message?.trim() || "(no reason recorded)",
    };
  }
  if (!STOPPED.includes(run.status)) return null;

  const last = steps.at(-1);
  const text = last
    ? `No step is marked as failed. The last recorded step is ${steps.length}, ${nameOf(last)}.`
    : "No step was recorded.";
  const error = run.error_message?.trim();
  return error
    ? { text: `${text} The run stopped with:`, reason: error }
    : { text, reason: "No reason was recorded." };
}

/** A sentence and its reason. A long reason shows its beginning until opened. */
function Explanation({ text, reason }: { text: string; reason: string }) {
  const [isOpen, setIsOpen] = useState(false);
  const beginning = reason
    .split("\n")
    .slice(0, FIRST_LINES)
    .join("\n")
    .slice(0, FIRST_CHARACTERS);
  const isLong = beginning !== reason;

  return (
    <div>
      <p>
        {text}{" "}
        <span className="whitespace-pre-wrap break-words">
          {isLong && !isOpen ? `${beginning.trimEnd()}…` : reason}
        </span>
      </p>
      {isLong && (
        <Button
          variant="link"
          size="sm"
          className="px-0"
          aria-expanded={isOpen}
          onClick={() => setIsOpen(!isOpen)}
        >
          {isOpen ? "Show less" : "Show more"}
        </Button>
      )}
    </div>
  );
}

interface RunOutcomeProps {
  run: TestRunOverview;
  /** Left out until they are read; the run itself only knows two numbers. */
  steps?: TransitionResult[];
}

/**
 * How the steps of a run ended, and where it broke. It repeats what was
 * recorded and never says that a run passed: nobody reports that.
 */
export function RunOutcome({ run, steps }: RunOutcomeProps) {
  if (!steps) {
    const total = run.total_transitions;
    return (
      <p className="text-sm text-foreground">
        {total === 0
          ? "no steps"
          : `${run.successful_transitions} of ${plural(total, "step")} succeeded`}
      </p>
    );
  }

  const explanation = explain(run, steps);
  return (
    <div className="space-y-1 text-sm text-foreground">
      {steps.length > 0 && <p>{describeOutcomes(steps)}</p>}
      {steps.length === 0 && !explanation && <p>no steps</p>}
      {/* The key closes a long reason when another one takes its place. */}
      {explanation && <Explanation key={explanation.reason} {...explanation} />}
    </div>
  );
}

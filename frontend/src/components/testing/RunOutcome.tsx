"use client";

import { useState } from "react";

import { Button } from "@/components/ui/button";
import { cn } from "@/lib/utils";
import { countStepOutcomes, firstFailedStep } from "@/services/test-run-steps";
import type {
  ListedTestRun,
  TestRunOverview,
  TestRunStatus,
  TransitionResult,
} from "@/services/testing-service";

/** A run that ended like this owes the reader a reason. */
const STOPPED: TestRunStatus[] = ["failed", "timeout", "cancelled"];

const NO_REASON = "No reason was recorded.";

/** What is shown of a long error until the reader opens it. */
const FIRST_LINES = 3;
const FIRST_CHARACTERS = 300;

/** The same for a row of a list, where the sentence shares the two lines. */
const FIRST_LINES_IN_ROW = 2;
const FIRST_CHARACTERS_IN_ROW = 160;
/** So much of the reason is always there, however long the step's name is. */
const FEWEST_CHARACTERS_IN_ROW = 60;

const shorten = (text: string, length: number) =>
  text.length > length ? `${text.slice(0, length).trimEnd()}…` : text;

const plural = (count: number, one: string, many = `${one}s`) =>
  `${count} ${count === 1 ? one : many}`;

const nameOf = (step: TransitionResult) =>
  `${step.action_name} (${step.action_type})`;

/** Every way a step can end, so that the numbers add up to all steps. */
function describeOutcomes(steps: TransitionResult[]): string {
  const count = countStepOutcomes(steps);
  return [
    `${count.succeeded} succeeded`,
    `${count.failed} failed`,
    count.skipped && `${count.skipped} skipped`,
    count.not_found &&
      `${plural(count.not_found, "image search", "image searches")} found nothing`,
    count.pending && `${count.pending} pending`,
    `of ${plural(steps.length, "step")}`,
  ]
    .filter(Boolean)
    .join(", ");
}

interface Reason {
  text: string;
  reason: string;
}

/** What the run itself recorded about its end, whatever its steps say. */
function ownReason(run: TestRunOverview, before = ""): Reason | null {
  const reason = run.error_message?.trim();
  return reason ? { text: `${before}The run stopped with:`, reason } : null;
}

/** Where the run broke, and the reasons that were recorded for it. */
function explain(run: TestRunOverview, steps: TransitionResult[]): Reason[] {
  const failed = firstFailedStep(steps);
  if (failed) {
    const text = `First failed step: ${failed.number} of ${steps.length}, ${nameOf(failed.step)}`;
    const reason = failed.step.error_message?.trim();
    if (!reason) {
      // The run can have stopped at a later step, so this one says it has none.
      const own = ownReason(run, `${text}. No reason was recorded for it. `);
      return [own ?? { text: `${text}.`, reason: NO_REASON }];
    }
    const own = ownReason(run);
    return [
      { text: `${text}:`, reason },
      ...(own && own.reason !== reason ? [own] : []),
    ];
  }

  const own = ownReason(run);
  if (!STOPPED.includes(run.status)) return own ? [own] : [];

  const last = steps.at(-1);
  const text = last
    ? `No step is marked as failed. The last recorded step is ${steps.length}, ${nameOf(last)}.`
    : "No step was recorded.";
  return [ownReason(run, `${text} `) ?? { text, reason: NO_REASON }];
}

/**
 * Why a run in a list did not do its job, or `null` when nothing went wrong.
 * What stopped a cancelled run says more than a step that failed before.
 */
export function listedReason(
  run: Pick<
    ListedTestRun,
    "status" | "steps" | "error_message" | "first_failed_step"
  >
): Reason | null {
  const own = run.error_message?.trim();
  const failed = run.first_failed_step;
  if (failed && !(run.status === "cancelled" && own)) {
    const text = `First failed step: ${failed.number} of ${run.steps.total}, ${failed.name} (${failed.type})`;
    const reason = failed.error_message?.trim();
    if (reason) return { text: `${text}:`, reason };
    return own
      ? { text: `${text}. The run stopped with:`, reason: own }
      : { text: `${text}.`, reason: NO_REASON };
  }
  if (own) return { text: "", reason: own };
  return STOPPED.includes(run.status) ? { text: "", reason: NO_REASON } : null;
}

/** A sentence and its reason. A long reason shows its beginning until opened. */
export function Explanation({
  text,
  reason,
  inRow = false,
}: Reason & {
  /** At most two lines, with the button beside them. */
  inRow?: boolean;
}) {
  const [isOpen, setIsOpen] = useState(false);
  const shortText = inRow ? shorten(text, 100) : text;
  const beginning = reason
    .split("\n")
    .slice(0, inRow ? FIRST_LINES_IN_ROW : FIRST_LINES)
    .join("\n")
    .slice(
      0,
      inRow
        ? Math.max(
            FEWEST_CHARACTERS_IN_ROW,
            FIRST_CHARACTERS_IN_ROW - shortText.length
          )
        : FIRST_CHARACTERS
    );
  const isLong = beginning !== reason || shortText !== text;
  const isCut = beginning !== reason && !isOpen;

  return (
    <div className={cn(inRow && "flex items-start gap-3")}>
      <p
        className={cn(
          inRow && "min-w-0 break-words",
          inRow && isLong && !isOpen && "line-clamp-2"
        )}
      >
        {isOpen ? text : shortText}{" "}
        <span className="whitespace-pre-wrap break-words">
          {isCut ? `${beginning.trimEnd()}…` : reason}
        </span>
      </p>
      {isLong && (
        <Button
          variant="link"
          size="sm"
          className={cn("px-0", inRow && "h-6 shrink-0")}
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
    const own = ownReason(run);
    return (
      <div className="space-y-1 text-sm text-foreground">
        <p>
          {total === 0
            ? "no steps"
            : `${run.successful_transitions} of ${plural(total, "step")} succeeded`}
        </p>
        {own && <Explanation key={own.reason} {...own} />}
      </div>
    );
  }

  const reasons = explain(run, steps);
  return (
    <div className="space-y-1 text-sm text-foreground">
      {steps.length > 0 && <p>{describeOutcomes(steps)}</p>}
      {steps.length === 0 && reasons.length === 0 && <p>no steps</p>}
      {/* The key closes a long reason when another one takes its place. */}
      {reasons.map((reason) => (
        <Explanation key={reason.reason} {...reason} />
      ))}
    </div>
  );
}

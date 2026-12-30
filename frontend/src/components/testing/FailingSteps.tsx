"use client";

import { useRef, useState } from "react";
import Link from "next/link";

import { LoadFailureWithRetry } from "@/components/overview/LoadFailureWithRetry";
import { useFailingSteps } from "@/hooks/useTesting";
import type { FailingStep } from "@/services/automation-overview";

import { Explanation } from "./RunOutcome";
import { formatRunTime } from "./utils";

interface FailingStepsProps {
  projectId: string;
  runHref: (runId: string) => string;
  /** After how many milliseconds they are read again. */
  interval: number;
}

/**
 * The steps that failed in the last ten runs of their automation. It shows
 * nothing when there is none, unless it had to say before that it cannot tell.
 */
export function FailingSteps({
  projectId,
  runHref,
  interval,
}: FailingStepsProps) {
  const headingRef = useRef<HTMLHeadingElement>(null);
  const read = useFailingSteps(projectId, interval);
  const [hasFailed, setHasFailed] = useState(false);
  if (read.failure !== null && !hasFailed) setHasFailed(true);

  const steps = read.data ?? [];
  if (steps.length === 0 && !hasFailed) return null;

  return (
    <section className="space-y-3">
      <h2 ref={headingRef} tabIndex={-1} className="text-lg font-semibold">
        Steps that fail
      </h2>
      <LoadFailureWithRetry
        what="the steps that fail"
        read={read}
        focusAfterwards={headingRef}
        announce={false}
      />
      {read.data && steps.length === 0 && (
        <p className="text-sm">No step failed in the last ten runs.</p>
      )}
      {steps.length > 0 && (
        <ul
          aria-label="Steps that fail"
          className="divide-y divide-border rounded-lg border border-border"
        >
          {steps.map((step) => (
            <StepRow
              key={JSON.stringify([
                step.workflow_id,
                step.workflow_name,
                step.action_name,
                step.action_type,
              ])}
              step={step}
              runHref={runHref}
            />
          ))}
        </ul>
      )}
    </section>
  );
}

function StepRow({
  step,
  runHref,
}: {
  step: FailingStep;
  runHref: (runId: string) => string;
}) {
  const { last_failure: last } = step;
  const reason = last.error_message?.trim() || "No reason was recorded.";
  return (
    <li className="space-y-1 px-4 py-2 text-sm">
      <div className="flex flex-wrap items-center gap-x-4 gap-y-1">
        <span className="min-w-48 flex-1 [overflow-wrap:anywhere]">
          <span className="text-base font-medium">
            {step.action_name} ({step.action_type})
          </span>{" "}
          <span className="text-muted-foreground">{step.workflow_name}</span>
        </span>
        <span>
          {step.runs_failed === step.runs_tried
            ? "in every run"
            : `in ${step.runs_failed} of ${step.runs_tried} runs`}
        </span>
        <span>
          last in the run of{" "}
          <Link
            href={runHref(last.run_id)}
            className="underline underline-offset-4"
          >
            {formatRunTime(last.started_at)}
          </Link>
          , step {last.step_number}
        </span>
      </div>
      <Explanation key={reason} inRow text="" reason={reason} />
    </li>
  );
}

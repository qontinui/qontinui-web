"use client";

import { useRef, type ReactNode, type Ref } from "react";
import Link from "next/link";

import { Badge } from "@/components/ui/badge";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { useTestRunComparison } from "@/hooks/useTesting";
import type {
  ComparedStep,
  RunComparison,
  StepComparison,
} from "@/services/run-comparison";
import { countStepOutcomes } from "@/services/test-run-steps";
import type { RunWithSteps } from "@/services/testing-service";

import { globalPaths } from "./paths";
import { RunLoadFailure } from "./RunLoadFailure";
import { Explanation, NO_REASON } from "./RunOutcome";
import { RunStatusBadge } from "./RunStatusBadge";
import {
  formatRunTime,
  formatStepCount,
  formatStepKind,
  isGoing,
  plural,
  runVerdict,
} from "./utils";

interface TestRunComparisonProps {
  run1Id: string;
  run2Id: string;
}

/** What the later of two runs broke, still fails and repaired. */
export function TestRunComparison({ run1Id, run2Id }: TestRunComparisonProps) {
  const comparison = useTestRunComparison(run1Id, run2Id);
  const titleRef = useRef<HTMLDivElement>(null);

  if (comparison.isLoading) {
    return (
      <Card className="bg-surface-raised/50 border-border-subtle/50">
        <CardContent className="p-12 text-center">
          <div role="status" className="text-text-muted">
            Loading…
          </div>
        </CardContent>
      </Card>
    );
  }

  return (
    <div className="space-y-6">
      <RunLoadFailure
        what="one of the two runs"
        runIds={[run1Id, run2Id]}
        read={comparison}
        focusAfterwards={titleRef}
      />
      {comparison.data && (
        <Comparison comparison={comparison.data} titleRef={titleRef} />
      )}
    </div>
  );
}

function Comparison({
  comparison: { earlier, later, steps },
  titleRef,
}: {
  comparison: RunComparison<RunWithSteps>;
  titleRef: Ref<HTMLDivElement>;
}) {
  return (
    <>
      <Card className="bg-surface-raised/50 border-border-subtle/50">
        <CardHeader>
          <CardTitle ref={titleRef} className="text-xl break-words">
            {steps ? later.workflow_name : "Two different automations"}
          </CardTitle>
        </CardHeader>
        <CardContent className="space-y-4">
          <div className="grid gap-6 md:grid-cols-2">
            <RunHead label="The earlier run" run={earlier} />
            <RunHead label="The later run" run={later} />
          </div>
          {!steps && (
            <p>
              These runs belong to different automations, “
              {earlier.workflow_name}” and “{later.workflow_name}”. Only two
              runs of one automation can be compared.
            </p>
          )}
        </CardContent>
      </Card>
      {steps && <Steps steps={steps} later={later} earlier={earlier} />}
    </>
  );
}

function RunHead({ label, run }: { label: string; run: RunWithSteps }) {
  const { failed } = countStepOutcomes(run.transitions);
  return (
    <section aria-label={label} className="space-y-1">
      <h3 className="text-sm text-text-muted">{label}</h3>
      <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
        <Link
          href={globalPaths(run.project_id).run(run.id)}
          className="font-medium underline underline-offset-4"
        >
          {formatRunTime(run.start_time)}
        </Link>
        <RunStatusBadge
          verdict={runVerdict({ ...run, failed_steps: failed })}
        />
        <span className="text-sm">
          {formatStepCount({ total: run.transitions.length, failed })}
        </span>
      </div>
    </section>
  );
}

function Steps({
  steps,
  later,
  earlier,
}: {
  steps: StepComparison;
  later: RunWithSteps;
  earlier: RunWithSteps;
}) {
  const { broke, stillFail, repaired, notReached, notCompared, succeeded } =
    steps;
  if (later.transitions.length === 0 && earlier.transitions.length === 0)
    return <p>Neither of the two runs recorded a step.</p>;

  const [firstMissing] = notReached;
  return (
    <>
      {broke.length > 0 ? (
        <StepList title="Broke" steps={broke} />
      ) : (
        later.transitions.length > 0 && (
          <p>
            {firstMissing
              ? "Nothing broke among the steps that the later run reached."
              : "Nothing broke."}
          </p>
        )
      )}
      {stillFail.length > 0 && (
        <StepList title="Still fails" steps={stillFail} />
      )}
      {repaired.length > 0 && (
        <StepList
          title="Repaired"
          steps={repaired}
          errorLabel="In the earlier run it failed with:"
        />
      )}
      <div className="space-y-1 text-sm">
        {firstMissing && (
          <p>
            The later run{" "}
            {isGoing(later.status) ? "has not reached" : "did not reach"}{" "}
            {plural(notReached.length, "step")}
            {isGoing(later.status) && " yet"}.{" "}
            {notReached.length === 1 ? "It is" : "The first of them is"} “
            {firstMissing.action_name} (
            {formatStepKind(firstMissing.action_type)})”.
          </p>
        )}
        {notCompared > 0 && (
          <p>
            {notCompared === 1
              ? "1 step is not compared, because it"
              : `${notCompared} steps are not compared, because they`}{" "}
            neither succeeded nor failed in one of the runs.
          </p>
        )}
        {succeeded > 0 && (
          <p>{plural(succeeded, "other step")} succeeded in the later run.</p>
        )}
      </div>
    </>
  );
}

function StepList({
  title,
  steps,
  errorLabel = "",
}: {
  title: string;
  steps: ComparedStep[];
  errorLabel?: string;
}) {
  const row = ({ step, number, isNew, error }: ComparedStep): ReactNode => (
    <li
      key={step.id}
      className="space-y-1 rounded-lg border border-border-subtle/30 bg-surface-canvas/50 p-4"
    >
      <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
        <span className="min-w-0 break-words font-medium">
          {step.action_name} ({formatStepKind(step.action_type)})
        </span>
        <span className="text-sm text-text-muted">
          step {number} of the later run
        </span>
        {isNew && <Badge variant="outline">New in the later run</Badge>}
      </div>
      <div className="text-sm">
        <Explanation text={errorLabel} reason={error?.trim() || NO_REASON} />
      </div>
    </li>
  );

  return (
    <Card className="bg-surface-raised/50 border-border-subtle/50">
      <CardHeader>
        <CardTitle className="text-xl">
          {title} ({plural(steps.length, "step")})
        </CardTitle>
      </CardHeader>
      <CardContent>
        <ol aria-label={title} className="space-y-3">
          {steps.map(row)}
        </ol>
      </CardContent>
    </Card>
  );
}

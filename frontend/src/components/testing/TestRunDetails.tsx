"use client";

import { useRef, type ReactNode, type Ref } from "react";
import {
  useTestRunDeficiencies,
  useTestRunOverview,
  useTestRunSteps,
} from "@/hooks/useTesting";
import type { QueryRead } from "@/hooks/use-query-read";
import { countStepOutcomes } from "@/services/test-run-steps";
import type {
  Deficiency,
  StateCoverage,
  TestRunOverview,
  TestRunSteps,
  TransitionResult,
} from "@/services/testing-service";
import { cn } from "@/lib/utils";
import {
  Card,
  CardContent,
  CardDescription,
  CardHeader,
  CardTitle,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { AlertTriangle } from "lucide-react";
import { format } from "date-fns";
import { RunLoadFailure } from "./RunLoadFailure";
import { RunOutcome } from "./RunOutcome";
import { RunStatusBadge } from "./RunStatusBadge";
import { StepMark } from "./StepMark";
import {
  formatCoverage,
  formatRunDuration,
  NO_STATE,
  runVerdict,
  STATE_EXPLANATION,
  STATE_LIST_EXPLANATION,
} from "./utils";

interface TestRunDetailsProps {
  runId: string;
}

/**
 * One test run. The run, its steps and its deficiencies are read apart, so the
 * run stands as soon as it is read, and stays when one of its lists fails.
 */
export function TestRunDetails({ runId }: TestRunDetailsProps) {
  const run = useTestRunOverview(runId);
  const steps = useTestRunSteps(runId);
  const deficiencies = useTestRunDeficiencies(runId);
  const nameRef = useRef<HTMLDivElement>(null);

  if (run.isLoading) {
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

  // One press reads all that failed: without a run, the page has no other
  // button for its lists.
  const retry = () => {
    for (const read of [run, steps, deficiencies]) {
      if (read.failure) read.retry();
    }
  };

  return (
    <div className="space-y-6">
      <RunLoadFailure
        what="this run"
        runIds={[runId]}
        read={{ ...run, retry }}
        focusAfterwards={nameRef}
      />

      {run.data && (
        <>
          <RunSummary
            run={run.data}
            steps={steps.data?.transitions}
            nameRef={nameRef}
          />

          <Tabs defaultValue="transitions" className="w-full">
            <TabsList className="bg-surface-raised/50 border border-border-subtle/50">
              <TabsTrigger value="transitions">Transitions</TabsTrigger>
              <TabsTrigger value="coverage">State Coverage</TabsTrigger>
              <TabsTrigger value="deficiencies">Deficiencies</TabsTrigger>
            </TabsList>

            <TabsContent value="transitions">
              <Panel title="Transition Results" what="the steps" read={steps}>
                {({ transitions }) => <StepList steps={transitions} />}
              </Panel>
            </TabsContent>

            <TabsContent value="coverage">
              <Panel
                title="State Coverage"
                description={STATE_EXPLANATION}
                head={<CoverageHead run={run.data} steps={steps.data} />}
                what="the steps"
                read={steps}
              >
                {({ state_coverage }) => (
                  <>
                    <p className="text-sm text-text-muted">
                      {STATE_LIST_EXPLANATION}
                    </p>
                    <StateList states={state_coverage} />
                  </>
                )}
              </Panel>
            </TabsContent>

            <TabsContent value="deficiencies">
              <Panel
                title="Deficiencies Found"
                what="the deficiencies"
                read={deficiencies}
              >
                {(found) => <DeficiencyRows deficiencies={found} />}
              </Panel>
            </TabsContent>
          </Tabs>
        </>
      )}
    </div>
  );
}

function RunSummary({
  run,
  steps,
  nameRef,
}: {
  run: TestRunOverview;
  steps?: TransitionResult[];
  nameRef: Ref<HTMLDivElement>;
}) {
  return (
    <Card className="bg-surface-raised/50 border-border-subtle/50">
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 break-words">
            <CardTitle ref={nameRef} className="text-2xl mb-2">
              {run.workflow_name}
            </CardTitle>
            <div className="text-sm text-text-muted">
              Run ID: {run.id} • Started{" "}
              {format(new Date(run.start_time), "MMM dd, yyyy HH:mm")}
            </div>
          </div>
          <RunStatusBadge
            verdict={runVerdict({
              ...run,
              failed_steps: steps ? countStepOutcomes(steps).failed : null,
            })}
          />
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_auto_auto]">
          <RunOutcome run={run} steps={steps} />
          <div className="space-y-2">
            <div className="text-sm text-text-muted">Duration</div>
            <div className="text-2xl font-bold">
              {formatRunDuration(run.duration_seconds)}
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-sm text-text-muted">Deficiencies</div>
            <div
              className={cn(
                "text-2xl font-bold",
                run.deficiencies_found > 0 && "text-red-400"
              )}
            >
              {run.deficiencies_found}
            </div>
          </div>
        </div>
      </CardContent>
    </Card>
  );
}

/** One list of the run, or why it is not there. */
function Panel<T>({
  title,
  description,
  head,
  what,
  read,
  children,
}: {
  title: string;
  description?: string;
  /** Stands above the list, also when the list cannot be read. */
  head?: ReactNode;
  what: "the steps" | "the deficiencies";
  read: QueryRead<T>;
  children: (data: T) => ReactNode;
}) {
  const titleRef = useRef<HTMLDivElement>(null);
  return (
    <Card className="bg-surface-raised/50 border-border-subtle/50">
      <CardHeader>
        <CardTitle ref={titleRef}>{title}</CardTitle>
        {description && <CardDescription>{description}</CardDescription>}
      </CardHeader>
      <CardContent className="space-y-4">
        {head}
        <RunLoadFailure what={what} read={read} focusAfterwards={titleRef} />
        {read.isLoading && (
          <div role="status" className="text-center py-12 text-text-muted">
            Loading…
          </div>
        )}
        {read.data !== undefined && children(read.data)}
      </CardContent>
    </Card>
  );
}

function StepList({ steps }: { steps: TransitionResult[] }) {
  if (steps.length === 0) {
    return (
      <div className="text-center py-12 text-text-muted">
        No step was recorded.
      </div>
    );
  }

  return (
    <ol aria-label="Steps" className="space-y-3">
      {steps.map((step, index) => (
        <li
          key={step.id}
          className="flex items-start gap-4 p-4 rounded-lg bg-surface-canvas/50 border border-border-subtle/30"
        >
          <div className="flex h-8 shrink-0 items-center gap-4">
            <span className="flex h-8 min-w-8 items-center justify-center rounded-full bg-surface-raised px-1.5 text-xs font-bold">
              {index + 1}
            </span>
            <StepMark step={step} />
          </div>
          <div className="flex-1 min-w-0">
            <div className="flex min-h-8 flex-wrap items-center gap-x-2">
              <span className="min-w-0 break-words font-medium">
                {step.action_name}
              </span>
              <Badge variant="outline" className="text-xs">
                {step.action_type}
              </Badge>
            </div>
            <div className="flex flex-wrap items-center gap-x-4 text-sm text-text-muted">
              {step.from_state && step.to_state && (
                <span>
                  {step.from_state} → {step.to_state}
                </span>
              )}
              {/* The API sends 0 for a duration that nobody recorded. */}
              {step.duration_ms > 0 && <span>{step.duration_ms}ms</span>}
              <span>{format(new Date(step.executed_at), "HH:mm:ss")}</span>
            </div>
            {step.error_message && (
              <div className="mt-2 whitespace-pre-wrap break-words text-sm text-red-400 bg-red-500/10 p-2 rounded">
                {step.error_message}
              </div>
            )}
          </div>
        </li>
      ))}
    </ol>
  );
}

/** A run that recorded no coverage leaves the counting to its steps. */
function CoverageHead({
  run,
  steps,
}: {
  run: TestRunOverview;
  steps?: TestRunSteps;
}) {
  const states_covered = run.states_covered ?? steps?.states_visited;
  if (states_covered === undefined) return null;

  const { percentage, states } = formatCoverage({ ...run, states_covered });
  return (
    <div className="flex items-baseline gap-3 text-sm">
      {percentage && (
        <span className="text-2xl font-bold text-brand-primary">
          {percentage}
        </span>
      )}
      <span>{states}</span>
    </div>
  );
}

function StateList({ states }: { states: StateCoverage[] }) {
  if (states.length === 0) {
    return <div className="text-center py-12 text-text-muted">{NO_STATE}</div>;
  }

  return (
    <ul aria-label="States" className="space-y-3">
      {states.map((state) => {
        const successRate =
          (state.successful_visits / state.times_visited) * 100;
        return (
          <li
            key={state.state_name}
            className="flex items-center justify-between p-4 rounded-lg bg-surface-canvas/50 border border-border-subtle/30"
          >
            <div className="flex-1 min-w-0">
              <div className="font-medium mb-1 break-words">
                {state.state_name}
              </div>
              <div className="flex items-center gap-4 text-sm text-text-muted">
                <span>Visited: {state.times_visited}</span>
                <span>Success: {state.successful_visits}</span>
                <span>Failed: {state.failed_visits}</span>
                {state.average_duration_ms !== null && (
                  <span>Avg: {state.average_duration_ms}ms</span>
                )}
              </div>
            </div>
            <div className="flex items-center gap-2">
              <div className="w-16 h-2 bg-surface-raised rounded-full overflow-hidden">
                <div
                  className="h-full bg-green-500"
                  style={{ width: `${successRate}%` }}
                />
              </div>
              <span className="text-sm font-medium">
                {successRate.toFixed(0)}%
              </span>
            </div>
          </li>
        );
      })}
    </ul>
  );
}

function DeficiencyRows({ deficiencies }: { deficiencies: Deficiency[] }) {
  if (deficiencies.length === 0) {
    return (
      <div className="text-center py-12 text-text-muted">
        No deficiencies found in this test run
      </div>
    );
  }

  return (
    <ul aria-label="Deficiencies" className="space-y-4">
      {deficiencies.map((deficiency) => (
        <li
          key={deficiency.id}
          className="p-4 rounded-lg bg-surface-canvas/50 border border-red-500/30"
        >
          <div className="flex items-start justify-between mb-3">
            <div className="flex items-center gap-2 min-w-0">
              <AlertTriangle className="w-5 h-5 shrink-0 text-red-400" />
              <span className="font-medium min-w-0 break-words">
                {deficiency.title}
              </span>
            </div>
            <Badge
              className={
                deficiency.severity === "critical"
                  ? "bg-red-500/20 text-red-400 border-red-500/30"
                  : deficiency.severity === "high"
                    ? "bg-orange-500/20 text-orange-400 border-orange-500/30"
                    : deficiency.severity === "medium"
                      ? "bg-yellow-500/20 text-yellow-400 border-yellow-500/30"
                      : "bg-blue-500/20 text-blue-400 border-blue-500/30"
              }
            >
              {deficiency.severity}
            </Badge>
          </div>
          <p className="text-sm text-text-muted mb-2 break-words">
            {deficiency.description}
          </p>
          <div className="flex flex-wrap gap-x-4 text-xs text-text-muted">
            {deficiency.state_name && (
              <span>State: {deficiency.state_name}</span>
            )}
            {deficiency.transition_from && deficiency.transition_to && (
              <span>
                Transition: {deficiency.transition_from} →{" "}
                {deficiency.transition_to}
              </span>
            )}
          </div>
        </li>
      ))}
    </ul>
  );
}

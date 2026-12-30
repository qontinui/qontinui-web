"use client";

import { useRef } from "react";

import { LoadFailureWithRetry } from "@/components/overview/LoadFailureWithRetry";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { useAutomations, useTestRuns } from "@/hooks/useTesting";
import type { AutomationSummary } from "@/services/automation-overview";
import type { ListedTestRun } from "@/services/testing-service";

import {
  formatRunTime,
  formatStepCount,
  isSimulated,
  RUN_STATUS_WORDS,
  RUN_TYPE_WORDS,
} from "./utils";

/** Only the newest runs of an automation are offered. */
const RUNS_OFFERED = 50;

/** What is compared, as the address of the page holds it. */
export interface ComparisonChoice {
  /** The id of the automation, or its name where it has none. */
  automation: string | null;
  run1: string | null;
  run2: string | null;
}

/** How the address names an automation. Null for the runs without one. */
export const automationKey = (
  automation: Pick<AutomationSummary, "workflow_id" | "workflow_name">
) => automation.workflow_id || automation.workflow_name || null;

/** The last ended run and the one before, once there are two. */
export function lastTwoRuns(
  automation: AutomationSummary | undefined
): Pick<ComparisonChoice, "run1" | "run2"> {
  const [last, before] = automation?.recent_runs ?? [];
  return last && before
    ? { run1: before.id, run2: last.id }
    : { run1: null, run2: null };
}

interface ComparisonSelectorProps {
  projectId: string;
  choice: ComparisonChoice;
  onChoose: (choice: ComparisonChoice) => void;
}

/** Offers the automations of a project, and the runs of the chosen one. */
export function ComparisonSelector({
  projectId,
  choice,
  onChoose,
}: ComparisonSelectorProps) {
  const read = useAutomations(projectId);
  const titleRef = useRef<HTMLDivElement>(null);
  const offered = (read.data ?? []).filter((one) => automationKey(one));
  const chosen = offered.find(
    (one) => automationKey(one) === choice.automation
  );

  return (
    <Card className="bg-surface-raised/50 border-border-subtle/50">
      <CardHeader>
        <CardTitle ref={titleRef} className="text-xl">
          What to compare
        </CardTitle>
      </CardHeader>
      <CardContent className="space-y-4">
        <LoadFailureWithRetry
          what="your automations"
          read={read}
          focusAfterwards={titleRef}
        />
        {read.isLoading && (
          <p role="status" className="text-text-muted">
            Loading…
          </p>
        )}
        {read.data && offered.length === 0 && (
          <p>No automation has run in this project yet.</p>
        )}
        {offered.length > 0 && (
          <Choice
            label="Automation"
            placeholder="Choose an automation"
            value={chosen ? choice.automation : null}
            onChange={(automation) =>
              onChoose({
                automation,
                ...lastTwoRuns(
                  offered.find((one) => automationKey(one) === automation)
                ),
              })
            }
            options={offered.map((one) => ({
              value: automationKey(one)!,
              text: one.workflow_name || one.workflow_id!,
            }))}
          />
        )}
        {chosen && chosen.run_count < 2 && (
          <p>
            This automation has one run. There is nothing to compare it with
            yet.
          </p>
        )}
        {chosen && chosen.run_count >= 2 && (
          <RunChoices
            // Another automation starts without the runs of this one.
            key={choice.automation}
            projectId={projectId}
            automation={chosen}
            choice={choice}
            onChoose={onChoose}
          />
        )}
      </CardContent>
    </Card>
  );
}

/** "28 Dec 22:10, Completed, 1 failed of 12" */
function describeRun(run: ListedTestRun): string {
  return [
    formatRunTime(run.start_time),
    // Those that nobody judges say what they are.
    (run.run_type === "debug" || run.run_type === "recording") &&
      RUN_TYPE_WORDS[run.run_type],
    isSimulated(run.execution_mode) && "Simulated",
    RUN_STATUS_WORDS[run.status],
    formatStepCount(run.steps),
  ]
    .filter(Boolean)
    .join(", ");
}

function RunChoices({
  projectId,
  automation: { workflow_id, workflow_name },
  choice,
  onChoose,
}: ComparisonSelectorProps & { automation: AutomationSummary }) {
  const read = useTestRuns({
    project_id: projectId,
    ...(workflow_id
      ? { workflow_id }
      : { workflow_name: workflow_name ?? undefined }),
    page_size: RUNS_OFFERED,
  });
  const groupRef = useRef<HTMLDivElement>(null);
  // Another automation can have the same name, and an id.
  const runs = (read.data?.items ?? []).filter(
    (run) => run.workflow_id === (workflow_id ?? "")
  );

  const box = (label: string, which: "run1" | "run2") => {
    const id = choice[which];
    const other = choice[which === "run1" ? "run2" : "run1"];
    const isOffered = runs.some((run) => run.id === id);
    return (
      <Choice
        label={label}
        // A box has no words of its own for a run that is not offered.
        placeholder={
          id && read.data && !isOffered
            ? `Not among the newest ${RUNS_OFFERED} runs`
            : "Choose a run"
        }
        value={isOffered ? id : null}
        onChange={(run) => onChoose({ ...choice, [which]: run })}
        options={runs.map((run) => ({
          value: run.id,
          text: describeRun(run),
          disabled: run.id === other,
        }))}
      />
    );
  };

  return (
    <div ref={groupRef} role="group" aria-label="Runs" className="space-y-4">
      <LoadFailureWithRetry
        what="the runs"
        read={read}
        focusAfterwards={groupRef}
      />
      <div className="grid gap-4 md:grid-cols-2">
        {box("The earlier run", "run1")}
        {box("The later run", "run2")}
      </div>
    </div>
  );
}

function Choice({
  label,
  placeholder,
  value,
  onChange,
  options,
}: {
  label: string;
  placeholder: string;
  value: string | null;
  onChange: (value: string) => void;
  options: { value: string; text: string; disabled?: boolean }[];
}) {
  return (
    <div className="space-y-2">
      <p className="text-sm text-text-muted">{label}</p>
      <Select value={value ?? ""} onValueChange={onChange}>
        <SelectTrigger
          aria-label={label}
          className="bg-surface-canvas/50 border-border-default"
        >
          <SelectValue placeholder={placeholder} />
        </SelectTrigger>
        <SelectContent className="max-w-[min(40rem,90vw)]">
          {options.map((option) => (
            <SelectItem
              key={option.value}
              value={option.value}
              disabled={option.disabled}
            >
              {option.text}
            </SelectItem>
          ))}
        </SelectContent>
      </Select>
    </div>
  );
}

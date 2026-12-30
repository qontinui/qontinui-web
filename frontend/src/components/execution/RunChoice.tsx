"use client";

import { useEffect } from "react";
import { Calendar, Workflow } from "lucide-react";

import { RunStatusBadge } from "@/components/testing/RunStatusBadge";
import {
  formatRunDuration,
  formatRunTime,
  formatStepCount,
  runVerdict,
} from "@/components/testing/utils";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import { Skeleton } from "@/components/ui/skeleton";
import { useAutomations, useTestRuns } from "@/hooks/useTesting";
import type { AutomationSummary } from "@/services/automation-overview";

/** The most the API serves in one answer. */
const RUNS_OFFERED = 100;

/** What the choice and the address carry: the id, or the name without one. */
const keyOf = ({ workflow_id, workflow_name }: AutomationSummary) =>
  workflow_id || workflow_name || "";

interface RunChoiceProps {
  projectId: string;
  /** The key of an automation, or its name in an address written before. */
  selectedWorkflow: string | null;
  onWorkflowChange: (workflow: string) => void;
  onRunChange: (runId: string) => void;
}

/** Choose an automation, then one of its runs. */
export function RunChoice({
  projectId,
  selectedWorkflow,
  onWorkflowChange,
  onRunChange,
}: RunChoiceProps) {
  const { data, failure } = useAutomations(projectId);
  // The runs that name no automation are one entry without an id and a name.
  const automations = data?.filter((automation) => keyOf(automation) !== "");
  const chosen =
    automations?.find((automation) => keyOf(automation) === selectedWorkflow) ??
    automations?.find(
      ({ workflow_name }) => workflow_name === selectedWorkflow
    );
  const chosenKey = chosen && keyOf(chosen);

  useEffect(() => {
    if (chosenKey !== undefined && chosenKey !== selectedWorkflow) {
      onWorkflowChange(chosenKey);
    }
  }, [chosenKey, selectedWorkflow, onWorkflowChange]);

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="space-y-2">
        <p className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <Workflow className="w-4 h-4" />
          Workflow
        </p>
        {automations === undefined ? (
          failure ? (
            <div role="alert" className="text-sm text-red-400">
              Failed to load workflows
            </div>
          ) : (
            <Skeleton className="h-9 w-full bg-muted" />
          )
        ) : automations.length > 0 ? (
          <Select value={chosenKey ?? ""} onValueChange={onWorkflowChange}>
            <SelectTrigger
              aria-label="Workflow"
              className="w-full bg-muted border-border"
            >
              <SelectValue placeholder="Select a workflow..." />
            </SelectTrigger>
            <SelectContent className="bg-muted border-border">
              {automations.map((automation) => {
                const key = keyOf(automation);
                const name = automation.workflow_name || key;
                return (
                  <SelectItem
                    key={key}
                    value={key}
                    textValue={name}
                    className="text-white hover:bg-muted"
                  >
                    <span className="flex-1">{name}</span>
                    <span className="text-xs text-muted-foreground ml-2">
                      {automation.run_count} run
                      {automation.run_count !== 1 ? "s" : ""}
                    </span>
                  </SelectItem>
                );
              })}
            </SelectContent>
          </Select>
        ) : (
          <div className="text-sm text-muted-foreground py-2">
            No workflows with execution history found
          </div>
        )}
      </div>

      <div className="space-y-2">
        <p className="text-sm font-medium text-muted-foreground flex items-center gap-2">
          <Calendar className="w-4 h-4" />
          Execution Run
        </p>
        {chosen ? (
          <RunSelect
            key={chosenKey}
            projectId={projectId}
            automation={chosen}
            onRunChange={onRunChange}
          />
        ) : (
          <div className="text-sm text-muted-foreground py-2">
            Select a workflow first
          </div>
        )}
      </div>
    </div>
  );
}

/** The runs of one automation, newest first. */
function RunSelect({
  projectId,
  automation: { workflow_id, workflow_name },
  onRunChange,
}: {
  projectId: string;
  automation: AutomationSummary;
  onRunChange: (runId: string) => void;
}) {
  const { data, failure } = useTestRuns({
    project_id: projectId,
    ...(workflow_id
      ? { workflow_id }
      : { workflow_name: workflow_name ?? undefined }),
    page: 1,
    page_size: RUNS_OFFERED,
  });

  if (data === undefined) {
    return failure ? (
      <div role="alert" className="text-sm text-red-400">
        Failed to load runs
      </div>
    ) : (
      <Skeleton className="h-9 w-full bg-muted" />
    );
  }
  if (data.items.length === 0) {
    return (
      <div className="text-sm text-muted-foreground py-2">
        No runs found for this workflow
      </div>
    );
  }
  return (
    <Select value="" onValueChange={onRunChange}>
      <SelectTrigger
        aria-label="Execution Run"
        className="w-full bg-muted border-border"
      >
        <SelectValue placeholder="Select a run..." />
      </SelectTrigger>
      <SelectContent className="bg-[#1A1A1B] border-border max-h-[300px]">
        {data.items.map((run) => (
          <SelectItem
            key={run.id}
            value={run.id}
            textValue={formatRunTime(run.start_time)}
            className="text-white hover:bg-muted"
          >
            <div className="flex items-center gap-3">
              <RunStatusBadge
                verdict={runVerdict({ ...run, failed_steps: run.steps.failed })}
              />
              <span>{formatRunTime(run.start_time)}</span>
              <span className="text-xs text-muted-foreground">
                {formatRunDuration(run.duration_seconds)}
              </span>
              <span className="text-xs text-muted-foreground">
                {formatStepCount(run.steps)}
              </span>
            </div>
          </SelectItem>
        ))}
      </SelectContent>
    </Select>
  );
}

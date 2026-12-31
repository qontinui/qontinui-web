"use client";

import { useEffect, useRef } from "react";
import Link from "next/link";
import { Calendar, Workflow } from "lucide-react";

import { LoadFailureWithRetry } from "@/components/overview/LoadFailureWithRetry";
import {
  automationOptions,
  runsOfAutomation,
} from "@/components/testing/automation-choice";
import { globalPaths } from "@/components/testing/paths";
import { RunStatusBadge } from "@/components/testing/RunStatusBadge";
import {
  formatRunDuration,
  formatRunTime,
  formatStepCount,
  plural,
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
import type { ListedTestRun } from "@/services/testing-service";

/** The most the API serves in one answer. */
const RUNS_OFFERED = 100;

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
  const read = useAutomations(projectId);
  const titleRef = useRef<HTMLParagraphElement>(null);
  const runTitleRef = useRef<HTMLParagraphElement>(null);
  const automations = read.data && automationOptions(read.data);
  const chosen =
    automations?.find(({ key }) => key === selectedWorkflow) ??
    automations?.find(
      ({ automation }) => automation.workflow_name === selectedWorkflow
    );
  const chosenKey = chosen?.key;

  useEffect(() => {
    if (chosenKey !== undefined && chosenKey !== selectedWorkflow) {
      onWorkflowChange(chosenKey);
    }
  }, [chosenKey, selectedWorkflow, onWorkflowChange]);

  return (
    <div className="grid grid-cols-1 md:grid-cols-2 gap-4">
      <div className="space-y-2">
        <p
          ref={titleRef}
          className="text-sm font-medium text-muted-foreground flex items-center gap-2"
        >
          <Workflow className="w-4 h-4" />
          Workflow
        </p>
        <LoadFailureWithRetry
          what="the workflows"
          read={read}
          focusAfterwards={titleRef}
        />
        {automations === undefined ? (
          read.failure === null && <Skeleton className="h-9 w-full bg-muted" />
        ) : automations.length > 0 ? (
          <Select value={chosenKey ?? ""} onValueChange={onWorkflowChange}>
            <SelectTrigger
              aria-label="Workflow"
              className="w-full bg-muted border-border"
            >
              <SelectValue placeholder="Select a workflow..." />
            </SelectTrigger>
            <SelectContent className="bg-muted border-border">
              {automations.map(({ key, text, automation }) => (
                <SelectItem
                  key={key}
                  value={key}
                  textValue={text}
                  className="text-white hover:bg-muted"
                >
                  <span className="flex-1">{text}</span>
                  <span className="text-xs text-muted-foreground ml-2">
                    {plural(automation.run_count, "run")}
                  </span>
                </SelectItem>
              ))}
            </SelectContent>
          </Select>
        ) : (
          <div className="text-sm text-muted-foreground py-2">
            No workflows with execution history found
          </div>
        )}
      </div>

      <div className="space-y-2">
        <p
          ref={runTitleRef}
          className="text-sm font-medium text-muted-foreground flex items-center gap-2"
        >
          <Calendar className="w-4 h-4" />
          Execution Run
        </p>
        {chosen ? (
          <RunSelect
            key={chosenKey}
            projectId={projectId}
            automation={chosen.automation}
            titleRef={runTitleRef}
            onRunChange={onRunChange}
          />
        ) : (
          !!automations?.length && (
            <div className="text-sm text-muted-foreground py-2">
              Select a workflow first
            </div>
          )
        )}
      </div>
    </div>
  );
}

/** The runs of one automation, newest first. */
function RunSelect({
  projectId,
  automation,
  titleRef,
  onRunChange,
}: {
  projectId: string;
  automation: AutomationSummary;
  titleRef: React.RefObject<HTMLElement | null>;
  onRunChange: (runId: string) => void;
}) {
  const read = useTestRuns({
    project_id: projectId,
    ...runsOfAutomation(automation),
    page: 1,
    page_size: RUNS_OFFERED,
  });

  const { data } = read;

  return (
    <>
      <LoadFailureWithRetry
        what="the runs"
        read={read}
        focusAfterwards={titleRef}
      />
      {data === undefined ? (
        read.failure === null && <Skeleton className="h-9 w-full bg-muted" />
      ) : data.items.length === 0 ? (
        <div className="text-sm text-muted-foreground py-2">
          No runs found for this workflow
        </div>
      ) : (
        <RunOptions runs={data.items} onRunChange={onRunChange} />
      )}
      {data !== undefined && data.total > data.items.length && (
        <p className="text-sm text-muted-foreground">
          The newest {data.items.length} runs.{" "}
          <Link
            href={globalPaths(projectId).runs}
            className="underline underline-offset-4"
          >
            All runs
          </Link>
        </p>
      )}
    </>
  );
}

function RunOptions({
  runs,
  onRunChange,
}: {
  runs: ListedTestRun[];
  onRunChange: (runId: string) => void;
}) {
  return (
    <Select value="" onValueChange={onRunChange}>
      <SelectTrigger
        aria-label="Execution Run"
        className="w-full bg-muted border-border"
      >
        <SelectValue placeholder="Select a run..." />
      </SelectTrigger>
      <SelectContent className="bg-[#1A1A1B] border-border max-h-[300px]">
        {runs.map((run) => (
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

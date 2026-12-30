"use client";

import type { Ref } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Clock } from "lucide-react";
import { RunOutcome } from "@/components/testing/RunOutcome";
import { RunStatusBadge } from "@/components/testing/RunStatusBadge";
import { StillGoing } from "@/components/testing/StillGoing";
import { formatRunDuration, runVerdict } from "@/components/testing/utils";
import { cn } from "@/lib/utils";
import { countStepOutcomes } from "@/services/test-run-steps";
import type {
  TestRunOverview,
  TransitionResult,
} from "@/services/testing-service";
import { format } from "date-fns";

interface RunSummaryCardProps {
  run: TestRunOverview;
  /** When the run was read. */
  readAt: number | null;
  nameRef: Ref<HTMLDivElement>;
  /** Left out until they are read. */
  steps?: TransitionResult[];
}

export function RunSummaryCard({
  run,
  readAt,
  steps,
  nameRef,
}: RunSummaryCardProps) {
  return (
    <Card className="bg-muted border-border">
      <CardHeader>
        <div className="flex items-start justify-between gap-4">
          <div className="min-w-0 break-words">
            <CardTitle ref={nameRef} className="text-2xl mb-2">
              {run.workflow_name}
            </CardTitle>
            <CardDescription className="text-muted-foreground">
              Run ID: {run.id} &bull; Started{" "}
              {format(new Date(run.start_time), "MMM dd, yyyy HH:mm:ss")}
            </CardDescription>
          </div>
          <div className="flex shrink-0 flex-col items-end gap-1">
            <RunStatusBadge
              verdict={runVerdict({
                ...run,
                failed_steps: steps ? countStepOutcomes(steps).failed : null,
              })}
            />
            <StillGoing run={run} readAt={readAt} />
          </div>
        </div>
      </CardHeader>
      <CardContent>
        <div className="grid gap-6 md:grid-cols-[minmax(0,1fr)_auto_auto]">
          <RunOutcome run={run} steps={steps} />
          <div className="space-y-2">
            <div className="text-sm text-muted-foreground flex items-center gap-2">
              <Clock className="w-4 h-4" />
              Duration
            </div>
            <div className="text-2xl font-bold">
              {formatRunDuration(run.duration_seconds)}
            </div>
          </div>
          <div className="space-y-2">
            <div className="text-sm text-muted-foreground">Deficiencies</div>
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

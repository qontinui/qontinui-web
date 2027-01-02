"use client";

import { PlayCircle } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import {
  Tooltip,
  TooltipContent,
  TooltipProvider,
  TooltipTrigger,
} from "@/components/ui/tooltip";
import { cn } from "@/lib/utils";
import { isFailedStep, type RecordedStep } from "@/services/test-run-steps";
import type { TestRunStatus } from "@/services/testing-service";

const WORDS: Record<TestRunStatus, string> = {
  pending: "Pending",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  timeout: "Timed out",
  cancelled: "Cancelled",
  paused: "Paused",
};

// The 300 shades: the 400 and 500 ones are hard to read on their own tint.
const RED = "bg-red-500/20 text-red-300 border-red-500/30";
const BLUE = "bg-blue-500/20 text-blue-300 border-blue-500/30";
const PLAIN = "bg-text-muted/20 text-foreground border-text-muted/30";

interface RunStatusBadgeProps {
  status: TestRunStatus;
  /** Left out where they are not known, as in a list of runs. */
  steps?: RecordedStep[];
}

/**
 * The status as it was reported, red when the run or one of its steps failed.
 * No run gets a green badge: "completed" says that it ended, not that all is
 * well, and the tooltip says so.
 */
export function RunStatusBadge({ status, steps = [] }: RunStatusBadgeProps) {
  const isRed =
    status === "failed" || status === "timeout" || steps.some(isFailedStep);
  const isRunning = status === "running";

  const badge = (
    // 24 px high: the badge of a run that ended is a target, it has a tooltip.
    <Badge className={cn("min-h-6", isRed ? RED : isRunning ? BLUE : PLAIN)}>
      {isRunning && <PlayCircle className="animate-pulse" />}
      {WORDS[status]}
    </Badge>
  );
  if (status !== "completed") return badge;

  return (
    <TooltipProvider delayDuration={200}>
      <Tooltip>
        <TooltipTrigger asChild tabIndex={0} className="cursor-help">
          {badge}
        </TooltipTrigger>
        <TooltipContent className="max-w-xs">
          The run ended. A run that was stopped or ran out of time also reads
          “Completed” today.
        </TooltipContent>
      </Tooltip>
    </TooltipProvider>
  );
}

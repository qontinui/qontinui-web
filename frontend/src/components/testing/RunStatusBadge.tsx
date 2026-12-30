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

import { RUN_STATUS_WORDS, type RunVerdict } from "./utils";

// The 300 shades: the 400 and 500 ones are hard to read on their own tint.
const RED = "bg-red-500/20 text-red-300 border-red-500/30";
const BLUE = "bg-blue-500/20 text-blue-300 border-blue-500/30";
const PLAIN = "bg-text-muted/20 text-foreground border-text-muted/30";

interface RunStatusBadgeProps {
  /** What `runVerdict` says of the run. */
  verdict: Pick<RunVerdict, "status" | "hasFailed">;
}

/**
 * The status as it was reported, red when the run or one of its steps failed.
 * No run gets a green badge: "completed" says that it ended, not that all is
 * well, and the tooltip says so.
 */
export function RunStatusBadge({
  verdict: { status, hasFailed },
}: RunStatusBadgeProps) {
  const isRunning = status === "running";

  const badge = (
    // 24 px high: the badge of a run that ended is a target, it has a tooltip.
    <Badge
      className={cn("min-h-6", hasFailed ? RED : isRunning ? BLUE : PLAIN)}
    >
      {isRunning && <PlayCircle className="animate-pulse" />}
      {RUN_STATUS_WORDS[status]}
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

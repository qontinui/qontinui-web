"use client";

import { useRef, useState } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { ScrollArea } from "@/components/ui/scroll-area";
import { ChevronDown, ChevronUp } from "lucide-react";
import { StepMark } from "@/components/testing/StepMark";
import { formatStepKind } from "@/components/testing/utils";
import type { QueryRead } from "@/hooks/use-query-read";
import { cn } from "@/lib/utils";
import { stepOutcome } from "@/services/test-run-steps";
import type {
  TestRunSteps,
  TransitionResult,
} from "@/services/testing-service";
import { format } from "date-fns";
import { LoadedList } from "./LoadedList";

interface TimelineTabProps {
  steps: QueryRead<TestRunSteps>;
}

export function TimelineTab({ steps }: TimelineTabProps) {
  const titleRef = useRef<HTMLDivElement>(null);
  return (
    <Card className="bg-muted border-border">
      <CardHeader>
        <CardTitle ref={titleRef}>Steps</CardTitle>
        <CardDescription className="text-text-secondary">
          All steps of this run, in the order they were recorded
        </CardDescription>
      </CardHeader>
      <CardContent>
        <LoadedList what="the steps" read={steps} titleRef={titleRef}>
          {({ transitions }) =>
            transitions.length === 0 ? (
              <p className="text-center py-12 text-muted-foreground">
                No step was recorded.
              </p>
            ) : (
              <ScrollArea className="h-[600px] pr-4">
                <ol aria-label="Steps" className="space-y-2">
                  {transitions.map((step, index) => (
                    <StepRow key={step.id} step={step} number={index + 1} />
                  ))}
                </ol>
              </ScrollArea>
            )
          }
        </LoadedList>
      </CardContent>
    </Card>
  );
}

/** Red is for a step that failed, not for one that did nothing. */
function frameOf(step: TransitionResult): string {
  switch (stepOutcome(step)) {
    case "succeeded":
      return "border-green-500/30 bg-green-500/5";
    case "failed":
      return "border-red-500/30 bg-red-500/5";
    default:
      return "border-border bg-background/50";
  }
}

interface StepRowProps {
  step: TransitionResult;
  /** The place of the step in the run, counted from 1. */
  number: number;
}

function StepRow({ step, number }: StepRowProps) {
  const [isExpanded, setIsExpanded] = useState(false);

  return (
    <li className={cn("rounded-lg border", frameOf(step))}>
      <div
        role="button"
        tabIndex={0}
        aria-expanded={isExpanded}
        className="flex items-center gap-4 p-4 cursor-pointer hover:bg-white/5"
        onClick={() => setIsExpanded(!isExpanded)}
        onKeyDown={(e) => {
          if (e.key === "Enter" || e.key === " ") {
            e.preventDefault();
            e.currentTarget.click();
          }
        }}
      >
        <div className="flex-shrink-0 w-8 h-8 rounded-full bg-background/50 flex items-center justify-center text-xs font-bold">
          {number}
        </div>
        <StepMark step={step} />
        <div className="flex-1 min-w-0">
          <div className="mb-1 font-medium text-sm">{step.action_name}</div>
          <div className="flex flex-wrap items-center gap-x-4 gap-y-1 text-xs text-text-secondary">
            <Badge variant="outline" className="text-xs">
              {formatStepKind(step.action_type)}
            </Badge>
            {/* The API sends 0 for a duration that nobody recorded. */}
            {step.duration_ms > 0 && <span>{step.duration_ms}ms</span>}
            <span>{format(new Date(step.executed_at), "HH:mm:ss.SSS")}</span>
            {step.from_state && step.to_state && (
              <span className="min-w-0">
                {step.from_state} &rarr; {step.to_state}
              </span>
            )}
          </div>
        </div>
        {isExpanded ? (
          <ChevronUp className="flex-shrink-0 w-4 h-4 text-muted-foreground" />
        ) : (
          <ChevronDown className="flex-shrink-0 w-4 h-4 text-muted-foreground" />
        )}
      </div>

      {isExpanded && (
        <div className="px-4 pb-4 space-y-3 border-t border-border">
          <div className="grid grid-cols-2 gap-4 pt-3">
            <div className="min-w-0">
              <div className="text-xs text-text-secondary mb-1">From State</div>
              <div className="text-sm font-mono">
                {step.from_state || "not recorded"}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-xs text-text-secondary mb-1">To State</div>
              <div className="text-sm font-mono">
                {step.to_state || "not recorded"}
              </div>
            </div>
            <div className="min-w-0">
              <div className="text-xs text-text-secondary mb-1">
                Action Type
              </div>
              <div className="text-sm">{formatStepKind(step.action_type)}</div>
            </div>
            <div className="min-w-0">
              <div className="text-xs text-text-secondary mb-1">Duration</div>
              <div className="text-sm">
                {/* A 0 stands for both: whole milliseconds are recorded. */}
                {step.duration_ms > 0
                  ? `${step.duration_ms}ms`
                  : "not recorded, or under 1ms"}
              </div>
            </div>
          </div>

          {step.error_message && (
            <div className="bg-red-500/10 border border-red-500/30 rounded p-3">
              <div className="text-xs text-red-400 mb-1 font-semibold">
                Error
              </div>
              <pre className="text-xs text-red-300 font-mono whitespace-pre-wrap">
                {step.error_message}
              </pre>
            </div>
          )}
        </div>
      )}
    </li>
  );
}

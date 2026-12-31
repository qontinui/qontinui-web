"use client";

import { useRef } from "react";
import {
  Card,
  CardContent,
  CardHeader,
  CardTitle,
  CardDescription,
} from "@/components/ui/card";
import { ScrollArea } from "@/components/ui/scroll-area";
import { StateGraphVisualization } from "@/components/testing/StateGraphVisualization";
import {
  formatCoverage,
  NO_STATE,
  STATE_EXPLANATION,
  STATE_LIST_EXPLANATION,
} from "@/components/testing/utils";
import type { QueryRead } from "@/hooks/use-query-read";
import { cn } from "@/lib/utils";
import type { TestRunOverview, TestRunSteps } from "@/services/testing-service";
import { LoadedList } from "./LoadedList";

interface CoverageTabProps {
  run: TestRunOverview;
  steps: QueryRead<TestRunSteps>;
}

export function CoverageTab({ run, steps }: CoverageTabProps) {
  const titleRef = useRef<HTMLDivElement>(null);
  // A run without a record of its own leaves the counting to its steps.
  const states_covered = run.states_covered ?? steps.data?.states_visited;
  const coverage =
    states_covered === undefined
      ? null
      : formatCoverage({ ...run, states_covered });

  return (
    <Card className="bg-muted border-border">
      <CardHeader>
        <CardTitle ref={titleRef}>States</CardTitle>
        {coverage && (
          <p className="flex items-baseline gap-3 text-sm">
            {coverage.percentage && (
              <span className="text-2xl font-bold text-primary">
                {coverage.percentage}
              </span>
            )}
            <span>{coverage.states}</span>
          </p>
        )}
        <CardDescription className="text-text-secondary">
          {STATE_EXPLANATION}
        </CardDescription>
      </CardHeader>
      <CardContent>
        <LoadedList what="the steps" read={steps} titleRef={titleRef}>
          {({ transitions, state_coverage }) => (
            <>
              <StateGraphVisualization steps={transitions} />
              <CardDescription className="text-text-secondary">
                {STATE_LIST_EXPLANATION}
              </CardDescription>
              <ScrollArea className="h-[600px] pr-4">
                <ul aria-label="States" className="space-y-3">
                  {state_coverage.map((state) => {
                    const stateSuccessRate =
                      state.times_visited > 0
                        ? (
                            (state.successful_visits / state.times_visited) *
                            100
                          ).toFixed(0)
                        : "0";

                    return (
                      <li
                        key={state.state_name}
                        className="flex items-center justify-between p-4 rounded-lg bg-background/50 border border-border"
                      >
                        <div className="flex-1 min-w-0">
                          <div className="font-medium mb-2">
                            {state.state_name}
                          </div>
                          <div className="flex items-center gap-4 text-sm text-text-secondary">
                            <span>Visited: {state.times_visited}</span>
                            <span className="text-green-500">
                              Success: {state.successful_visits}
                            </span>
                            <span
                              className={cn(
                                state.failed_visits > 0 && "text-red-400"
                              )}
                            >
                              Failed: {state.failed_visits}
                            </span>
                            {state.average_duration_ms !== null && (
                              <span>Avg: {state.average_duration_ms}ms</span>
                            )}
                          </div>
                        </div>
                        <div className="flex items-center gap-3">
                          <div className="w-24 h-2 bg-border rounded-full overflow-hidden">
                            <div
                              className="h-full bg-green-500"
                              style={{
                                width: `${stateSuccessRate}%`,
                              }}
                            />
                          </div>
                          <span className="text-sm font-medium w-12 text-right">
                            {stateSuccessRate}%
                          </span>
                        </div>
                      </li>
                    );
                  })}
                </ul>
                {state_coverage.length === 0 && (
                  <div className="text-center py-12 text-text-secondary">
                    {NO_STATE}
                  </div>
                )}
              </ScrollArea>
            </>
          )}
        </LoadedList>
      </CardContent>
    </Card>
  );
}

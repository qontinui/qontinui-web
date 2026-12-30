"use client";

import { useRef, type Ref } from "react";
import { useTestRunComparison } from "@/hooks/useTesting";
import type {
  TestRunComparisonData,
  TestRunDetail,
} from "@/services/testing-service";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import {
  CheckCircle2,
  XCircle,
  AlertTriangle,
  TrendingUp,
  TrendingDown,
  ArrowRight,
  Clock,
} from "lucide-react";
import { format } from "date-fns";
import { RunLoadFailure } from "./RunLoadFailure";
import { RunStatusBadge } from "./RunStatusBadge";
import { formatCoverage, formatRunDuration, runVerdict } from "./utils";

interface TestRunComparisonProps {
  run1Id: string;
  run2Id: string;
}

const getCoverageColor = (change: number) => {
  if (change > 0) return "text-green-500";
  if (change < 0) return "text-red-500";
  return "text-text-muted";
};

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
        <Comparison {...comparison.data} titleRef={titleRef} />
      )}
    </div>
  );
}

function Comparison({
  run1,
  run2,
  comparison: comp,
  titleRef,
}: TestRunComparisonData & { titleRef: Ref<HTMLDivElement> }) {
  return (
    <>
      {/* Summary Comparison Card */}
      <Card className="bg-surface-raised/50 border-border-subtle/50">
        <CardHeader>
          <CardTitle ref={titleRef} className="text-xl">
            Test Run Summary
          </CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            <RunColumn label="Baseline Run" run={run1} />

            {/* Comparison Arrow */}
            <div className="flex items-center justify-center">
              <ArrowRight className="w-8 h-8 text-brand-primary" />
            </div>

            <RunColumn label="Comparison Run" run={run2} differences={comp} />
          </div>
        </CardContent>
      </Card>

      {/* Coverage Differences */}
      <Card className="bg-surface-raised/50 border-border-subtle/50">
        <CardHeader>
          <CardTitle className="text-xl">Coverage Changes</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-1 md:grid-cols-3 gap-6">
            {comp.coverage_diff.percentage_change !== null && (
              <div className="p-4 rounded-lg bg-surface-canvas/50 border border-border-subtle/30">
                <div className="flex items-center justify-between mb-2">
                  <span className="text-sm text-text-muted">Coverage %</span>
                  {comp.coverage_diff.percentage_change > 0 ? (
                    <TrendingUp className="w-4 h-4 text-green-500" />
                  ) : comp.coverage_diff.percentage_change < 0 ? (
                    <TrendingDown className="w-4 h-4 text-red-500" />
                  ) : (
                    <Clock className="w-4 h-4 text-text-muted" />
                  )}
                </div>
                <div
                  className={`text-2xl font-bold ${getCoverageColor(comp.coverage_diff.percentage_change)}`}
                >
                  {comp.coverage_diff.percentage_change > 0 ? "+" : ""}
                  {comp.coverage_diff.percentage_change.toFixed(2)}%
                </div>
              </div>
            )}

            <div className="p-4 rounded-lg bg-surface-canvas/50 border border-border-subtle/30">
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm text-text-muted">States</span>
                {comp.coverage_diff.states_gained > 0 ? (
                  <TrendingUp className="w-4 h-4 text-green-500" />
                ) : comp.coverage_diff.states_gained < 0 ? (
                  <TrendingDown className="w-4 h-4 text-red-500" />
                ) : (
                  <Clock className="w-4 h-4 text-text-muted" />
                )}
              </div>
              <div
                className={`text-2xl font-bold ${getCoverageColor(comp.coverage_diff.states_gained)}`}
              >
                {comp.coverage_diff.states_gained > 0 ? "+" : ""}
                {comp.coverage_diff.states_gained}
              </div>
            </div>

            <div className="p-4 rounded-lg bg-surface-canvas/50 border border-border-subtle/30">
              <div className="flex items-center justify-between mb-2">
                <span className="text-sm text-text-muted">Transitions</span>
                {comp.coverage_diff.transitions_gained > 0 ? (
                  <TrendingUp className="w-4 h-4 text-green-500" />
                ) : comp.coverage_diff.transitions_gained < 0 ? (
                  <TrendingDown className="w-4 h-4 text-red-500" />
                ) : (
                  <Clock className="w-4 h-4 text-text-muted" />
                )}
              </div>
              <div
                className={`text-2xl font-bold ${getCoverageColor(comp.coverage_diff.transitions_gained)}`}
              >
                {comp.coverage_diff.transitions_gained > 0 ? "+" : ""}
                {comp.coverage_diff.transitions_gained}
              </div>
            </div>
          </div>
        </CardContent>
      </Card>

      {/* Regressions */}
      {comp.regressions.length > 0 && (
        <Card className="bg-surface-raised/50 border-red-500/30">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-xl flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-red-500" />
                Regressions
              </CardTitle>
              <Badge className="bg-red-500/20 text-red-400 border-red-500/30">
                {comp.regressions.length}
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {comp.regressions.map((transition, idx) => (
                <div
                  key={idx}
                  className="p-4 rounded-lg bg-surface-canvas/50 border border-red-500/20"
                >
                  <div className="flex items-center gap-2 mb-2">
                    <XCircle className="w-4 h-4 text-red-500" />
                    <span className="font-medium">{transition.from_state}</span>
                    <span className="text-text-muted">→</span>
                    <span className="font-medium">{transition.to_state}</span>
                  </div>
                  {transition.run2_error && (
                    <div className="whitespace-pre-wrap break-words text-sm text-red-400 bg-red-500/10 p-2 rounded mt-2">
                      {transition.run2_error}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Fixed Issues */}
      {comp.fixed.length > 0 && (
        <Card className="bg-surface-raised/50 border-green-500/30">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-xl flex items-center gap-2">
                <CheckCircle2 className="w-5 h-5 text-green-500" />
                Fixed Issues
              </CardTitle>
              <Badge className="bg-green-500/20 text-green-400 border-green-500/30">
                {comp.fixed.length}
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {comp.fixed.map((transition, idx) => (
                <div
                  key={idx}
                  className="p-4 rounded-lg bg-surface-canvas/50 border border-green-500/20"
                >
                  <div className="flex items-center gap-2">
                    <CheckCircle2 className="w-4 h-4 text-green-500" />
                    <span className="font-medium">{transition.from_state}</span>
                    <span className="text-text-muted">→</span>
                    <span className="font-medium">{transition.to_state}</span>
                  </div>
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* New Failures */}
      {comp.new_failures.length > 0 && (
        <Card className="bg-surface-raised/50 border-yellow-500/30">
          <CardHeader>
            <div className="flex items-center justify-between">
              <CardTitle className="text-xl flex items-center gap-2">
                <AlertTriangle className="w-5 h-5 text-yellow-500" />
                New Failures
              </CardTitle>
              <Badge className="bg-yellow-500/20 text-yellow-400 border-yellow-500/30">
                {comp.new_failures.length}
              </Badge>
            </div>
          </CardHeader>
          <CardContent>
            <div className="space-y-3">
              {comp.new_failures.map((transition, idx) => (
                <div
                  key={idx}
                  className="p-4 rounded-lg bg-surface-canvas/50 border border-yellow-500/20"
                >
                  <div className="flex items-center gap-2 mb-2">
                    <XCircle className="w-4 h-4 text-yellow-500" />
                    <span className="font-medium">{transition.from_state}</span>
                    <span className="text-text-muted">→</span>
                    <span className="font-medium">{transition.to_state}</span>
                    <Badge variant="outline" className="text-xs">
                      New in run 2
                    </Badge>
                  </div>
                  {transition.error && (
                    <div className="text-sm text-yellow-400 bg-yellow-500/10 p-2 rounded mt-2">
                      {transition.error}
                    </div>
                  )}
                </div>
              ))}
            </div>
          </CardContent>
        </Card>
      )}

      {/* Unchanged Stats */}
      <Card className="bg-surface-raised/50 border-border-subtle/50">
        <CardHeader>
          <CardTitle className="text-xl">Unchanged Transitions</CardTitle>
        </CardHeader>
        <CardContent>
          <div className="text-center py-6">
            <div className="text-4xl font-bold text-text-muted mb-2">
              {comp.unchanged_count}
            </div>
            <div className="text-sm text-text-muted">
              Transitions with consistent results across both runs
            </div>
          </div>
        </CardContent>
      </Card>
    </>
  );
}

/** What one run recorded. The second one says how it differs from the first. */
function RunColumn({
  label,
  run,
  differences,
}: {
  label: string;
  run: TestRunDetail;
  differences?: TestRunComparisonData["comparison"];
}) {
  const coverage = formatCoverage(run);
  const coverageChange = differences?.coverage_diff.percentage_change ?? null;
  const newDeficiencies = differences?.deficiencies_diff.new_count ?? 0;
  const secondsChange = differences?.execution_time_diff.seconds_change ?? 0;

  return (
    <div className="space-y-4">
      <div>
        <div className="text-sm text-text-muted mb-1">{label}</div>
        <div className="flex flex-wrap items-center gap-2">
          <span className="font-medium text-lg">{run.workflow_name}</span>
          <RunStatusBadge
            verdict={runVerdict({
              ...run,
              failed_steps: run.failed_transitions,
            })}
          />
        </div>
        <div className="text-xs text-text-muted">
          {format(new Date(run.start_time), "MMM dd, yyyy HH:mm")}
        </div>
      </div>

      <div className="space-y-2">
        <div className="flex justify-between gap-4">
          <span className="text-sm text-text-muted">Coverage</span>
          <div className="flex items-center gap-2 text-right">
            <span className="font-medium">
              {coverage.percentage ?? coverage.states}
            </span>
            {coverageChange !== null && (
              <span className={`text-xs ${getCoverageColor(coverageChange)}`}>
                ({coverageChange > 0 ? "+" : ""}
                {coverageChange.toFixed(1)}%)
              </span>
            )}
          </div>
        </div>
        <div className="flex justify-between">
          <span className="text-sm text-text-muted">Pass Rate</span>
          {run.total_transitions > 0 ? (
            <span className="font-medium text-green-500">
              {(
                (run.successful_transitions / run.total_transitions) *
                100
              ).toFixed(1)}
              %
            </span>
          ) : (
            <span className="font-medium">no steps</span>
          )}
        </div>
        <div className="flex justify-between">
          <span className="text-sm text-text-muted">Deficiencies</span>
          <div className="flex items-center gap-2">
            <span className="font-medium text-red-400">
              {run.deficiencies_found}
            </span>
            {newDeficiencies > 0 && (
              <span className="text-xs text-red-400">(+{newDeficiencies})</span>
            )}
          </div>
        </div>
        <div className="flex justify-between">
          <span className="text-sm text-text-muted">Duration</span>
          <div className="flex items-center gap-2">
            <span className="font-medium">
              {formatRunDuration(run.duration_seconds)}
            </span>
            {secondsChange !== 0 && (
              <span
                className={`text-xs ${secondsChange > 0 ? "text-red-400" : "text-green-500"}`}
              >
                ({secondsChange > 0 ? "+" : ""}
                {secondsChange}s)
              </span>
            )}
          </div>
        </div>
      </div>
    </div>
  );
}

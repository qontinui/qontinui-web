"use client";

/**
 * ExecutionHistoryView
 *
 * Displays historical execution data for a specific run.
 * This component fetches data from the REST API and displays it using
 * the shared TreeExecutionResults component.
 */

import type { RefObject } from "react";
import { useIsFetching } from "@tanstack/react-query";

import { RunLoadFailure } from "@/components/testing/RunLoadFailure";
import { Explanation, listedReason } from "@/components/testing/RunOutcome";
import { RunStatusBadge } from "@/components/testing/RunStatusBadge";
import { runVerdict } from "@/components/testing/utils";
import {
  executionKeys,
  useExecutionRun,
  useExecutionTree,
} from "@/hooks/useExecution";
import type { ExecutionTreeNode } from "@/services/execution-service";
import { TreeExecutionResults } from "@/components/shared/TreeExecutionResults";
import { Card, CardContent, CardHeader } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { Skeleton } from "@/components/ui/skeleton";
import { RefreshCw, History, ArrowLeft } from "lucide-react";
import type { DisplayNode, NodeStatus, NodeType } from "@/types/tree-events";

interface ExecutionHistoryViewProps {
  /** Execution run ID to display */
  runId: string;
  /** Callback when back button is clicked */
  onBack?: () => void;
  /** Whether to show the back button */
  showBackButton?: boolean;
  /** Map of state/element IDs to display names */
  nameMap?: Map<string, string>;
  /** The heading, for a caller that moves the focus to it. */
  headingRef: RefObject<HTMLHeadingElement | null>;
}

/** Stands here until the steps are read. */
function StepsSkeleton() {
  return (
    <div className="space-y-6">
      {/* Header skeleton */}
      <Card className="bg-surface-raised/50 border-border-subtle">
        <CardHeader>
          <div className="flex items-center justify-between">
            <div className="flex items-center gap-3">
              <Skeleton className="h-7 w-48 bg-surface-raised" />
              <Skeleton className="h-6 w-20 bg-surface-raised" />
            </div>
            <Skeleton className="h-9 w-24 bg-surface-raised" />
          </div>
        </CardHeader>
        <CardContent>
          <div className="grid grid-cols-4 gap-4">
            {[...Array(4)].map((_, i) => (
              <Skeleton key={i} className="h-20 bg-surface-raised" />
            ))}
          </div>
        </CardContent>
      </Card>

      {/* Steps skeleton */}
      <Card className="bg-surface-raised/50 border-border-subtle">
        <CardHeader>
          <Skeleton className="h-6 w-32 bg-surface-raised" />
        </CardHeader>
        <CardContent>
          <div className="space-y-2">
            {[...Array(5)].map((_, i) => (
              <Skeleton key={i} className="h-16 bg-surface-raised" />
            ))}
          </div>
        </CardContent>
      </Card>
    </div>
  );
}

/**
 * Convert API display nodes to the format expected by TreeExecutionResults
 */
function convertApiNodes(apiNodes: ExecutionTreeNode[]): DisplayNode[] {
  function convert(node: ExecutionTreeNode): DisplayNode {
    return {
      id: node.id,
      nodeType: node.node_type as NodeType,
      name: node.name,
      timestamp: node.timestamp,
      endTimestamp: node.end_timestamp ?? null,
      duration: node.duration ?? null,
      status: node.status as NodeStatus,
      metadata: { isExpandable: false, isInline: false, ...node.metadata },
      error: node.error ?? null,
      children: node.children.map(convert),
      isExpanded: node.is_expanded,
      level: node.level,
    };
  }

  return apiNodes.map(convert);
}

export function ExecutionHistoryView({
  runId,
  onBack,
  showBackButton = true,
  nameMap,
  headingRef,
}: ExecutionHistoryViewProps) {
  const run = useExecutionRun(runId);
  const steps = useExecutionTree(runId);
  const tree = steps.data;
  const isReading =
    useIsFetching({ queryKey: executionKeys.runDetail(runId) }) > 0;
  // One message for both reads, as what keeps the run from being read mostly
  // keeps its steps as well. It waits until the first read of the run has
  // ended, and one press reads again whatever is missing.
  const both = {
    failure: run.failure ?? (run.isLoading ? null : steps.failure),
    isRetrying: run.isRetrying || steps.isRetrying,
    retry: () => {
      for (const read of [run, steps]) if (read.failure) read.retry();
    },
  };
  const failedSteps = run.data?.stats.failed_actions ?? 0;
  const badge = run.data && (
    <RunStatusBadge
      verdict={runVerdict({
        status: run.data.status,
        failed_steps: failedSteps,
      })}
    />
  );
  // Without a reason of its own, a run with a failed step shows it below.
  const reason =
    run.data && (run.data.error_message || failedSteps === 0)
      ? listedReason({
          status: run.data.status,
          error_message: run.data.error_message ?? null,
          first_failed_step: null,
          steps: {
            total: run.data.stats.total_actions,
            succeeded: run.data.stats.successful_actions,
            failed: failedSteps,
            skipped: run.data.stats.skipped_actions,
          },
        })
      : null;

  // Convert API nodes to DisplayNode format
  const displayNodes = convertApiNodes(tree?.root_nodes ?? []);

  // Use initial states from API (stored when workflow started), fall back to extracting from tree
  const { initialStates: extractedInitialStates, finalStates } =
    extractStates(displayNodes);
  const initialStates = tree?.initial_state_ids.length
    ? tree.initial_state_ids
    : extractedInitialStates;
  const stateNameMap = new Map(Object.entries(tree?.state_name_map ?? {}));

  return (
    <div className="space-y-4">
      {/* Header */}
      <div className="flex items-center justify-between">
        <div className="flex items-center gap-3">
          {showBackButton && onBack && (
            <Button
              variant="ghost"
              size="sm"
              onClick={onBack}
              className="text-text-muted hover:text-white"
            >
              <ArrowLeft className="w-4 h-4 mr-1" />
              Back
            </Button>
          )}
          <div className="flex items-center gap-2">
            <History className="w-5 h-5 text-text-muted" />
            <h2 ref={headingRef} className="flex items-center gap-2">
              <span className="text-sm text-text-muted">Run ID:</span>
              <Badge variant="outline" className="font-mono text-xs">
                {runId.slice(0, 8)}...
              </Badge>
            </h2>
          </div>
        </div>
        <Button
          variant="outline"
          size="sm"
          onClick={() => {
            if (isReading) return;
            run.retry();
            steps.retry();
          }}
          // Not `disabled`: the browser would take the focus away.
          aria-disabled={isReading}
          className="border-border-default aria-disabled:cursor-default aria-disabled:opacity-50"
        >
          <RefreshCw
            className={`w-4 h-4 mr-2 ${isReading ? "animate-spin" : ""}`}
          />
          Refresh
        </Button>
      </div>

      <RunLoadFailure
        {...(run.failure
          ? { what: "this run", runIds: [runId] }
          : { what: "the steps of this run" })}
        read={both}
        focusAfterwards={headingRef}
      />

      {reason && (
        <div className="text-sm text-foreground">
          <Explanation key={reason.reason} {...reason} />
        </div>
      )}

      {/* Execution Results */}
      {tree ? (
        <TreeExecutionResults
          displayNodes={displayNodes}
          workflowName={tree.workflow_name || "Execution"}
          badge={badge}
          durationMs={tree.duration_ms || 0}
          initialStates={initialStates}
          finalStates={finalStates}
          isLive={false}
          nameMap={
            // Merge parent nameMap with stateNameMap from API (API takes precedence)
            nameMap
              ? new Map([...nameMap, ...stateNameMap])
              : stateNameMap.size > 0
                ? stateNameMap
                : undefined
          }
        />
      ) : (
        <>
          {badge}
          {both.failure === null && <StepsSkeleton />}
        </>
      )}
    </div>
  );
}

/**
 * Extract initial and final states from the execution tree
 */
function extractStates(nodes: DisplayNode[]): {
  initialStates: string[];
  finalStates: string[];
} {
  const initialStates = new Set<string>();
  const finalStates = new Set<string>();

  function traverse(node: DisplayNode) {
    const stateContext = node.metadata?.stateContext as
      | {
          active_before?: string[];
          active_after?: string[];
        }
      | undefined;

    if (stateContext?.active_before) {
      // First node's "before" states are initial states
      if (initialStates.size === 0) {
        stateContext.active_before.forEach((s) => initialStates.add(s));
      }
    }

    if (stateContext?.active_after) {
      // Keep updating final states as we traverse
      finalStates.clear();
      stateContext.active_after.forEach((s) => finalStates.add(s));
    }

    node.children?.forEach(traverse);
  }

  nodes.forEach(traverse);

  return {
    initialStates: Array.from(initialStates),
    finalStates: Array.from(finalStates),
  };
}

export default ExecutionHistoryView;

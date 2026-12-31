"use client";

import { useState, type ReactNode, type RefObject } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useIsFetching, useQueryClient } from "@tanstack/react-query";
import { RefreshCw } from "lucide-react";

import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { testingKeys, useTestRuns } from "@/hooks/useTesting";
import { cn } from "@/lib/utils";
import type { ListedTestRun } from "@/services/testing-service";

import { PagedList } from "./PagedList";
import { Explanation, listedReason } from "./RunOutcome";
import { RunStatusBadge } from "./RunStatusBadge";
import {
  formatRunDuration,
  formatRunTime,
  formatStepCount,
  isSimulated,
  RUN_TYPE_WORDS,
  runVerdict,
} from "./utils";

const RUNS_PER_PAGE = 20;

interface IntegrationTestRunsListProps {
  projectId: string;
  /** The address that shows one run on the page this list stands on. */
  runHref: (runId: string) => string;
  /** Said when the project has no run. */
  nothing: ReactNode;
  headingRef: RefObject<HTMLHeadingElement | null>;
}

/** The runs of a project on the two pages for integration tests. */
export function IntegrationTestRunsList(props: IntegrationTestRunsListProps) {
  // Another project starts anew: no row and no page of the old one.
  return <RunsOfProject key={props.projectId} {...props} />;
}

function RunsOfProject({
  projectId,
  runHref,
  nothing,
  headingRef,
}: IntegrationTestRunsListProps) {
  const [page, setPage] = useState(1);
  const read = useTestRuns({
    project_id: projectId,
    page,
    page_size: RUNS_PER_PAGE,
  });

  return (
    <PagedList
      title="Test Run History"
      what="the runs"
      headingRef={headingRef}
      read={read}
      page={page}
      onPageChange={setPage}
      actions={<RefreshButton />}
      filters={
        <p className="text-sm text-muted-foreground">
          Previous integration test results using historical execution data.
        </p>
      }
      isFiltered={false}
      onClear={() => {}}
      nothingFits={null}
      nothing={nothing}
    >
      {(runs) => (
        <ul className="space-y-3">
          {runs.map((run) => (
            <RunCard key={run.id} run={run} href={runHref(run.id)} />
          ))}
        </ul>
      )}
    </PagedList>
  );
}

function RefreshButton() {
  const queryClient = useQueryClient();
  const queryKey = testingKeys.runs();
  const isReading = useIsFetching({ queryKey }) > 0;

  return (
    <Button
      variant="outline"
      size="sm"
      onClick={() => void queryClient.invalidateQueries({ queryKey })}
    >
      <RefreshCw className={cn("w-4 h-4 mr-2", isReading && "animate-spin")} />
      Refresh
    </Button>
  );
}

function RunCard({ run, href }: { run: ListedTestRun; href: string }) {
  const router = useRouter();
  const reason = listedReason(run);

  return (
    <li
      className="cursor-pointer space-y-2 rounded-lg border border-border bg-muted p-4 text-sm transition-colors hover:border-primary/50"
      // For the mouse. The keyboard has the link.
      onClick={(event) => {
        if (!(event.target as Element).closest("a, button")) router.push(href);
      }}
    >
      <div className="flex flex-wrap items-center gap-2">
        <Link
          href={href}
          className="min-w-0 break-words text-base font-medium text-foreground underline-offset-4 hover:underline"
        >
          {run.workflow_name}
        </Link>
        <RunStatusBadge
          verdict={runVerdict({ ...run, failed_steps: run.steps.failed })}
        />
        <span className="text-muted-foreground">
          {RUN_TYPE_WORDS[run.run_type]}
        </span>
        {isSimulated(run.execution_mode) && (
          <Badge variant="outline">Simulated</Badge>
        )}
      </div>
      <div className="flex flex-wrap gap-x-6 gap-y-1">
        <span className="text-muted-foreground">
          {formatRunTime(run.start_time)}
        </span>
        <span>{formatRunDuration(run.duration_seconds)}</span>
        <span>{formatStepCount(run.steps)}</span>
        {run.issue_count > 0 && (
          <span>
            {run.issue_count === 1
              ? "1 deficiency"
              : `${run.issue_count} deficiencies`}
          </span>
        )}
      </div>
      {reason && <Explanation key={reason.reason} inRow {...reason} />}
    </li>
  );
}

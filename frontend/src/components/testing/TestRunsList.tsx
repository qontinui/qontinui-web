"use client";

import { useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";

import { Badge } from "@/components/ui/badge";
import {
  Select,
  SelectContent,
  SelectItem,
  SelectTrigger,
  SelectValue,
} from "@/components/ui/select";
import {
  Table,
  TableBody,
  TableCell,
  TableHead,
  TableHeader,
  TableRow,
} from "@/components/ui/table";
import { useAutomations, useTestRuns } from "@/hooks/useTesting";
import type { ListedTestRun, TestRunFilters } from "@/services/testing-service";

import { ExportRunButton } from "./ExportRunButton";
import { PagedList } from "./PagedList";
import { Explanation, listedReason } from "./RunOutcome";
import { RunStatusBadge } from "./RunStatusBadge";
import {
  formatRunDuration,
  formatRunTime,
  formatStepCount,
  isSimulated,
  RUN_STATUS_WORDS,
  RUN_TYPE_WORDS,
  runVerdict,
} from "./utils";

const RUNS_PER_PAGE = 10;

interface TestRunsListProps {
  projectId: string;
  /** The page of a run, in the set of pages that this list belongs to. */
  runHref: (runId: string) => string;
}

/** Every run of a project, newest first. */
export function TestRunsList(props: TestRunsListProps) {
  // Another project starts anew: no row, no filter and no page of the old one.
  return <RunsOfProject key={props.projectId} {...props} />;
}

interface OfferedAutomation {
  value: string;
  name: string;
  /** What the API is asked for. */
  asks: Pick<TestRunFilters, "workflow_id" | "workflow_name">;
}

const NO_FILTER = { automation: "all", type: "all", status: "all" };

function RunsOfProject({ projectId, runHref }: TestRunsListProps) {
  const [filters, setFilters] = useState(NO_FILTER);
  const [page, setPage] = useState(1);

  const automations = useAutomations(projectId);
  const offered = (automations.data ?? []).flatMap<OfferedAutomation>(
    (automation) => {
      const { workflow_id, workflow_name } = automation;
      const name = workflow_name || workflow_id;
      // The API has no filter for the runs that name no automation.
      if (!name) return [];
      return workflow_id
        ? [{ value: `id:${workflow_id}`, name, asks: { workflow_id } }]
        : [{ value: `name:${name}`, name, asks: { workflow_name: name } }];
    }
  );

  const read = useTestRuns({
    project_id: projectId,
    ...offered.find(({ value }) => value === filters.automation)?.asks,
    ...(filters.type !== "all" && {
      run_type: filters.type as TestRunFilters["run_type"],
    }),
    ...(filters.status !== "all" && {
      status: filters.status as TestRunFilters["status"],
    }),
    page,
    page_size: RUNS_PER_PAGE,
  });

  const choose = (changed: Partial<typeof NO_FILTER>) => {
    setFilters({ ...filters, ...changed });
    setPage(1);
  };

  return (
    <PagedList
      title="Runs"
      what="the runs"
      read={read}
      page={page}
      onPageChange={setPage}
      isFiltered={Object.values(filters).some((value) => value !== "all")}
      onClear={() => choose(NO_FILTER)}
      nothingFits="No run fits these filters."
      nothing="No automation has run in this project yet."
      filters={
        <div className="flex flex-wrap gap-3">
          <Filter
            name="Automation"
            all="All automations"
            value={filters.automation}
            onChange={(automation) => choose({ automation })}
            options={offered.map(({ value, name }) => [value, name])}
            note={
              automations.data
                ? undefined
                : automations.failure
                  ? "Couldn't load the automations."
                  : "Loading…"
            }
          />
          <Filter
            name="Type"
            all="All types"
            value={filters.type}
            onChange={(type) => choose({ type })}
            options={Object.entries(RUN_TYPE_WORDS)}
          />
          <Filter
            name="Status"
            all="All statuses"
            value={filters.status}
            onChange={(status) => choose({ status })}
            options={Object.entries(RUN_STATUS_WORDS)}
          />
        </div>
      }
    >
      {(runs) => (
        <Table>
          <TableHeader>
            <TableRow className="border-border-subtle/50">
              <TableHead>Status</TableHead>
              <TableHead>Automation</TableHead>
              <TableHead>Started</TableHead>
              <TableHead>Duration</TableHead>
              <TableHead className="w-1/2">Steps</TableHead>
              <TableHead>
                <span className="sr-only">Export</span>
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {runs.map((run) => (
              <RunRow key={run.id} run={run} href={runHref(run.id)} />
            ))}
          </TableBody>
        </Table>
      )}
    </PagedList>
  );
}

interface FilterProps {
  name: string;
  /** The choice that filters nothing. */
  all: string;
  value: string;
  onChange: (value: string) => void;
  options: [value: string, text: string][];
  /** Why there are no options. */
  note?: string;
}

function Filter({ name, all, value, onChange, options, note }: FilterProps) {
  return (
    <Select value={value} onValueChange={onChange}>
      <SelectTrigger
        aria-label={name}
        className="w-[220px] bg-surface-canvas/50 border-border-default"
      >
        <SelectValue />
      </SelectTrigger>
      <SelectContent className="max-w-[min(40rem,90vw)]">
        <SelectItem value="all">{all}</SelectItem>
        {options.map(([option, text]) => (
          <SelectItem key={option} value={option}>
            {text}
          </SelectItem>
        ))}
        {note && (
          <SelectItem value="note" disabled>
            {note}
          </SelectItem>
        )}
      </SelectContent>
    </Select>
  );
}

function RunRow({ run, href }: { run: ListedTestRun; href: string }) {
  const router = useRouter();
  const reason = listedReason(run);
  const started = formatRunTime(run.start_time);

  return (
    <TableRow
      className="border-border-subtle/50 hover:bg-surface-raised/30 cursor-pointer align-top"
      // For the mouse. The keyboard has the link.
      onClick={(event) => {
        if (!(event.target as Element).closest("a, button")) router.push(href);
      }}
    >
      <TableCell>
        <RunStatusBadge
          verdict={runVerdict({ ...run, failed_steps: run.steps.failed })}
        />
      </TableCell>
      <TableCell className="min-w-48 max-w-96 whitespace-normal break-words">
        <Link
          href={href}
          className="font-medium underline-offset-4 hover:underline"
        >
          {run.workflow_name}
        </Link>
        <div className="mt-1 flex flex-wrap items-center gap-2 text-sm text-text-muted">
          <span>{RUN_TYPE_WORDS[run.run_type]}</span>
          {isSimulated(run.execution_mode) && (
            <Badge variant="outline">Simulated</Badge>
          )}
        </div>
      </TableCell>
      <TableCell className="text-sm text-text-muted">{started}</TableCell>
      <TableCell className="text-sm">
        {formatRunDuration(run.duration_seconds)}
      </TableCell>
      <TableCell className="whitespace-normal text-sm">
        <div className="flex flex-wrap gap-x-4">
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
      </TableCell>
      <TableCell className="text-right">
        <ExportRunButton
          runId={run.id}
          runLabel={`${run.workflow_name}, ${started}`}
        />
      </TableCell>
    </TableRow>
  );
}

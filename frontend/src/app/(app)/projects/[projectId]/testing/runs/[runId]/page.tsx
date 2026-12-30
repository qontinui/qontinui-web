"use client";

export const dynamic = "force-dynamic";

import { useRef, type Ref } from "react";
import { useParams } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { ExportRunButton } from "@/components/testing/ExportRunButton";
import { RunLoadFailure } from "@/components/testing/RunLoadFailure";
import {
  useTestRunDeficiencies,
  useTestRunOverview,
  useTestRunSteps,
} from "@/hooks/useTesting";
import type { QueryRead } from "@/hooks/use-query-read";
import type {
  Deficiency,
  TestRunOverview,
  TestRunSteps,
} from "@/services/testing-service";
import { RunSummaryCard } from "./_components/RunSummaryCard";
import { TimelineTab } from "./_components/TimelineTab";
import { CoverageTab } from "./_components/CoverageTab";
import { DeficienciesTab } from "./_components/DeficienciesTab";

/**
 * Not inside `RequireProject`: the run says which project it belongs to, and
 * the gate would hide why a run cannot be read.
 */
export default function TestRunDetailPage() {
  const { projectId, runId } = useParams<{
    projectId: string;
    runId: string;
  }>();

  const run = useTestRunOverview(runId);
  const steps = useTestRunSteps(runId);
  const deficiencies = useTestRunDeficiencies(runId);
  const nameRef = useRef<HTMLDivElement>(null);

  // What keeps the run from being read mostly keeps its lists as well, so one
  // press reads again whatever is missing.
  const retry = () => {
    for (const read of [run, steps, deficiencies]) {
      if (read.failure) read.retry();
    }
  };

  return (
    <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
      <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
        <h1 className="text-lg font-semibold text-foreground">
          Test Run Details
        </h1>
        {run.data && <ExportRunButton runId={runId} />}
      </header>

      <main className="flex-1 overflow-y-auto p-6">
        <div className="space-y-6">
          {run.isLoading && (
            <p
              role="status"
              className="py-12 text-center text-lg text-muted-foreground"
            >
              Loading…
            </p>
          )}
          <RunLoadFailure
            what="this run"
            runIds={[runId]}
            runsHref={`/projects/${projectId}/testing/runs`}
            read={{ ...run, retry }}
            focusAfterwards={nameRef}
          />
          {run.data && (
            <RunDetails
              run={run.data}
              steps={steps}
              deficiencies={deficiencies}
              nameRef={nameRef}
            />
          )}
        </div>
      </main>
    </div>
  );
}

interface RunDetailsProps {
  run: TestRunOverview;
  steps: QueryRead<TestRunSteps>;
  deficiencies: QueryRead<Deficiency[]>;
  nameRef: Ref<HTMLDivElement>;
}

function RunDetails({ run, steps, deficiencies, nameRef }: RunDetailsProps) {
  return (
    <>
      <RunSummaryCard
        run={run}
        steps={steps.data?.transitions}
        nameRef={nameRef}
      />

      <Tabs defaultValue="timeline" className="w-full">
        <TabsList>
          <TabsTrigger value="timeline">Step Timeline</TabsTrigger>
          <TabsTrigger value="coverage">Coverage</TabsTrigger>
          <TabsTrigger value="deficiencies">
            Deficiencies ({run.deficiencies_found})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="timeline">
          <TimelineTab steps={steps} />
        </TabsContent>

        <TabsContent value="coverage">
          <CoverageTab run={run} steps={steps} />
        </TabsContent>

        <TabsContent value="deficiencies">
          <DeficienciesTab deficiencies={deficiencies} />
        </TabsContent>
      </Tabs>
    </>
  );
}

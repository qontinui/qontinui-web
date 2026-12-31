"use client";

export const dynamic = "force-dynamic";

import { useRef, type Ref } from "react";
import { useParams } from "next/navigation";
import { Tabs, TabsContent, TabsList, TabsTrigger } from "@/components/ui/tabs";
import { RunLoadFailure } from "@/components/testing/RunLoadFailure";
import { RunPageHeader } from "@/components/testing/RunPageHeader";
import { useTestRun } from "@/hooks/useTesting";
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

/** The grey of a tab that is not chosen has 4.0:1 on the bar of the tabs. */
const TAB = "dark:text-text-secondary";

/**
 * Not inside `RequireProject`: the run says which project it belongs to, and
 * the gate would hide why a run cannot be read.
 */
export default function TestRunDetailPage() {
  const { projectId, runId } = useParams<{
    projectId: string;
    runId: string;
  }>();

  const { run, steps, deficiencies } = useTestRun(runId);
  const nameRef = useRef<HTMLDivElement>(null);
  const runsHref = `/projects/${projectId}/testing/runs`;

  return (
    <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
      <RunPageHeader runId={runId} run={run.data} runsHref={runsHref} />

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
            runsHref={runsHref}
            read={run}
            focusAfterwards={nameRef}
          />
          {run.data && (
            <RunDetails
              run={run.data}
              readAt={run.readAt}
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
  readAt: number | null;
  steps: QueryRead<TestRunSteps>;
  deficiencies: QueryRead<Deficiency[]>;
  nameRef: Ref<HTMLDivElement>;
}

function RunDetails({
  run,
  readAt,
  steps,
  deficiencies,
  nameRef,
}: RunDetailsProps) {
  return (
    <>
      <RunSummaryCard
        run={run}
        readAt={readAt}
        steps={steps.data?.transitions}
        nameRef={nameRef}
      />

      <Tabs defaultValue="steps" className="w-full">
        <TabsList>
          <TabsTrigger value="steps" className={TAB}>
            Steps
          </TabsTrigger>
          <TabsTrigger value="states" className={TAB}>
            States
          </TabsTrigger>
          <TabsTrigger value="deficiencies" className={TAB}>
            Deficiencies ({run.deficiencies_found})
          </TabsTrigger>
        </TabsList>

        <TabsContent value="steps">
          <TimelineTab steps={steps} />
        </TabsContent>

        <TabsContent value="states">
          <CoverageTab run={run} steps={steps} />
        </TabsContent>

        <TabsContent value="deficiencies">
          <DeficienciesTab deficiencies={deficiencies} />
        </TabsContent>
      </Tabs>
    </>
  );
}

"use client";

export const dynamic = "force-dynamic";

import { useParams } from "next/navigation";
import { TestRunDetails } from "@/components/testing/TestRunDetails";
import { RunPageHeader } from "@/components/testing/RunPageHeader";
import { useTestRunOverview } from "@/hooks/useTesting";

/**
 * Not inside `RequireProject`: the run says which project it belongs to, and
 * the gate would hide why a run cannot be read.
 */
export default function TestRunDetailPage() {
  const params = useParams();
  const runId = params.id as string;

  const { data: run } = useTestRunOverview(runId);

  return (
    <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
      <RunPageHeader
        runId={runId}
        run={run}
        // Without a project in its address the list shows no run.
        runsHref={
          run
            ? `/testing/runs?project=${encodeURIComponent(run.project_id)}`
            : "/testing/runs"
        }
      />

      <main className="flex-1 overflow-y-auto p-6">
        <TestRunDetails runId={runId} />
      </main>
    </div>
  );
}

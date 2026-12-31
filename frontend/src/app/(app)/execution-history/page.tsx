"use client";

export const dynamic = "force-dynamic";

import { useCallback, useRef, Suspense } from "react";
import { useSearchParams } from "next/navigation";
import { useActiveProjectId } from "@/hooks/use-active-project-id";
import { useFocusOnChange } from "@/hooks/use-focus-on-change";
import { RequireProject } from "@/components/require-project";
import { ExecutionHistoryView } from "@/components/execution/ExecutionHistoryView";
import { RunChoice } from "@/components/execution/RunChoice";
import { CHOOSE_PROJECT } from "@/components/testing/utils";
import { Card, CardContent, CardHeader, CardTitle } from "@/components/ui/card";
import { History, Play } from "lucide-react";

function changeAddress(name: "workflow" | "runId", value: string | null) {
  const url = new URL(window.location.href);
  if (value) url.searchParams.set(name, value);
  else url.searchParams.delete(name);
  window.history.replaceState({}, "", url.toString());
}

function ExecutionHistoryPageContent() {
  const searchParams = useSearchParams();

  const projectId = useActiveProjectId();
  // The address alone holds the choice. When another project is chosen, both
  // leave the address and so the page.
  const selectedRunId = searchParams.get("runId");
  const selectedWorkflow = searchParams.get("workflow");
  const selectWorkflow = useCallback(
    (workflow: string) => changeAddress("workflow", workflow),
    []
  );

  const headingRef = useRef<HTMLHeadingElement>(null);
  const choiceRef = useRef<HTMLDivElement>(null);
  const choiceTitleRef = useRef<HTMLDivElement>(null);
  useFocusOnChange(selectedRunId ?? "", () =>
    selectedRunId
      ? headingRef.current
      : // The runs, or the workflows while none is chosen.
        (Array.from(
          choiceRef.current?.querySelectorAll<HTMLElement>("[role=combobox]") ??
            []
        ).at(-1) ?? choiceTitleRef.current)
  );

  return (
    <RequireProject pageName="Execution History">
      <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden text-white">
        <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
          <div className="flex items-center gap-3">
            <History className="w-5 h-5 text-[#F59E0B]" />
            <h1 className="text-lg font-semibold text-foreground">
              Execution History
            </h1>
          </div>
        </header>

        <main className="flex-1 overflow-y-auto p-6 max-w-7xl mx-auto w-full">
          {selectedRunId ? (
            <ExecutionHistoryView
              key={selectedRunId}
              runId={selectedRunId}
              onBack={() => changeAddress("runId", null)}
              showBackButton={true}
              headingRef={headingRef}
            />
          ) : (
            <div className="space-y-6">
              {/* Workflow and Run Selection */}
              <Card ref={choiceRef} className="bg-muted border-border">
                <CardHeader>
                  <CardTitle
                    ref={choiceTitleRef}
                    className="text-lg text-white flex items-center gap-2"
                  >
                    <Play className="w-5 h-5" />
                    Select Execution Run
                  </CardTitle>
                </CardHeader>
                <CardContent>
                  {projectId === null ? (
                    <p>{CHOOSE_PROJECT}</p>
                  ) : (
                    <RunChoice
                      key={projectId}
                      projectId={projectId}
                      selectedWorkflow={selectedWorkflow}
                      onWorkflowChange={selectWorkflow}
                      onRunChange={(runId) => changeAddress("runId", runId)}
                    />
                  )}

                  <p className="text-sm text-muted-foreground mt-4">
                    Select a workflow and execution run to view its tree event
                    history.
                  </p>
                </CardContent>
              </Card>

              {/* Info Card */}
              <Card className="bg-muted border-border">
                <CardContent className="py-12">
                  <div className="text-center">
                    <History className="w-16 h-16 mx-auto mb-4 text-muted-foreground" />
                    <h3 className="text-xl font-medium text-muted-foreground mb-2">
                      Execution Tree Events
                    </h3>
                    <p className="text-sm text-muted-foreground max-w-md mx-auto">
                      View detailed tree events for any execution run. This
                      shows the hierarchical structure of workflows, actions,
                      and transitions with timing, status, and metadata
                      information.
                    </p>
                  </div>
                </CardContent>
              </Card>
            </div>
          )}
        </main>
      </div>
    </RequireProject>
  );
}

export default function ExecutionHistoryPage() {
  return (
    <Suspense fallback={null}>
      <ExecutionHistoryPageContent />
    </Suspense>
  );
}

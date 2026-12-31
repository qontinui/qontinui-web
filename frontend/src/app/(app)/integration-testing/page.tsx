"use client";

export const dynamic = "force-dynamic";

import { IntegrationTestResults } from "@/components/testing/IntegrationTestResults";
import { IntegrationTestControlPanel } from "@/components/testing/IntegrationTestControlPanel";
import { IntegrationTestRunsList } from "@/components/testing/IntegrationTestRunsList";
import { OpenedRunFailure } from "@/components/testing/OpenedRunFailure";
import { CHOOSE_PROJECT } from "@/components/testing/utils";
import { VisualPlayback } from "@/components/testing/VisualPlayback";
import { RequireProject } from "@/components/require-project";
import { useActiveProjectId } from "@/hooks/use-active-project-id";
import { useIntegrationTestRuns } from "./_hooks/useIntegrationTestRuns";
import { useNameMap } from "./_hooks/useNameMap";
import { PageHeader } from "./_components/PageHeader";
import { ErrorBanner } from "./_components/ErrorBanner";
import { ApiOfflineBanner } from "./_components/ApiOfflineBanner";
import { EmptyState } from "./_components/EmptyState";

export default function IntegrationTestingPage() {
  const projectId = useActiveProjectId();
  // A test that was just run, and the choices for the next one, belong to one
  // project.
  return <IntegrationTesting key={projectId ?? ""} />;
}

function IntegrationTesting() {
  const {
    activeProjectId,
    projectLoading,
    workflows,
    states,
    selectedWorkflowId,
    setSelectedWorkflowId,
    initialStatesOverride,
    setInitialStatesOverride,
    opened,
    runningTest,
    error,
    apiHealthy,
    runIntegrationTest,
    runRefusal,
    goBackToList,
    dismissError,
  } = useIntegrationTestRuns();

  const nameMap = useNameMap();
  const { selectedRun, viewMode, toggleViewMode } = opened;

  return (
    <RequireProject pageName="Integration Testing">
      <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
        <PageHeader
          viewMode={viewMode}
          selectedRun={selectedRun}
          apiHealthy={apiHealthy}
          onGoBack={goBackToList}
          onToggleViewMode={toggleViewMode}
        />

        <main className="flex-1 overflow-y-auto p-6">
          {error && <ErrorBanner error={error} onDismiss={dismissError} />}

          {apiHealthy === false && viewMode === "list" && <ApiOfflineBanner />}

          <OpenedRunFailure opened={opened} />

          {opened.isOpening && (
            <p role="status" className="py-12 text-center text-text-muted">
              Loading…
            </p>
          )}

          {viewMode === "list" && !opened.isOpening && (
            <div className="grid grid-cols-1 lg:grid-cols-[350px_1fr] gap-6">
              <div className="space-y-6">
                <IntegrationTestControlPanel
                  workflows={workflows}
                  states={states}
                  selectedWorkflowId={selectedWorkflowId}
                  onWorkflowSelect={setSelectedWorkflowId}
                  initialStatesOverride={initialStatesOverride}
                  onInitialStatesChange={setInitialStatesOverride}
                  isRunning={runningTest}
                  onRunTest={runIntegrationTest}
                  runRefusal={runRefusal}
                  apiHealthy={apiHealthy}
                  isLoading={projectLoading && workflows.length === 0}
                />
              </div>

              <div>
                {activeProjectId === null ? (
                  <p>{CHOOSE_PROJECT}</p>
                ) : (
                  <IntegrationTestRunsList
                    headingRef={opened.listHeadingRef}
                    projectId={activeProjectId}
                    runHref={(run) =>
                      `/integration-testing?${new URLSearchParams({ project: activeProjectId, run })}`
                    }
                    nothing={<EmptyState />}
                  />
                )}
              </div>
            </div>
          )}

          {viewMode === "detail" && selectedRun && (
            <IntegrationTestResults
              run={selectedRun}
              headingRef={opened.resultHeadingRef}
              showPlaybackToggle={true}
              onToggleVisualMode={toggleViewMode}
              nameMap={nameMap}
            />
          )}

          {viewMode === "visual" && selectedRun && (
            <VisualPlayback
              run={selectedRun}
              headingRef={opened.resultHeadingRef}
              onToggleVisualMode={toggleViewMode}
              nameMap={nameMap}
            />
          )}
        </main>
      </div>
    </RequireProject>
  );
}

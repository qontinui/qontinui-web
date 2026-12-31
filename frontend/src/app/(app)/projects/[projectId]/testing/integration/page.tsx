"use client";

export const dynamic = "force-dynamic";

import { useEffect, useState } from "react";
import { useParams, useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { Button } from "@/components/ui/button";
import { Card, CardContent } from "@/components/ui/card";
import { Badge } from "@/components/ui/badge";
import { IntegrationTestResults } from "@/components/testing/IntegrationTestResults";
import { IntegrationTestRunsList } from "@/components/testing/IntegrationTestRunsList";
import { OpenedRunFailure } from "@/components/testing/OpenedRunFailure";
import { VisualPlayback } from "@/components/testing/VisualPlayback";
import { useOpenedIntegrationTest } from "@/components/testing/_hooks/useOpenedIntegrationTest";
import { testingKeys } from "@/hooks/useTesting";
import { useIntegrationTestingService } from "@/services/integration-testing";
import { useNewWorkRefusal } from "@/contexts/active-runner-context";
import {
  ArrowLeft,
  Play,
  Loader2,
  CheckCircle2,
  Eye,
  FileText,
  AlertCircle,
  Activity,
} from "lucide-react";
import type { WorkflowConfig } from "@/types/integration-testing";

export default function IntegrationTestPage() {
  const integrationTestingService = useIntegrationTestingService();
  // Running an integration test is NEW work.
  const newWorkRefusal = useNewWorkRefusal();
  const params = useParams();
  const projectId = params.projectId as string;

  const router = useRouter();
  const queryClient = useQueryClient();
  const opened = useOpenedIntegrationTest();
  const { selectedRun, viewMode, toggleViewMode } = opened;

  const [runningTest, setRunningTest] = useState(false);
  const [error, setError] = useState<string | null>(null);
  const [apiHealthy, setApiHealthy] = useState<boolean | null>(null);

  useEffect(() => {
    const checkHealth = async () => {
      const healthy = await integrationTestingService.checkApiHealth();
      setApiHealthy(healthy);
    };
    checkHealth();
  }, [integrationTestingService]);

  const runIntegrationTest = async () => {
    if (!projectId) return;
    if (newWorkRefusal !== null) {
      setError(newWorkRefusal);
      return;
    }

    const mockWorkflowConfig: WorkflowConfig = {
      workflow_id: "placeholder",
      workflow_name: "Integration Test",
      states: [],
      transitions: [],
    };

    try {
      setRunningTest(true);
      setError(null);
      const result = await integrationTestingService.runIntegrationTest(
        projectId,
        mockWorkflowConfig,
        {
          include_historical_stats: true,
          record_screenshots: true,
        }
      );
      opened.showResult(result);
      void queryClient.invalidateQueries({ queryKey: testingKeys.runs() });
    } catch (err) {
      console.error("Failed to run integration test:", err);
      setError(
        err instanceof Error ? err.message : "Failed to run integration test"
      );
    } finally {
      setRunningTest(false);
    }
  };

  const goBackToRuns = () => {
    opened.closeResult();
    if (opened.runId !== null) {
      router.push(`/projects/${projectId}/testing/integration`);
    }
  };

  return (
    <div className="h-[calc(100vh-44px)] flex flex-col bg-background overflow-hidden">
      <header className="flex items-center justify-between px-6 py-3 border-b border-border shrink-0">
        <div className="flex items-center gap-3">
          {selectedRun && (
            <Button variant="ghost" size="sm" onClick={goBackToRuns}>
              <ArrowLeft className="w-4 h-4 mr-2" />
              Back to the runs
            </Button>
          )}
          <h1 className="text-lg font-semibold text-foreground">
            Integration Testing
          </h1>
          <Badge className="bg-blue-500/20 text-blue-400 border-blue-500/30">
            Mock Mode
          </Badge>
        </div>
        <div className="flex items-center gap-3">
          {apiHealthy !== null && (
            <Badge
              className={
                apiHealthy
                  ? "bg-green-500/20 text-green-400 border-green-500/30"
                  : "bg-red-500/20 text-red-400 border-red-500/30"
              }
            >
              {apiHealthy ? (
                <>
                  <CheckCircle2 className="w-3 h-3 mr-1" />
                  API Connected
                </>
              ) : (
                <>
                  <AlertCircle className="w-3 h-3 mr-1" />
                  API Offline
                </>
              )}
            </Badge>
          )}

          {selectedRun && (
            <Button variant="outline" size="sm" onClick={toggleViewMode}>
              {viewMode === "visual" ? (
                <>
                  <FileText className="w-4 h-4 mr-2" />
                  Details View
                </>
              ) : (
                <>
                  <Eye className="w-4 h-4 mr-2" />
                  Visual View
                </>
              )}
            </Button>
          )}

          {newWorkRefusal && (
            <span
              className="max-w-[20rem] truncate text-xs text-muted-foreground"
              title={newWorkRefusal}
              data-testid="integration-run-refusal"
            >
              {newWorkRefusal}
            </span>
          )}
          <Button
            onClick={runIntegrationTest}
            disabled={runningTest || !apiHealthy || newWorkRefusal !== null}
            title={newWorkRefusal ?? undefined}
            size="sm"
          >
            {runningTest ? (
              <>
                <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                Running...
              </>
            ) : (
              <>
                <Play className="w-4 h-4 mr-2" />
                Run Test
              </>
            )}
          </Button>
        </div>
      </header>

      <main className="flex-1 overflow-y-auto p-6">
        {error && (
          <Card className="bg-red-500/10 border-red-500/30 mb-6">
            <CardContent className="py-4">
              <div className="flex items-center gap-2 text-red-400">
                <AlertCircle className="w-5 h-5" />
                <span>{error}</span>
                <Button
                  variant="ghost"
                  size="sm"
                  onClick={() => setError(null)}
                  className="ml-auto text-red-400 hover:text-red-300"
                >
                  Dismiss
                </Button>
              </div>
            </CardContent>
          </Card>
        )}

        {apiHealthy === false && viewMode === "list" && (
          <Card className="bg-yellow-500/10 border-yellow-500/30 mb-6">
            <CardContent className="py-4">
              <div className="flex items-center gap-2 text-yellow-400">
                <AlertCircle className="w-5 h-5" />
                <span>
                  The selected runner is not reachable. Start the runner to run
                  integration tests.
                </span>
              </div>
            </CardContent>
          </Card>
        )}

        <OpenedRunFailure opened={opened} />

        {opened.isOpening && (
          <p role="status" className="py-12 text-center text-text-muted">
            Loading…
          </p>
        )}

        {viewMode === "list" && !opened.isOpening && (
          <>
            <div className="mb-6">
              <p className="text-sm text-muted-foreground">
                Run workflows in mock mode using simulated data. No live GUI
                required.
              </p>
            </div>

            <IntegrationTestRunsList
              headingRef={opened.listHeadingRef}
              projectId={projectId}
              runHref={(run) =>
                `/projects/${projectId}/testing/integration?${new URLSearchParams({ run })}`
              }
              nothing={
                <EmptyState
                  onRunTest={runIntegrationTest}
                  runningTest={runningTest}
                  apiHealthy={apiHealthy}
                  runRefusal={newWorkRefusal}
                />
              }
            />
          </>
        )}

        {viewMode === "detail" && selectedRun && (
          <IntegrationTestResults
            run={selectedRun}
            headingRef={opened.resultHeadingRef}
            showPlaybackToggle={true}
            onToggleVisualMode={toggleViewMode}
          />
        )}

        {viewMode === "visual" && selectedRun && (
          <VisualPlayback
            run={selectedRun}
            headingRef={opened.resultHeadingRef}
            onToggleVisualMode={toggleViewMode}
          />
        )}
      </main>
    </div>
  );
}

interface EmptyStateProps {
  onRunTest: () => void;
  runningTest: boolean;
  apiHealthy: boolean | null;
  runRefusal: string | null;
}

function EmptyState({
  onRunTest,
  runningTest,
  apiHealthy,
  runRefusal,
}: EmptyStateProps) {
  return (
    <div className="py-12 text-center">
      <Activity className="w-16 h-16 mx-auto mb-4 text-muted-foreground" />
      <h3 className="text-xl font-medium text-foreground mb-2">
        No Integration Tests Yet
      </h3>
      <p className="text-muted-foreground mb-6 max-w-md mx-auto">
        Run your first integration test to validate workflow behavior using
        simulated execution data. Tests run in mock mode without needing a live
        GUI.
      </p>
      <Button
        onClick={onRunTest}
        disabled={runningTest || !apiHealthy || runRefusal !== null}
        title={runRefusal ?? undefined}
      >
        {runningTest ? (
          <>
            <Loader2 className="w-4 h-4 mr-2 animate-spin" />
            Running...
          </>
        ) : (
          <>
            <Play className="w-4 h-4 mr-2" />
            Run First Test
          </>
        )}
      </Button>
      {runRefusal && (
        <p className="mt-2 text-xs text-muted-foreground">{runRefusal}</p>
      )}
    </div>
  );
}

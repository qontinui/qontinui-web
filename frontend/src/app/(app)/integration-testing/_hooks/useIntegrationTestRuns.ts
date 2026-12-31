import { useEffect, useState, useCallback } from "react";
import { useRouter } from "next/navigation";
import { useQueryClient } from "@tanstack/react-query";
import { useOpenedIntegrationTest } from "@/components/testing/_hooks/useOpenedIntegrationTest";
import { useActiveProjectId, withProject } from "@/hooks/use-active-project-id";
import { testingKeys } from "@/hooks/useTesting";
import { createLogger } from "@/lib/logger";

const log = createLogger("IntegrationTestRuns");
import { useProject } from "@/hooks/automation/useProject";
import { useWorkflows } from "@/hooks/automation/useWorkflows";
import { useAutomationStore } from "@/stores/automation";
import { useProjectLoader } from "@/hooks/use-project-loader";
import { useIntegrationTestingService } from "@/services/integration-testing";
import { useNewWorkRefusal } from "@/contexts/active-runner-context";
import type { WorkflowConfig } from "@/types/integration-testing";

export function useIntegrationTestRuns() {
  const integrationTestingService = useIntegrationTestingService();
  // Running an integration test is NEW work.
  const newWorkRefusal = useNewWorkRefusal();
  const router = useRouter();
  const queryClient = useQueryClient();
  const activeProjectId = useActiveProjectId();
  const opened = useOpenedIntegrationTest();
  const { projectId } = useProject();
  const { workflows } = useWorkflows();
  const states = useAutomationStore((s) => s.states);

  const { isLoading: projectLoading, error: projectError } = useProjectLoader();
  // The workflows are those of the loaded project. While it is not the one that
  // the page shows, a test would run on the wrong one.
  const projectRefusal =
    projectId === activeProjectId
      ? null
      : projectError === null
        ? "The project is still loading."
        : "No test can run, because this project could not be loaded. Reload the page to try again.";
  const runRefusal = newWorkRefusal ?? projectRefusal;

  const [selectedWorkflowId, setSelectedWorkflowId] = useState<string | null>(
    null
  );
  const [initialStatesOverride, setInitialStatesOverride] = useState<
    string[] | null
  >(null);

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

  useEffect(() => {
    if (workflows.length > 0 && selectedWorkflowId === null) {
      const mainWorkflows = workflows.filter((w) => w.category === "Main");
      const firstWorkflow = mainWorkflows[0];
      if (firstWorkflow) {
        setSelectedWorkflowId(firstWorkflow.id);
      }
    }
  }, [workflows, selectedWorkflowId]);

  const buildWorkflowConfig = useCallback((): WorkflowConfig | null => {
    const workflow = workflows.find((w) => w.id === selectedWorkflowId);
    if (!workflow) return null;

    const effectiveInitialStates =
      initialStatesOverride ?? workflow.initialStateIds ?? [];

    const stateConfigs = states.map((s) => ({
      id: s.id,
      name: s.name,
      patterns: s.stateImages?.map((img) => img.id) ?? [],
      is_initial: effectiveInitialStates.includes(s.id),
    }));

    const transitions = useAutomationStore.getState().transitions;
    const transitionConfigs = transitions
      .filter((t) => t.type === "OutgoingTransition")
      .map((t) => {
        const outgoing = t as {
          id: string;
          fromState: string;
          activateStates: string[];
          deactivateStates: string[];
          workflows: string[];
        };
        return {
          id: outgoing.id,
          name: outgoing.id,
          from_state_id: outgoing.fromState,
          to_state_id: outgoing.activateStates[0] ?? "",
          actions:
            outgoing.workflows?.map((wfId) => ({
              id: wfId,
              type: "workflow",
            })) ?? [],
        };
      });

    return {
      workflow_id: workflow.id,
      workflow_name: workflow.name,
      states: stateConfigs,
      transitions: transitionConfigs,
      initial_state_ids: effectiveInitialStates,
    };
  }, [selectedWorkflowId, workflows, states, initialStatesOverride]);

  const runIntegrationTest = async () => {
    if (!projectId) {
      setError("No project selected. Please select a project first.");
      return;
    }

    if (apiHealthy === null) {
      setError("Still checking API connection. Please wait...");
      return;
    }

    if (apiHealthy === false) {
      setError("Runner is offline. Please start the runner.");
      return;
    }

    if (runRefusal !== null) {
      setError(runRefusal);
      return;
    }

    const workflowConfig = buildWorkflowConfig();
    if (!workflowConfig) {
      setError("No workflow selected. Please select a workflow first.");
      return;
    }

    try {
      setRunningTest(true);
      setError(null);
      log.debug("Running integration test with config:", workflowConfig);
      const result = await integrationTestingService.runIntegrationTest(
        projectId,
        workflowConfig,
        {
          include_historical_stats: true,
          record_screenshots: true,
        }
      );
      log.debug("Integration test result:", result);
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

  const goBackToList = () => {
    opened.closeResult();
    if (opened.runId !== null) {
      router.push(withProject("/integration-testing", activeProjectId));
    }
  };

  const dismissError = () => setError(null);

  return {
    /** The project whose runs are listed. */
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
    /** Why no test may start right now (null = allowed). */
    runRefusal,
    goBackToList,
    dismissError,
  };
}

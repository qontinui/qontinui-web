"use client";

import { useState, useCallback, useEffect, useRef } from "react";
import { useUIComponent } from "@qontinui/ui-bridge/react";
import { useWorkflowBuilder } from "@/components/workflow-builder/WorkflowBuilderContext";
import { StepConfigPanel } from "@/components/workflow-builder/StepConfigPanel";
import { SettingsPanel } from "@/components/workflow-builder/SettingsPanel";
import { FlowControlPanel } from "@/components/workflow-builder/FlowControlPanel";
import { ConstraintsPanel } from "@/components/workflow-builder/constraints";
import { ExecutionStatusPanel } from "@/components/workflow-builder/ExecutionStatusPanel";
import { StageSelector } from "@/components/workflow-builder/StageSelector";
import { overriddenPhases, phaseLabel } from "@/components/workflow-builder/phaseOverrides";
import { AddStateStepsModal } from "@/components/workflow-builder/AddStateStepsModal";
import { CurlImportDialog } from "@/components/workflow-builder/CurlImportDialog";
import { GenerateFromStatesModal } from "@/components/workflow-builder/GenerateFromStatesModal";
import { Button } from "@/components/ui/button";
import { generateStepId, type UnifiedStep, type WorkflowPhase } from "@/types/unified-workflow";
import { useRunnerHealth } from "@/lib/runner/hooks/misc-hooks";
import {
  RunnerApiError,
  runnerRequest,
  useRunnerTarget,
  type RunningTaskRunsResponse,
} from "@/lib/runner-api";
import { PhaseStepRenderer } from "./PhaseStepRenderer";
import { DispatchWorkflowButton } from "@/components/server-runners/DispatchWorkflowButton";
import { RunOnRunnerButton } from "@/components/runners";
import {
  Play,
  Download,
  Upload,
  Square,
  Save,
  Layers,
  Settings2,
  ShieldCheck,
  Terminal,
  GitBranch,
  CalendarClock,
} from "lucide-react";
import { toast } from "sonner";
import { useRouter } from "next/navigation";

export function WorkflowEditor({
  onRun,
  runRefusal = null,
  pendingInsertStep,
  onInsertConsumed,
}: {
  onRun: () => void;
  /** Coord's reason no workflow run may start right now (null = allowed). */
  runRefusal?: string | null;
  pendingInsertStep?: Partial<UnifiedStep> | null;
  onInsertConsumed?: () => void;
}) {
  const { state, addStep, saveWorkflow, exportWorkflow, importWorkflow, setWorkflow, updateWorkflow, hasUnsavedChanges, getActiveSteps } =
    useWorkflowBuilder();
  const overridden = overriddenPhases(state.workflow.modelOverrides);
  const router = useRouter();
  const runnerTarget = useRunnerTarget();
  // Run is an execution affordance — gate it on runner connectivity. Save /
  // Export / Import / step editors stay enabled regardless of runner state.
  const { data: runnerHealth, isOffline: runnerHealthOffline } =
    useRunnerHealth();
  const runnerIsOffline = runnerHealthOffline || !runnerHealth;
  const [showSettings, setShowSettings] = useState(false);
  const [showConstraints, setShowConstraints] = useState(false);
  const [isStopping, setIsStopping] = useState(false);
  const [showAddStateSteps, setShowAddStateSteps] = useState(false);
  const [showCurlImport, setShowCurlImport] = useState(false);
  const [showGenerateFromStates, setShowGenerateFromStates] = useState(false);
  const fileInputRef = useRef<HTMLInputElement>(null);

  // Handle pending insert step from builder pages
  useEffect(() => {
    if (pendingInsertStep && onInsertConsumed) {
      const phase: WorkflowPhase =
        (pendingInsertStep.phase as WorkflowPhase) || "verification";
      const step = {
        ...pendingInsertStep,
        id: generateStepId(),
        phase,
      } as UnifiedStep;
      addStep(step, phase);
      onInsertConsumed();
    }
  }, [pendingInsertStep, onInsertConsumed, addStep]);

  const handleSave = useCallback(async () => {
    const saved = await saveWorkflow();
    if (saved) {
      toast.success("Workflow saved");
    } else {
      toast.error("Failed to save workflow");
    }
  }, [saveWorkflow]);

  const handleExport = useCallback(async () => {
    try {
      const exportData = await exportWorkflow(state.workflow.id);
      if (!exportData) {
        toast.error("Failed to export workflow");
        return;
      }
      const blob = new Blob([JSON.stringify(exportData, null, 2)], {
        type: "application/json",
      });
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      const fileName = `${state.workflow.name || "workflow"}.json`;
      a.download = fileName;
      document.body.appendChild(a);
      a.click();
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
      toast.success("Workflow exported");
    } catch {
      toast.error("Failed to export workflow");
    }
  }, [exportWorkflow, state.workflow.id, state.workflow.name]);

  const handleImport = useCallback(
    async (event: React.ChangeEvent<HTMLInputElement>) => {
      const file = event.target.files?.[0];
      if (!file) return;

      try {
        const text = await file.text();
        const parsed = JSON.parse(text);

        // Support both raw workflow and export-with-manifest format
        const workflowData = parsed.workflow ?? parsed;

        const result = await importWorkflow(workflowData);
        if (result) {
          setWorkflow(result.workflow);
          toast.success("Workflow imported");
        } else {
          toast.error("Failed to import workflow");
        }
      } catch {
        toast.error("Failed to parse workflow file");
      }

      // Reset file input so the same file can be re-imported
      if (fileInputRef.current) {
        fileInputRef.current.value = "";
      }
    },
    [importWorkflow, setWorkflow],
  );

  // UI Bridge: Component-level actions for AI control
  useUIComponent({
    id: 'workflow-editor',
    name: 'Workflow Editor',
    description: 'Editor for building and managing workflow steps',
    actions: [
      {
        id: 'save',
        label: 'Save Workflow',
        handler: async () => {
          await handleSave();
        },
      },
      {
        id: 'run',
        label: 'Run Workflow',
        handler: async () => {
          if (runnerIsOffline) {
            toast.error("Connect a runner to run this workflow");
            return;
          }
          if (runRefusal !== null) {
            toast.error(runRefusal);
            return;
          }
          if (hasUnsavedChanges) {
            const saved = await saveWorkflow();
            if (!saved) return;
          }
          onRun();
        },
      },
      {
        id: 'add-step',
        label: 'Add Step',
        handler: async () => {
          const step = {
            id: generateStepId(),
            phase: "verification" as const,
            type: "api" as const,
            name: "New Step",
          } as unknown as UnifiedStep;
          addStep(step, "verification");
        },
      },
    ],
  });

  const handleStop = useCallback(async () => {
    setIsStopping(true);
    try {
      const res = await runnerRequest(runnerTarget, "/task-runs/running");
      if (!res.ok) {
        toast.error("Failed to fetch running tasks");
        return;
      }
      const running = (await res.json()) as RunningTaskRunsResponse;
      const matchingRun =
        running.task_runs.find((run) => run.workflow_id === state.workflow.id) ??
        null;

      if (!matchingRun) {
        // `scope` says what the ledger covers, so a miss here is never read
        // as "the runner is idle".
        toast.info("No running task found for this workflow", {
          description: running.scope,
        });
        return;
      }

      const stopRes = await runnerRequest(
        runnerTarget,
        `/task-runs/${matchingRun.id}/stop`,
        { method: "POST" },
      );
      if (stopRes.ok) {
        toast.success("Workflow execution stopped");
      } else {
        toast.error("Failed to stop workflow execution");
      }
    } catch (err) {
      // A typed runner error (e.g. the relay does not carry this route)
      // names what failed; say it rather than a generic failure.
      toast.error(
        err instanceof RunnerApiError
          ? err.message
          : "Failed to stop workflow execution",
      );
    } finally {
      setIsStopping(false);
    }
  }, [state.workflow.id, runnerTarget]);

  return (
    <div className="flex-1 min-w-0 space-y-4">
      <div className="flex items-center justify-between">
        <h2 className="text-lg font-semibold text-text-primary">
          {state.workflow.name || "Untitled Workflow"}
        </h2>
        <div className="flex items-center gap-1">
          <Button
            variant="brand-primary"
            size="sm"
            className="h-8"
            disabled={runnerIsOffline || runRefusal !== null}
            title={
              runnerIsOffline
                ? "Connect a runner to run this workflow"
                : (runRefusal ?? "Run workflow")
            }
            onClick={async () => {
              if (hasUnsavedChanges) {
                const saved = await saveWorkflow();
                if (!saved) {
                  toast.error("Failed to save before running");
                  return;
                }
                toast.success("Workflow saved");
              }
              onRun();
            }}
          >
            <Play className="size-4" />
            Run
          </Button>
          {state.workflow.id && (
            <DispatchWorkflowButton
              workflowId={state.workflow.id}
              workflowName={state.workflow.name}
              className="h-8"
            />
          )}
          {state.workflow.id && (
            <RunOnRunnerButton workflowId={state.workflow.id} />
          )}
          {state.workflow.id && (
            <Button
              variant="ghost"
              size="sm"
              className="h-8"
              onClick={() =>
                router.push(
                  `/workflows/${state.workflow.id}/schedules`
                )
              }
              title="Manage scheduled runs for this workflow"
            >
              <CalendarClock className="size-4" />
            </Button>
          )}
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={handleStop}
            disabled={isStopping}
            title="Stop running workflow"
          >
            <Square className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={handleSave}
            disabled={state.isSaving || !hasUnsavedChanges}
            title="Save workflow"
          >
            <Save className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={handleExport}
            title="Export workflow as JSON"
          >
            <Download className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={() => fileInputRef.current?.click()}
            title="Import workflow from JSON"
          >
            <Upload className="size-4" />
          </Button>
          <input
            ref={fileInputRef}
            type="file"
            accept=".json"
            className="hidden"
            onChange={handleImport}
          />
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={() => setShowGenerateFromStates(true)}
            title="Generate workflow from state machine"
          >
            <GitBranch className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={() => setShowAddStateSteps(true)}
            title="Add steps from state config"
          >
            <Layers className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={() => setShowCurlImport(true)}
            title="Import from curl command"
          >
            <Terminal className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={() => {
              setShowConstraints(!showConstraints);
              if (!showConstraints) setShowSettings(false);
            }}
            title="Constraints"
          >
            <ShieldCheck className="size-4" />
          </Button>
          <Button
            variant="ghost"
            size="sm"
            className="h-8"
            onClick={() => {
              setShowSettings(!showSettings);
              if (!showSettings) setShowConstraints(false);
            }}
            title={
              overridden.length > 0
                ? `Workflow settings. Model overrides: ${overridden.map(phaseLabel).join(", ")}`
                : "Workflow settings"
            }
          >
            <Settings2 className="size-4" />
            {overridden.length > 0 && (
              <span className="size-1.5 rounded-full bg-purple-400" />
            )}
          </Button>
        </div>
      </div>
      {runRefusal && !runnerIsOffline && (
        <p
          className="text-xs text-text-muted"
          data-testid="workflow-run-refusal"
        >
          {runRefusal}
        </p>
      )}

      {showSettings && (
        <>
          <SettingsPanel />
          <FlowControlPanel
            flowControlJson={state.workflow.flowControlJson ?? null}
            phaseTimeoutsJson={state.workflow.phaseTimeoutsJson ?? null}
            onFlowControlChange={(json) =>
              updateWorkflow({ flowControlJson: json })
            }
            onPhaseTimeoutsChange={(json) =>
              updateWorkflow({ phaseTimeoutsJson: json })
            }
          />
        </>
      )}
      {showConstraints && <ConstraintsPanel />}

      <ExecutionStatusPanel workflowId={state.workflow.id} />

      <StageSelector />

      <PhaseStepRenderer phase="setup" steps={getActiveSteps("setup")} />
      <PhaseStepRenderer phase="verification" steps={getActiveSteps("verification")} />
      <PhaseStepRenderer phase="agentic" steps={getActiveSteps("agentic")} />
      <PhaseStepRenderer phase="completion" steps={getActiveSteps("completion")} />

      {state.selectedStepId && <StepConfigPanel />}

      <AddStateStepsModal
        isOpen={showAddStateSteps}
        onClose={() => setShowAddStateSteps(false)}
        onAddSteps={(steps) => {
          for (const { step, phase } of steps) {
            // Modal callback hands wire-side UnifiedStep; the web builder
            // tracks strict canonical steps, and the state generator only
            // emits canonical shapes, so narrow at the boundary.
            addStep(step as UnifiedStep, phase);
          }
          toast.success(`Added ${steps.length} step(s) from state config`);
        }}
      />

      <CurlImportDialog
        isOpen={showCurlImport}
        onClose={() => setShowCurlImport(false)}
        onImport={(step, phase) => {
          // CurlImportDialog emits a CommandStep; addStep expects the
          // web's strict UnifiedStep (CanonicalStep union) — CommandStep
          // is one arm of that union so narrow at the callsite.
          addStep(step as unknown as UnifiedStep, phase);
          toast.success("Curl command imported as step");
        }}
      />

      <GenerateFromStatesModal
        isOpen={showGenerateFromStates}
        onClose={() => setShowGenerateFromStates(false)}
        onWorkflowGenerated={(generated) => {
          // Apply generated steps to the current workflow. UnifiedWorkflow
          // step arrays are wire-side; generator always emits canonical
          // steps, so narrow at each boundary.
          if (generated.setupSteps) {
            for (const step of generated.setupSteps) addStep(step as UnifiedStep, "setup");
          }
          if (generated.verificationSteps) {
            for (const step of generated.verificationSteps) addStep(step as UnifiedStep, "verification");
          }
          if (generated.agenticSteps) {
            for (const step of generated.agenticSteps) addStep(step as UnifiedStep, "agentic");
          }
          if (generated.completionSteps) {
            for (const step of generated.completionSteps) addStep(step as UnifiedStep, "completion");
          }
          toast.success(`Generated workflow with ${(generated.setupSteps?.length ?? 0) + (generated.verificationSteps?.length ?? 0) + (generated.agenticSteps?.length ?? 0) + (generated.completionSteps?.length ?? 0)} steps`);
        }}
      />
    </div>
  );
}

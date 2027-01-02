import { useState, useCallback, useEffect, useRef } from "react";
import { useKnownMonitors } from "@/hooks/useKnownMonitors";
import {
  assignMonitors,
  noRegionChanges,
  reportRegionChanges,
} from "@/lib/state-image-monitors";
import {
  assignPlaceMonitors,
  listNames,
  noPlaceChanges,
  placesToCheck,
  reportPlaceChanges,
} from "@/lib/state-place-monitors";
import { toast } from "sonner";
import { useAutomation } from "@/contexts/automation-context";
import type { State } from "@/contexts/automation-context/types";
import { ConfigExporter } from "@/lib/config-exporter";
import {
  useRAGSetupService,
  type RAGSetupProgress,
} from "@/services/rag-setup-service";
import { useRunnerClient } from "@/lib/runner-client";
import { useRunnerPoll, useRunnerTarget } from "@/lib/runner";
import { useNewWorkRefusal } from "@/contexts/active-runner-context";
import { validateProject } from "@/lib/project-validator";
import type { MonitorValidationError } from "@/lib/monitor-validation";
import type { MonitorUpdate } from "@/components/export/MissingMonitorsDialog";
import {
  cleanAllReferences,
  type CleanupResult,
} from "@/services/project-optimization/reference-cleaner";
import { workflowRepository, transitionRepository } from "@/lib/repositories";
import type { Screenshot } from "@/types/Screenshot";
import type {
  RagStatus,
  UseProjectExportReturn,
} from "../project-export-types";

/** The id of the message that stays until the project is exported. */
const NOT_EXPORTED = "displays-set-not-exported";

export function useProjectExport(open: boolean): UseProjectExportReturn {
  const ragSetupService = useRAGSetupService();
  const target = useRunnerTarget();
  const newWorkRefusal = useNewWorkRefusal();
  const runnerClient = useRunnerClient();
  const knownMonitors = useKnownMonitors({ enabled: open });
  const {
    projectId,
    projectName,
    images,
    workflows,
    states,
    transitions,
    categories,
    settings,
    screenshots,
    updateState,
    updateWorkflow,
    updateTransition,
  } = useAutomation();

  const [isExporting, setIsExporting] = useState(false);
  const [isFixing, setIsFixing] = useState(false);
  const [exportName, setExportName] = useState(projectName);
  const [description, setDescription] = useState("");
  const [validationErrors, setValidationErrors] = useState<string[]>([]);
  const [cleanupResult, setCleanupResult] = useState<CleanupResult | null>(
    null
  );

  // Monitor validation state
  const [monitorValidationErrors, setMonitorValidationErrors] = useState<
    MonitorValidationError[]
  >([]);
  const [showMonitorDialog, setShowMonitorDialog] = useState(false);
  // What the user asked for with the export that opened the monitor dialog
  const loadAfterMonitors = useRef(true);
  // What is to be checked because of a display that was given in the dialog:
  // its name by its id. Kept when the user cancels, until they were told.
  const toCheck = useRef(new Map<string, string>());
  const forgetToCheck = useCallback(() => {
    toCheck.current.clear();
    toast.dismiss(NOT_EXPORTED);
  }, []);
  useEffect(forgetToCheck, [forgetToCheck, projectName]);

  // RAG processing state
  const [ragStatus, setRagStatus] = useState<RagStatus>("idle");
  const [ragProgress, setRagProgress] = useState<RAGSetupProgress | null>(null);
  const [ragError, setRagError] = useState<string | null>(null);
  // The project whose RAG progress is being polled (null = not polling).
  const [ragPollProjectId, setRagPollProjectId] = useState<string | null>(null);

  // Config loading state (into executor)
  const [configLoaded, setConfigLoaded] = useState(false);
  const [configLoadError, setConfigLoadError] = useState<string | null>(null);

  // Reset form when dialog opens
  useEffect(() => {
    if (open) {
      setExportName(projectName);
      setDescription("");
      setValidationErrors([]);
      setCleanupResult(null);
      setRagStatus("idle");
      setRagProgress(null);
      setRagError(null);
      setConfigLoaded(false);
      setConfigLoadError(null);
    }
  }, [open, projectName]);

  // RAG progress poll: the cadence is re-evaluated every tick (never faster
  // than the relay cadence for a relayed or unresolved target), and a
  // RUNNER_NEEDS_LOCAL refusal stops it with its message shown.
  const startRagProgressPolling = useCallback((projId: string) => {
    setRagPollProjectId(projId);
  }, []);

  useRunnerPoll(target, {
    enabled: ragPollProjectId !== null,
    requestedMs: 1500,
    tick: async () => {
      if (ragPollProjectId === null) return "stop";
      const progress =
        await ragSetupService.getRAGSetupProgress(ragPollProjectId);
      setRagProgress(progress);

      if (progress.status === "completed") {
        setRagPollProjectId(null);
        setRagStatus("completed");
        toast.success("RAG embeddings generated", {
          description: `${progress.elementsProcessed} elements processed`,
        });
        return "stop";
      }
      if (progress.status === "failed") {
        setRagPollProjectId(null);
        setRagStatus("failed");
        setRagError(progress.error || "RAG processing failed");
        toast.error("RAG processing failed", {
          description: progress.error || "Unknown error",
        });
        return "stop";
      }
      return undefined;
    },
    onNeedsLocal: (error) => {
      setRagPollProjectId(null);
      setRagStatus("failed");
      setRagError(error.message);
    },
    onError: (error) => {
      console.error("Failed to poll RAG progress:", error);
    },
  });

  const triggerRagProcessing = useCallback(
    async (config: Parameters<typeof ragSetupService.startRAGSetup>[1]) => {
      const ragProjectId =
        projectId ||
        (config.metadata.name || "project")
          .toLowerCase()
          .replace(/[^a-z0-9]/g, "-")
          .replace(/-+/g, "-")
          .substring(0, 50);

      if (newWorkRefusal !== null) {
        // Starting RAG processing is NEW work; the export itself is not.
        setRagStatus("skipped");
        toast.info("RAG processing skipped", { description: newWorkRefusal });
        return;
      }
      setRagStatus("checking");

      try {
        const isConnected = await ragSetupService.isRunnerConnected();

        if (!isConnected) {
          setRagStatus("skipped");
          toast.info("RAG processing skipped", {
            description:
              "No runner connected. Start qontinui-runner to enable RAG.",
          });
          return;
        }

        const availability = await ragSetupService.checkRAGAvailability();

        if (!availability.available) {
          setRagStatus("skipped");
          toast.info("RAG processing skipped", {
            description: availability.reason || "RAG not available on runner",
          });
          return;
        }

        setRagStatus("processing");
        setRagProgress({
          status: "in_progress",
          percent: 0,
          elementsProcessed: 0,
          totalElements: 0,
        });

        const result = await ragSetupService.startRAGSetup(
          ragProjectId,
          config
        );

        if (result.success) {
          if (result.storagePath) {
            try {
              const loadResult = await runnerClient.loadConfig(
                result.storagePath
              );
              if (loadResult.success) {
                setConfigLoaded(true);
                toast.success("Config loaded into runner", {
                  description: "Ready for automation execution",
                });
              } else {
                setConfigLoadError(loadResult.error || "Failed to load config");
                toast.warning("Config saved but not loaded", {
                  description:
                    loadResult.error || "Could not load into executor",
                });
              }
            } catch (loadError) {
              const errorMsg =
                loadError instanceof Error
                  ? loadError.message
                  : "Unknown error";
              setConfigLoadError(errorMsg);
              toast.warning("Config saved but not loaded", {
                description: errorMsg,
              });
            }
          }

          startRagProgressPolling(ragProjectId);
        } else {
          setRagStatus("failed");
          setRagError(result.message);
          toast.error("Failed to start RAG processing", {
            description: result.message,
          });
        }
      } catch (error) {
        console.error("RAG processing error:", error);
        setRagStatus("failed");
        setRagError(error instanceof Error ? error.message : "Unknown error");
        toast.error("RAG processing failed", {
          description: error instanceof Error ? error.message : "Unknown error",
        });
      }
    },
    [
      projectId,
      startRagProgressPolling,
      runnerClient,
      ragSetupService,
      newWorkRefusal,
    ]
  );

  const handleFixIssues = useCallback(async () => {
    setIsFixing(true);
    setCleanupResult(null);

    try {
      const {
        workflows: cleanedWorkflows,
        transitions: cleanedTransitions,
        result,
      } = cleanAllReferences(workflows, transitions);

      for (const workflow of cleanedWorkflows) {
        const originalWorkflow = workflows.find((w) => w.id === workflow.id);
        if (
          originalWorkflow &&
          JSON.stringify(originalWorkflow.connections) !==
            JSON.stringify(workflow.connections)
        ) {
          await updateWorkflow(workflow);
          await workflowRepository.update({ ...workflow, projectName });
        }
      }

      for (const transition of cleanedTransitions) {
        const originalTransition = transitions.find(
          (t) => t.id === transition.id
        );
        if (
          originalTransition &&
          JSON.stringify(originalTransition.workflows) !==
            JSON.stringify(transition.workflows)
        ) {
          await updateTransition(transition);
          await transitionRepository.update({ ...transition, projectName });
        }
      }

      setCleanupResult(result);
      setValidationErrors([]);
    } catch (error) {
      console.error("Failed to fix issues:", error);
      toast.error("Failed to fix issues", {
        description: error instanceof Error ? error.message : "Unknown error",
      });
    } finally {
      setIsFixing(false);
    }
  }, [workflows, transitions, updateWorkflow, updateTransition, projectName]);

  const exportStates = useCallback(
    async (exported: State[], loadToRunner: boolean) => {
      const validationResult = validateProject({
        workflows,
        states: exported,
        transitions,
        images,
      });

      if (validationResult.monitorErrors.length > 0) {
        loadAfterMonitors.current = loadToRunner;
        setMonitorValidationErrors(validationResult.monitorErrors);
        setShowMonitorDialog(true);
        toast.error("Monitor validation failed", {
          description: `${validationResult.monitorErrors.length} element(s) need monitor assignments`,
        });
        return;
      }

      const nonMonitorErrors = validationResult.issues.filter(
        (i) => i.severity === "error" && i.category !== "monitor"
      );

      if (nonMonitorErrors.length > 0) {
        setValidationErrors(nonMonitorErrors.map((e) => e.message));
        toast.error("Validation failed", {
          description: `${nonMonitorErrors.length} error(s) must be fixed before export`,
        });
        return;
      }

      forgetToCheck();
      setIsExporting(true);
      setValidationErrors([]);
      setRagStatus("idle");
      setRagProgress(null);
      setRagError(null);

      try {
        const exporter = new ConfigExporter();

        const config = await exporter.exportConfiguration(
          images,
          workflows,
          exported,
          transitions,
          categories,
          {
            name: exportName || projectName,
            description: description || undefined,
            created: new Date().toISOString(),
            projectId: projectId || undefined,
          },
          settings,
          screenshots as unknown as Screenshot[]
        );

        const warnings = validationResult.issues.filter(
          (i) => i.severity === "warning"
        );
        if (warnings.length > 0) {
          setValidationErrors(warnings.map((w) => w.message));
          toast.warning("Export completed with warnings", {
            description: `${warnings.length} warning(s) found`,
          });
        }

        const filename = `${(exportName || projectName).replace(/[^a-zA-Z0-9-_]/g, "_")}_config.json`;
        exporter.downloadConfiguration(config, filename);

        toast.success("Project exported successfully", {
          description: `Saved as ${filename}`,
        });

        if (loadToRunner) {
          triggerRagProcessing(config);
        }
      } catch (error) {
        console.error("Export failed:", error);
        toast.error("Export failed", {
          description: error instanceof Error ? error.message : "Unknown error",
        });
      } finally {
        setIsExporting(false);
      }
    },
    [
      exportName,
      description,
      projectName,
      projectId,
      images,
      workflows,
      transitions,
      categories,
      settings,
      screenshots,
      triggerRagProcessing,
      forgetToCheck,
    ]
  );

  const handleExport = useCallback(
    (loadToRunner: boolean = true) => exportStates(states, loadToRunner),
    [exportStates, states]
  );

  const handleApplyMonitorUpdates = useCallback(
    (updates: MonitorUpdate[]) => {
      const regionChanges = noRegionChanges();
      const placeChanges = noPlaceChanges();
      const countToCheck = () =>
        regionChanges.elsewhere +
        regionChanges.unconverted +
        regionChanges.placed.length +
        placesToCheck(placeChanges);
      const updatesByState = new Map<string, MonitorUpdate[]>();
      updates.forEach((update) => {
        const existing = updatesByState.get(update.stateId) || [];
        updatesByState.set(update.stateId, [...existing, update]);
      });

      const updatedStates = states.map((state) => {
        const stateUpdates = updatesByState.get(state.id);
        if (!stateUpdates) return state;

        const updatedState = { ...state };

        stateUpdates.forEach((update) => {
          const before = countToCheck();
          switch (update.elementType) {
            case "image":
              if (updatedState.stateImages) {
                updatedState.stateImages = updatedState.stateImages.map(
                  (img) =>
                    img.id === update.elementId
                      ? assignMonitors(
                          img,
                          update.monitors,
                          knownMonitors,
                          regionChanges
                        )
                      : img
                );
              }
              break;
            case "region":
              if (updatedState.regions) {
                updatedState.regions = updatedState.regions.map((reg) =>
                  reg.id === update.elementId
                    ? assignPlaceMonitors(
                        reg,
                        update.monitors,
                        knownMonitors,
                        placeChanges
                      )
                    : reg
                );
              }
              break;
            case "location":
              if (updatedState.locations) {
                updatedState.locations = updatedState.locations.map((loc) =>
                  loc.id === update.elementId
                    ? assignPlaceMonitors(
                        loc,
                        update.monitors,
                        knownMonitors,
                        placeChanges
                      )
                    : loc
                );
              }
              break;
            case "string":
              if (updatedState.strings) {
                updatedState.strings = updatedState.strings.map((str) =>
                  str.id === update.elementId
                    ? { ...str, monitors: update.monitors }
                    : str
                );
              }
              break;
          }
          if (countToCheck() > before) {
            const element = [
              ...(state.stateImages ?? []),
              ...(state.regions ?? []),
              ...(state.locations ?? []),
            ].find(({ id }) => id === update.elementId);
            // States can have places of the same name, such as "Region 1"
            toCheck.current.set(
              `${state.id}/${update.elementId}`,
              `${element?.name || "Unnamed"} (${state.name})`
            );
          }
        });

        updateState(updatedState);
        return updatedState;
      });
      reportRegionChanges(regionChanges);
      reportPlaceChanges(placeChanges);

      // `states` is still the list from before these updates
      const { monitorErrors } = validateProject({
        workflows,
        states: updatedStates,
        transitions,
        images,
      });

      if (monitorErrors.length > 0) {
        toast.warning(`${monitorErrors.length} element(s) still need monitors`);
        setMonitorValidationErrors(monitorErrors);
        setShowMonitorDialog(true);
        return;
      }

      setShowMonitorDialog(false);
      if (toCheck.current.size > 0) {
        toast.warning("Displays set. Not exported yet", {
          id: NOT_EXPORTED,
          description: `Check ${listNames([...toCheck.current.values()], 10)}, then export.`,
          duration: Infinity,
          closeButton: true,
        });
        toCheck.current.clear();
        return;
      }
      toast.success("All elements now have monitors assigned");
      void exportStates(updatedStates, loadAfterMonitors.current);
    },
    [
      states,
      updateState,
      workflows,
      transitions,
      images,
      knownMonitors,
      exportStates,
    ]
  );

  return {
    isExporting,
    isFixing,
    exportName,
    description,
    validationErrors,
    cleanupResult,
    monitorValidationErrors,
    showMonitorDialog,
    ragStatus,
    ragProgress,
    ragError,
    configLoaded,
    configLoadError,
    setExportName,
    setDescription,
    setShowMonitorDialog,
    handleExport,
    handleFixIssues,
    handleApplyMonitorUpdates,
  };
}

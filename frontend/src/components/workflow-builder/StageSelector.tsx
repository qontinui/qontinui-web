"use client";

import { useRef, useState } from "react";
import { Plus, Layers } from "lucide-react";
import { AlertDialog, AlertDialogContent } from "@/components/ui/alert-dialog";
import { Button } from "@/components/ui/button";
import { useWorkflowBuilder } from "./WorkflowBuilderContext";
import {
  RemoveStageQuestion,
  TurnOffStagesQuestion,
} from "./_components/StageConfirmDialog";
import { StageTab } from "./_components/StageTab";
import { StageSettings } from "./_components/StageSettings";
import { countSteps, describeStageModels } from "./stageSettings";

/**
 * StageSelector -- renders a stage tab bar when the workflow has stages.
 * When no stages exist, shows a toggle to enable multi-stage mode.
 */
export function StageSelector() {
  const {
    state,
    currentStageIndex,
    currentStage,
    addStage,
    removeStage,
    selectStage,
    updateStage,
    moveStage,
    enableStages,
    disableStages,
    updateWorkflow,
  } = useWorkflowBuilder();

  /** What the dialog asks about: all stages, or one by id. */
  const [asking, setAsking] = useState<
    { action: "turn-off" } | { action: "remove"; stageId: string } | null
  >(null);
  // Where the focus goes when the dialog closes. The control that opened it may be gone.
  const enableButton = useRef<HTMLButtonElement>(null);
  const turnOffButton = useRef<HTMLButtonElement>(null);
  const activeTab = useRef<HTMLButtonElement>(null);

  const stages = state.workflow.stages;
  const hasStages = stages && stages.length > 0;

  if (!hasStages) {
    return (
      <div className="flex items-center gap-2 px-3 py-1.5 border-b border-zinc-800">
        <Button
          ref={enableButton}
          variant="ghost"
          size="sm"
          className="h-7 text-xs text-zinc-400 hover:text-zinc-200"
          onClick={enableStages}
        >
          <Layers className="size-3 mr-1" />
          Enable Multi-Stage
        </Button>
      </div>
    );
  }

  const removeIndex =
    asking?.action === "remove"
      ? stages.findIndex((stage) => stage.id === asking.stageId)
      : -1;
  const stageToRemove = stages[removeIndex];

  return (
    <div className="border-b border-zinc-800">
      {/* Stage tabs */}
      <div className="flex items-center gap-1 px-2 py-1.5 overflow-x-auto">
        {stages.map((stage, index) => (
          <StageTab
            key={stage.id}
            name={stage.name}
            index={index}
            isActive={currentStageIndex === index}
            buttonRef={currentStageIndex === index ? activeTab : undefined}
            stepCount={countSteps(stage)}
            modelsTitle={describeStageModels(stage, state.workflow)}
            onSelect={() => selectStage(index)}
            onRename={(name) => updateStage(index, { name })}
            onRemove={() => setAsking({ action: "remove", stageId: stage.id })}
            onMoveUp={index > 0 ? () => moveStage(index, "up") : undefined}
            onMoveDown={
              index < stages.length - 1
                ? () => moveStage(index, "down")
                : undefined
            }
          />
        ))}

        <Button
          variant="ghost"
          size="sm"
          className="h-7 px-2 text-xs text-zinc-400 hover:text-zinc-200 shrink-0"
          onClick={() => addStage(`Stage ${stages.length + 1}`)}
          aria-label="Add stage"
        >
          <Plus className="size-3" />
        </Button>

        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <label className="flex items-center gap-1.5 text-[10px] text-zinc-500">
            Stop on failure
            <input
              type="checkbox"
              checked={state.workflow.stopOnFailure ?? false}
              onChange={(e) =>
                updateWorkflow({ stopOnFailure: e.target.checked })
              }
              className="size-3"
            />
          </label>
          <Button
            ref={turnOffButton}
            variant="ghost"
            size="sm"
            className="h-6 px-1.5 text-[10px] text-zinc-500 hover:text-red-400"
            onClick={() => setAsking({ action: "turn-off" })}
          >
            Turn off Multi-Stage
          </Button>
        </div>
      </div>

      {/* Active stage settings */}
      {currentStage && currentStageIndex !== null && (
        <StageSettings
          stage={currentStage}
          onUpdate={(updates) => updateStage(currentStageIndex, updates)}
        />
      )}

      {/* Unmounted when closed, so no other question shows while it fades out. */}
      {(asking?.action === "turn-off" || stageToRemove) && (
        <AlertDialog
          open
          onOpenChange={(open) => {
            if (!open) setAsking(null);
          }}
        >
          <AlertDialogContent
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              const target = stageToRemove ? activeTab : turnOffButton;
              (target.current ?? enableButton.current)?.focus();
            }}
          >
            {stageToRemove ? (
              <RemoveStageQuestion
                workflow={state.workflow}
                stage={stageToRemove}
                isOnlyStage={stages.length === 1}
                onConfirm={() => removeStage(removeIndex)}
              />
            ) : (
              <TurnOffStagesQuestion
                workflow={state.workflow}
                stages={stages}
                onConfirm={disableStages}
              />
            )}
          </AlertDialogContent>
        </AlertDialog>
      )}
    </div>
  );
}

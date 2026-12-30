"use client";

import {
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from "@/components/ui/alert-dialog";
import type { UnifiedWorkflow, WorkflowStage } from "@/types/unified-workflow";
import {
  countSteps,
  describeLostSettings,
  describeStageSettings,
  stepCountText,
} from "../stageSettings";
import { ConfirmBody, Lines } from "./ConfirmBody";

/** What turning multi-stage off keeps and what it drops. */
export function TurnOffStagesQuestion({
  workflow,
  stages,
  onConfirm,
}: {
  workflow: UnifiedWorkflow;
  stages: WorkflowStage[];
  onConfirm: () => void;
}) {
  const [first, ...others] = stages;
  const ownSteps = countSteps(workflow);
  if (!first) return null;
  const lost = describeLostSettings(first, workflow);
  return (
    <>
      <AlertDialogHeader className="min-w-0 break-words">
        <AlertDialogTitle>Turn off multi-stage?</AlertDialogTitle>
        <ConfirmBody
          intro={
            <>
              The workflow keeps the steps of {first.name} (
              {stepCountText(countSteps(first))}). You cannot undo this on this
              page.
            </>
          }
        >
          {ownSteps > 0 && (
            <p>
              They replace the workflow&apos;s own {stepCountText(ownSteps)},
              which are ignored while it has stages.
            </p>
          )}
          {lost.length > 0 && (
            <div>
              <p>
                The workflow&apos;s own settings apply instead of these from{" "}
                {first.name}:
              </p>
              <Lines lines={lost} />
            </div>
          )}
          {others.length > 0 && (
            <div>
              <p>
                {others.length === 1 ? "This stage is" : "These stages are"}{" "}
                removed, with steps and settings:
              </p>
              <Lines
                lines={others.map(
                  (stage) =>
                    `${stage.name} (${stepCountText(countSteps(stage))})`
                )}
              />
            </div>
          )}
        </ConfirmBody>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={onConfirm}>
          Turn off multi-stage
        </AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}

/** What removing one stage drops, and what is left when it is the only one. */
export function RemoveStageQuestion({
  workflow,
  stage,
  isOnlyStage,
  onConfirm,
}: {
  workflow: UnifiedWorkflow;
  stage: WorkflowStage;
  isOnlyStage: boolean;
  onConfirm: () => void;
}) {
  const settings = describeStageSettings(stage);
  const ownSteps = countSteps(workflow);
  return (
    <>
      <AlertDialogHeader className="min-w-0 break-words">
        <AlertDialogTitle>Remove {stage.name}?</AlertDialogTitle>
        <ConfirmBody
          intro={
            <>
              This removes the stage and its {stepCountText(countSteps(stage))}.
              You cannot undo this on this page.
            </>
          }
        >
          {isOnlyStage &&
            (ownSteps > 0 ? (
              <p>
                It is the only stage. The workflow&apos;s own{" "}
                {stepCountText(ownSteps)}, ignored until now, will be used.
              </p>
            ) : (
              <p>
                It is the only stage, so this removes all steps of the workflow.
                Turning multi-stage off keeps them.
              </p>
            ))}
          {settings.length > 0 && (
            <div>
              <p>Its settings go with it:</p>
              <Lines lines={settings} />
            </div>
          )}
        </ConfirmBody>
      </AlertDialogHeader>
      <AlertDialogFooter>
        <AlertDialogCancel>Cancel</AlertDialogCancel>
        <AlertDialogAction onClick={onConfirm}>Remove stage</AlertDialogAction>
      </AlertDialogFooter>
    </>
  );
}

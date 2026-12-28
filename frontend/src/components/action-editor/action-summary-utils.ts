import {
  imageNameFinder,
  summarizeInputAction,
} from "@/lib/action-schema/shared/input-summary";
import { toLibraryFields } from "@/lib/action-schema/shared/library-fields";
import type {
  Action,
  StateType,
  WorkflowType,
  ImageType,
} from "./action-editor-types";

export function getActionSummary(
  action: Action,
  states: StateType[],
  workflows: WorkflowType[],
  images: ImageType[]
): string {
  const config = toLibraryFields(
    action.type,
    action.config as Record<string, unknown>
  );

  switch (action.type) {
    case "FIND": {
      if (config.removedImage) {
        return `[REMOVED: ${config.removedImage as string}]`;
      }

      // Handle stateImage target type (Find State)
      const target = config.target as
        | {
            type?: string;
            stateId?: string;
            imageId?: string;
            imageIds?: string[];
          }
        | undefined;
      if (target?.type === "stateImage") {
        const stateId = target.stateId;
        if (stateId) {
          const state = states.find((s) => s.id === stateId);
          return state
            ? `Find any image from ${state.name}`
            : "State not found";
        }
        return "No state selected";
      }

      // Handle new target structure - support both imageId (singular) and imageIds (array)
      const imageIds = target?.type === "image" ? target.imageIds : null;
      const imageId =
        target?.type === "image"
          ? target.imageId
          : (config.image as string | undefined);

      // Handle imageIds array (multi-select)
      if (imageIds && Array.isArray(imageIds) && imageIds.length > 0) {
        const names: string[] = [];
        for (const id of imageIds) {
          // Look for StateImage across all states
          let found = false;
          for (const state of states) {
            const stateImage = state.stateImages?.find((si) => si.id === id);
            if (stateImage) {
              const nameWithoutExtension = stateImage.name.replace(
                /\.(png|jpg|jpeg|gif|webp|svg)$/i,
                ""
              );
              names.push(nameWithoutExtension);
              found = true;
              break;
            }
          }
          if (!found) {
            // Fall back to image library
            const image = images.find((img) => img.id === id);
            if (image) {
              const nameWithoutExtension = image.name.replace(
                /\.(png|jpg|jpeg|gif|webp|svg)$/i,
                ""
              );
              names.push(nameWithoutExtension);
            }
          }
        }
        if (names.length === 1) {
          return `Find ${names[0]}`;
        } else if (names.length > 1) {
          return `Find ${names.length} images`;
        }
        return "Images not found";
      }

      // Handle single imageId (legacy format)
      if (imageId) {
        // First look for StateImage across all states
        let stateImageName: string | null = null;
        for (const state of states) {
          const stateImage = state.stateImages?.find((si) => si.id === imageId);
          if (stateImage) {
            stateImageName = stateImage.name;
            break;
          }
        }

        if (stateImageName) {
          // Remove file extension from StateImage name
          const nameWithoutExtension = stateImageName.replace(
            /\.(png|jpg|jpeg|gif|webp|svg)$/i,
            ""
          );
          return `Find ${nameWithoutExtension}`;
        }

        // Fall back to image library
        const image = images.find((img) => img.id === imageId);
        if (image) {
          // Remove file extension from image name
          const nameWithoutExtension = image.name.replace(
            /\.(png|jpg|jpeg|gif|webp|svg)$/i,
            ""
          );
          return `Find ${nameWithoutExtension}`;
        }
        return "Image not found";
      }
      return "No image selected";
    }
    case "FIND_STATE": {
      const stateIds = config.stateIds as string[] | undefined;
      if (stateIds && stateIds.length > 0) {
        const stateNames = stateIds.map((stateId: string) => {
          const state = states.find((s) => s.id === stateId);
          return state ? state.name : stateId;
        });
        if (stateNames.length === 1) {
          return `Check state: ${stateNames[0]}`;
        } else {
          return `Check ${stateNames.length} states`;
        }
      }
      return "No states selected";
    }
    case "RAG_FIND": {
      const ragTarget = config.target as { stateImageId?: string } | undefined;
      const stateImageId = ragTarget?.stateImageId;
      if (stateImageId) {
        // Find StateImage across all states
        for (const state of states) {
          const stateImage = state.stateImages?.find(
            (si) => si.id === stateImageId
          );
          if (stateImage) {
            const nameWithoutExtension = stateImage.name.replace(
              /\.(png|jpg|jpeg|gif|webp|svg)$/i,
              ""
            );
            const topK = config.topK as number | undefined;
            return `RAG Find: ${nameWithoutExtension}${topK && topK > 1 ? ` (top ${topK})` : ""}`;
          }
        }
        return "StateImage not found";
      }
      return "No element selected";
    }
    case "CLICK":
    case "DOUBLE_CLICK":
    case "RIGHT_CLICK":
    case "MOUSE_MOVE":
    case "MOUSE_DOWN":
    case "MOUSE_UP":
    case "DRAG":
    case "SCROLL":
    case "VANISH":
    case "KEY_PRESS":
    case "KEY_DOWN":
    case "KEY_UP":
      return summarizeInputAction(
        action.type,
        config,
        imageNameFinder(states, images)
      );
    case "TYPE": {
      const typeConfig = config as {
        text?: string;
        textSource?: { stateId: string; stringIds: string[] };
      };
      if (typeConfig.textSource) {
        const stateId = typeConfig.textSource.stateId;
        if (!stateId) return "No state selected";
        const state = states.find((s) => s.id === stateId);
        if (!state) return "Invalid state";
        if (typeConfig.textSource.stringIds?.length > 0 && state.strings) {
          const selectedStrings = state.strings
            .filter((s) => typeConfig.textSource!.stringIds.includes(s.id))
            .map((s) => s.value)
            .filter((v) => v);
          if (selectedStrings.length === 0) {
            return `No strings selected from ${state.name || state.id}`;
          }
          const combinedText = selectedStrings.join(" | ");
          const displayText =
            combinedText.length > 40
              ? combinedText.substring(0, 40) + "..."
              : combinedText;
          return `Type "${displayText.replace(/\n/g, "\u21B5").replace(/\t/g, "\u2192")}" (${state.name || state.id})`;
        } else {
          return `No strings selected from ${state.name || state.id}`;
        }
      } else {
        if (!typeConfig.text) return "No text specified";
        const displayText =
          typeConfig.text.length > 30
            ? typeConfig.text.substring(0, 30) + "..."
            : typeConfig.text;
        return `Type "${displayText.replace(/\n/g, "\u21B5").replace(/\t/g, "\u2192")}"`;
      }
    }
    case "GO_TO_STATE": {
      // Support both old 'states' key and new 'stateIds' key for backward compatibility
      const targetStates =
        (config.stateIds as string[] | undefined) ||
        (config.states as string[] | undefined) ||
        [];
      if (targetStates.length > 0) {
        const stateNames = targetStates.map((stateId: string) => {
          const state = states.find((s) => s.id === stateId);
          return state ? state.name : stateId;
        });
        if (stateNames.length === 1) {
          return `Target: ${stateNames[0]}`;
        } else {
          return `Targets: ${stateNames.join(", ")} (${stateNames.length} states)`;
        }
      }
      return "No states selected";
    }
    case "RUN_WORKFLOW": {
      const workflowId = config.workflowId as string | undefined;
      if (workflowId) {
        return workflows.find((w) => w.id === workflowId)?.name ?? workflowId;
      }
      return "No workflow selected";
    }
    case "IF": {
      const thenActions = config.thenActions as unknown[] | undefined;
      const elseActions = config.elseActions as unknown[] | undefined;
      const condition = config.condition as { type?: string } | undefined;
      const thenCount = thenActions?.length || 0;
      const elseCount = elseActions?.length || 0;
      const conditionType = condition?.type || "not configured";
      if (elseCount > 0) {
        return `${conditionType} condition: ${thenCount} then-actions, ${elseCount} else-actions`;
      } else {
        return `${conditionType} condition: ${thenCount} then-actions`;
      }
    }
    case "LOOP": {
      const loopType = (config.loopType as string | undefined) || "FOR";
      const loopActions = config.actions as unknown[] | undefined;
      const actionCount = loopActions?.length || 0;
      if (loopType === "FOR") {
        const iterations = (config.iterations as number | undefined) || 0;
        return `FOR loop: ${iterations} iterations, ${actionCount} actions`;
      } else if (loopType === "WHILE") {
        return `WHILE loop: ${actionCount} actions`;
      } else {
        return `FOREACH loop: ${actionCount} actions`;
      }
    }
    default:
      return "Configure action";
  }
}

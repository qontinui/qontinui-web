/**
 * Action Summary Utilities
 *
 * Pure function that generates human-readable summary strings for each
 * action type. Split from sequential-editor-utils due to size.
 */

import type { Action } from "@/lib/action-schema/action-types";
import {
  itemNameFinder,
  summarizeInputAction,
  type InputActionType,
} from "@/lib/action-schema/shared/input-summary";
import { toLibraryFields } from "@/lib/action-schema/shared/library-fields";
import type {
  StateType,
  WorkflowType,
  ImageType,
} from "./sequential-editor-types";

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

  // The add menu also offers clicks that the action types leave out
  const type = action.type as Action["type"] | InputActionType;
  switch (type) {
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

      // Handle new target structure with imageIds array
      const imageIds = target?.type === "image" ? target.imageIds : null;
      const imageId =
        imageIds?.[0] ||
        target?.imageId ||
        (config.image as string | undefined);

      if (imageId) {
        let stateImageName: string | null = null;
        for (const state of states) {
          const stateImage = state.stateImages?.find((si) => si.id === imageId);
          if (stateImage) {
            stateImageName = stateImage.name;
            break;
          }
        }
        if (stateImageName) {
          const nameWithoutExtension = stateImageName.replace(
            /\.(png|jpg|jpeg|gif|webp|svg)$/i,
            ""
          );
          const suffix =
            imageIds && imageIds.length > 1
              ? ` +${imageIds.length - 1} more`
              : "";
          return `Find ${nameWithoutExtension}${suffix}`;
        }
        const image = images.find((img) => img.id === imageId);
        if (image) {
          const nameWithoutExtension = image.name.replace(
            /\.(png|jpg|jpeg|gif|webp|svg)$/i,
            ""
          );
          const suffix =
            imageIds && imageIds.length > 1
              ? ` +${imageIds.length - 1} more`
              : "";
          return `Find ${nameWithoutExtension}${suffix}`;
        }
        return "Image not found";
      }
      return "No image selected";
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
      return summarizeInputAction(type, config, itemNameFinder(states, images));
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
    case "RAG_FIND": {
      const ragConfig = config as {
        target?: { stateImageId?: string };
        topK?: number;
      };
      const stateImageId = ragConfig.target?.stateImageId;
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
            return `RAG Find: ${nameWithoutExtension}${ragConfig.topK && ragConfig.topK > 1 ? ` (top ${ragConfig.topK})` : ""}`;
          }
        }
        return "StateImage not found";
      }
      return "No element selected";
    }
    case "GO_TO_STATE": {
      const gotoConfig = config as {
        stateIds?: string[];
        states?: string[];
        stateId?: string;
      };
      // Support new format (stateIds), old format (states), and legacy format (stateId)
      const stateIdList =
        gotoConfig.stateIds ||
        gotoConfig.states ||
        (gotoConfig.stateId ? [gotoConfig.stateId] : []);

      if (stateIdList.length > 0) {
        const stateNames = stateIdList
          .map((id) => {
            const state = states.find((s) => s.id === id);
            return state ? state.name : id;
          })
          .filter(Boolean);

        if (stateNames.length === 0) {
          return "No state selected";
        } else if (stateNames.length === 1) {
          return `Target: ${stateNames[0]}`;
        } else {
          return `Targets: ${stateNames.join(", ")}`;
        }
      }
      return "No state selected";
    }
    case "RUN_WORKFLOW": {
      const workflowConfig = config as { workflowId?: string };
      if (workflowConfig.workflowId) {
        const workflow = workflows.find(
          (w) => w.id === workflowConfig.workflowId
        );
        return workflow ? workflow.name : workflowConfig.workflowId;
      }
      return "No workflow selected";
    }
    case "IF": {
      const ifConfig = config as {
        thenActions?: unknown[];
        elseActions?: unknown[];
        condition?: { type?: string };
      };
      const thenCount = ifConfig.thenActions?.length || 0;
      const elseCount = ifConfig.elseActions?.length || 0;
      const conditionType = ifConfig.condition?.type || "not configured";
      if (elseCount > 0) {
        return `${conditionType} condition: ${thenCount} then-actions, ${elseCount} else-actions`;
      } else {
        return `${conditionType} condition: ${thenCount} then-actions`;
      }
    }
    case "LOOP": {
      const loopConfig = config as {
        loopType?: string;
        actions?: unknown[];
        iterations?: number;
      };
      const loopType = loopConfig.loopType || "FOR";
      const actionCount = loopConfig.actions?.length || 0;
      if (loopType === "FOR") {
        const iterations = loopConfig.iterations || 0;
        return `FOR loop: ${iterations} iterations, ${actionCount} actions`;
      } else if (loopType === "WHILE") {
        return `WHILE loop: ${actionCount} actions`;
      } else {
        return `FOREACH loop: ${actionCount} actions`;
      }
    }
    case "SHELL": {
      const config = action.config as {
        command?: string;
        shell?: string;
        description?: string;
      };
      if (config.description) {
        return config.description;
      }
      if (config.command) {
        const displayCmd =
          config.command.length > 40
            ? config.command.substring(0, 40) + "..."
            : config.command;
        return `${config.shell || "sh"}: ${displayCmd}`;
      }
      return "No command specified";
    }
    case "SHELL_SCRIPT": {
      const config = action.config as {
        script?: string;
        shell?: string;
        description?: string;
      };
      if (config.description) {
        return config.description;
      }
      if (config.script) {
        const lines = config.script.split("\n").filter((l) => l.trim());
        return `${config.shell || "bash"} script (${lines.length} lines)`;
      }
      return "No script specified";
    }
    case "AI_PROMPT": {
      const config = action.config as {
        provider?: string;
        prompt?: string;
        description?: string;
      };
      if (config.description) {
        return config.description;
      }
      const provider = config.provider || "claude";
      if (config.prompt) {
        const displayPrompt =
          config.prompt.length > 40
            ? config.prompt.substring(0, 40) + "..."
            : config.prompt;
        return `AI Prompt (${provider}): ${displayPrompt}`;
      }
      return `AI Prompt (${provider})`;
    }
    default:
      return "Configure action";
  }
}

/**
 * Action property components export and registration.
 */

import { actionConfigRegistry } from "../ActionConfigRegistry";

// Import all action property components
export { FindActionProperties } from "./FindActionProperties";
export { FindStateActionProperties } from "./FindStateActionProperties";
export { RagFindActionProperties } from "./RagFindActionProperties";
export { ClickActionProperties } from "./ClickActionProperties";
export {
  MouseMoveProperties,
  MouseButtonProperties,
  SimpleClickProperties,
} from "./MouseActionProperties";
export { KeyboardActionProperties } from "./KeyboardActionProperties";
export { DragActionProperties } from "./DragActionProperties";
export { TypeActionProperties } from "./TypeActionProperties";
export { ScrollActionProperties } from "./ScrollActionProperties";
export { VanishActionProperties } from "./VanishActionProperties";
export { GoToStateActionProperties } from "./GoToStateActionProperties";
export { RunWorkflowActionProperties } from "./RunWorkflowActionProperties";
export { ScreenshotActionProperties } from "./ScreenshotActionProperties";

// Import Phase 1 components
export { GetVariableActionProperties } from "./data-operations/GetVariableActionProperties";
export { SetVariableActionProperties } from "./data-operations/SetVariableActionProperties";
export { BreakActionProperties } from "./control-flow/BreakActionProperties";
export { ContinueActionProperties } from "./control-flow/ContinueActionProperties";
export { IfActionProperties } from "./control-flow/IfActionProperties";
export { LoopActionProperties } from "./control-flow/LoopActionProperties";

// Import Code Execution components
export { CodeBlockActionProperties } from "./code-execution/CodeBlockActionProperties";

// Import Shell Execution components
export {
  ShellActionProperties,
  ShellScriptActionProperties,
} from "./shell/ShellActionProperties";

// Import AI Prompt components
export { AIPromptActionProperties } from "./ai-prompts/AIPromptActionProperties";

// Register components with the registry
import { FindActionProperties } from "./FindActionProperties";
import { FindStateActionProperties } from "./FindStateActionProperties";
import { RagFindActionProperties } from "./RagFindActionProperties";
import { ClickActionProperties } from "./ClickActionProperties";
import {
  MouseMoveProperties,
  MouseButtonProperties,
  SimpleClickProperties,
} from "./MouseActionProperties";
import { KeyboardActionProperties } from "./KeyboardActionProperties";
import { DragActionProperties } from "./DragActionProperties";
import { TypeActionProperties } from "./TypeActionProperties";
import { ScrollActionProperties } from "./ScrollActionProperties";
import { VanishActionProperties } from "./VanishActionProperties";
import { GoToStateActionProperties } from "./GoToStateActionProperties";
import { RunWorkflowActionProperties } from "./RunWorkflowActionProperties";
import { ScreenshotActionProperties } from "./ScreenshotActionProperties";

// Import Phase 1 components
import { GetVariableActionProperties } from "./data-operations/GetVariableActionProperties";
import { SetVariableActionProperties } from "./data-operations/SetVariableActionProperties";
import { BreakActionProperties } from "./control-flow/BreakActionProperties";
import { ContinueActionProperties } from "./control-flow/ContinueActionProperties";
import { IfActionProperties } from "./control-flow/IfActionProperties";
import { LoopActionProperties } from "./control-flow/LoopActionProperties";

// Import Code Execution components
import { CodeBlockActionProperties } from "./code-execution/CodeBlockActionProperties";

// Import Shell Execution components
import {
  ShellActionProperties,
  ShellScriptActionProperties,
} from "./shell/ShellActionProperties";

// Import AI Prompt components
import { AIPromptActionProperties } from "./ai-prompts/AIPromptActionProperties";

// Register all action types with their components
actionConfigRegistry.register("FIND", FindActionProperties);
actionConfigRegistry.register("FIND_STATE", FindStateActionProperties);
actionConfigRegistry.register("RAG_FIND", RagFindActionProperties);
actionConfigRegistry.register("CLICK", ClickActionProperties);
actionConfigRegistry.registerMultiple(
  ["DOUBLE_CLICK", "RIGHT_CLICK"],
  SimpleClickProperties
);
actionConfigRegistry.register("MOUSE_MOVE", MouseMoveProperties);
actionConfigRegistry.registerMultiple(
  ["MOUSE_DOWN", "MOUSE_UP"],
  MouseButtonProperties
);
actionConfigRegistry.registerMultiple(
  ["KEY_PRESS", "KEY_DOWN", "KEY_UP"],
  KeyboardActionProperties
);
actionConfigRegistry.register("DRAG", DragActionProperties);
actionConfigRegistry.register("TYPE", TypeActionProperties);
actionConfigRegistry.register("SCROLL", ScrollActionProperties);
actionConfigRegistry.register("VANISH", VanishActionProperties);
actionConfigRegistry.register("GO_TO_STATE", GoToStateActionProperties);
actionConfigRegistry.register("RUN_WORKFLOW", RunWorkflowActionProperties);
actionConfigRegistry.register("SCREENSHOT", ScreenshotActionProperties);

// Register Phase 1 components
actionConfigRegistry.register("GET_VARIABLE", GetVariableActionProperties);
actionConfigRegistry.register("SET_VARIABLE", SetVariableActionProperties);
actionConfigRegistry.register("BREAK", BreakActionProperties);
actionConfigRegistry.register("CONTINUE", ContinueActionProperties);
actionConfigRegistry.register("IF", IfActionProperties);
actionConfigRegistry.register("LOOP", LoopActionProperties);

// Register Code Execution components
actionConfigRegistry.register("CODE_BLOCK", CodeBlockActionProperties);

// Register Shell Execution components
actionConfigRegistry.register("SHELL", ShellActionProperties);
actionConfigRegistry.register("SHELL_SCRIPT", ShellScriptActionProperties);

// Register AI Prompt components
actionConfigRegistry.register("AI_PROMPT", AIPromptActionProperties);

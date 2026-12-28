/**
 * Default configuration values for all action types
 *
 * Provides type-safe default configs that match the schema definitions.
 * Used when creating new actions from palette or programmatically.
 */

import { ActionType, ActionConfigMap } from "./action-types";
import type { ClickActionConfig } from "./configs/mouse-actions";

/** Click types that the add-action menus offer beside CLICK. */
interface ClickVariantConfigs {
  DOUBLE_CLICK: ClickActionConfig;
  RIGHT_CLICK: ClickActionConfig;
}

type DefaultConfigMap = ActionConfigMap & ClickVariantConfigs;

/**
 * What a new action of each type starts with, in the fields that the qontinui
 * library reads. A setting that the user has to choose is empty.
 */
const DEFAULT_CONFIGS: {
  [T in ActionType | keyof ClickVariantConfigs]: () => DefaultConfigMap[T];
} = {
  // Find actions
  FIND: () => ({ target: { type: "image", imageIds: [] } }),
  FIND_STATE: () => ({ stateIds: [], outputVariable: "" }),
  VANISH: () => ({
    target: { type: "image", imageIds: [] },
    maxWaitTime: 5000,
    pollInterval: 500,
  }),
  RAG_FIND: () => ({
    target: { type: "stateImage", stateImageId: "" },
    topK: 1,
    outputVariable: "",
  }),

  // Mouse actions
  CLICK: () => ({
    target: { type: "currentPosition" },
    mouseButton: "LEFT",
    numberOfClicks: 1,
  }),
  DOUBLE_CLICK: () => ({ target: { type: "currentPosition" } }),
  RIGHT_CLICK: () => ({ target: { type: "currentPosition" } }),
  MOUSE_MOVE: () => ({ target: { type: "lastFindResult" } }),
  MOUSE_DOWN: () => ({ mouseButton: "LEFT" }),
  MOUSE_UP: () => ({ mouseButton: "LEFT" }),
  DRAG: () => ({
    source: { type: "lastFindResult" },
    destination: { type: "image", imageIds: [] },
  }),
  SCROLL: () => ({ direction: "down", clicks: 3 }),

  // Keyboard actions
  TYPE: () => ({ text: "" }),
  KEY_PRESS: () => ({ keys: [] }),
  KEY_DOWN: () => ({ keys: [] }),
  KEY_UP: () => ({ keys: [] }),
  HOTKEY: () => ({ hotkey: "" }),

  // Control flow actions
  IF: () => ({
    condition: {
      type: "variable",
      variableName: "",
      operator: "==",
      expectedValue: "",
    },
    thenActions: [],
  }),
  LOOP: () => ({
    loopType: "FOR",
    iterations: 10,
    actions: [],
    maxIterations: 1000,
    breakOnError: false,
  }),
  BREAK: () => ({}),
  CONTINUE: () => ({}),
  SWITCH: () => ({ expression: "", cases: [] }),
  TRY_CATCH: () => ({ tryActions: [], catchActions: [] }),

  // Data actions
  SET_VARIABLE: () => ({ variableName: "", value: "" }),
  GET_VARIABLE: () => ({ variableName: "", outputVariable: "" }),
  SORT: () => ({ target: "variable", variableName: "", order: "ASC" }),
  FILTER: () => ({
    variableName: "",
    condition: { type: "expression", expression: "" },
  }),
  MAP: () => ({
    variableName: "",
    transform: { type: "expression", expression: "" },
  }),
  REDUCE: () => ({ variableName: "", operation: "sum" }),
  STRING_OPERATION: () => ({ input: "", operation: "CONCAT" }),
  MATH_OPERATION: () => ({ operation: "ADD", operands: [] }),

  // State actions
  GO_TO_STATE: () => ({ stateIds: [] }),
  RUN_WORKFLOW: () => ({ workflowId: "" }),
  SCREENSHOT: () => ({ outputVariable: "screenshot" }),

  // Code actions
  CODE_BLOCK: () => ({ codeSource: "inline", code: "" }),
  CUSTOM_FUNCTION: () => ({
    functionId: "",
    functionName: "",
    inputs: {},
    outputs: {},
  }),

  // Shell actions
  SHELL: () => ({
    command: "",
    shell: "bash",
    outputFormat: "text",
    timeout: 30000,
    failOnError: true,
  }),
  SHELL_SCRIPT: () => ({
    script: "",
    shell: "bash",
    outputFormat: "text",
    timeout: 60000,
    failOnError: true,
  }),

  // AI actions
  AI_PROMPT: () => ({
    provider: "claude",
    prompt: "",
    timeout: 600000,
    failOnError: true,
  }),
};

/**
 * Get default configuration for a given action type
 */
export function getDefaultConfig<T extends keyof typeof DEFAULT_CONFIGS>(
  type: T
): DefaultConfigMap[T] {
  return DEFAULT_CONFIGS[type]();
}

/**
 * Default configuration values for all action types
 *
 * Provides type-safe default configs that match the schema definitions.
 * Used when creating new actions from palette or programmatically.
 */

import { ActionType, ActionConfigMap } from "./action-types";

/**
 * What a new action of each type starts with, in the fields that the qontinui
 * library reads. A setting that the user has to choose is empty.
 */
const DEFAULT_CONFIGS: { [T in ActionType]: () => ActionConfigMap[T] } = {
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
  MOUSE_MOVE: () => ({ target: { type: "currentPosition" } }),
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
export function getDefaultConfig<T extends ActionType>(
  type: T
): ActionConfigMap[T] {
  return DEFAULT_CONFIGS[type]();
}

/**
 * Check if an action config is valid (has required fields)
 */
export function isValidConfig<T extends ActionType>(
  type: T,
  config: unknown
): config is ActionConfigMap[T] {
  // Basic validation - could be expanded
  const configObj = config as Record<string, unknown> | null | undefined;

  switch (type) {
    case "FIND":
    case "VANISH": {
      const target = configObj?.target as Record<string, unknown> | undefined;
      return target?.type === "image";
    }

    case "TYPE":
      return typeof configObj?.text === "string";

    case "KEY_PRESS":
    case "KEY_DOWN":
    case "KEY_UP":
      return typeof configObj?.key === "string";

    default:
      return true; // Assume valid for other types
  }
}

/**
 * An action's settings under the names that the qontinui library reads.
 *
 * Saved projects can hold a setting under another name, a target as a plain
 * string, or a key as the text placeholder that the special-keys menu inserts.
 * The library ignores or refuses all of these. The editor, the validators and
 * the exporter read every config through `toLibraryFields`.
 */

import { wholeNumber } from "./number-fields";

type Config = Record<string, unknown>;

const CLICK_NAMES = { hold_duration: "pressDuration" };
const BUTTON_NAMES = { button: "mouseButton" };

/** Stored name to library name, by action type. */
const RENAMED: Record<string, Record<string, string>> = {
  CLICK: CLICK_NAMES,
  DOUBLE_CLICK: CLICK_NAMES,
  RIGHT_CLICK: CLICK_NAMES,
  MOUSE_MOVE: { duration: "moveDuration" },
  MOUSE_DOWN: BUTTON_NAMES,
  MOUSE_UP: BUTTON_NAMES,
  DRAG: { from: "source", to: "destination", drag_duration: "dragDuration" },
  SCROLL: { amount: "clicks", smooth_scroll: "smooth" },
  TYPE: {
    typing_delay: "typeDelay",
    clear_before: "clearBefore",
    press_enter: "pressEnter",
  },
  RUN_WORKFLOW: { process: "workflowId" },
};

/** Library fields that refuse a fraction, and with it the whole action. */
const WHOLE_NUMBERS = [
  "pressDuration",
  "moveDuration",
  "dragDuration",
  "typeDelay",
  "clicks",
  "numberOfClicks",
  "maxWaitTime",
  "pollInterval",
];

/** Stored settings that the library has no counterpart for. */
const WITHOUT_COUNTERPART: Record<string, string[]> = {
  DRAG: ["smooth_movement"],
  SCROLL: ["scroll_duration"],
};

const TARGET_FIELDS = ["target", "source", "destination"];

/** Fields beside a string target that say more about it. */
const TARGET_DETAILS = [
  "x",
  "y",
  "imageId",
  "imageIds",
  "stateImageId",
  "stateId",
];

/** The special-keys menu's placeholders whose name differs from the library's. */
const KEY_NAMES: Record<string, string> = {
  "\n": "enter",
  "\t": "tab",
  " ": "space",
  "\b": "backspace",
  page_up: "pageup",
  page_down: "pagedown",
  meta: "win",
};

/** The target that a stored string names, or undefined for an unknown one. */
function fromTargetName(name: string, config: Config): Config | undefined {
  switch (name) {
    case "Last Find Result":
      return { type: "lastFindResult" };
    case "Current Position":
      return { type: "currentPosition" };
    case "Coordinates":
      return {
        type: "coordinates",
        coordinates: { x: Number(config.x) || 0, y: Number(config.y) || 0 },
      };
    case "StateImage":
    case "stateImage":
    case "image": {
      const imageIds = Array.isArray(config.imageIds) ? config.imageIds : [];
      const imageId = config.imageId || config.stateImageId;
      if (imageIds.length === 0 && !imageId && config.stateId) {
        return { type: "stateImage", stateId: config.stateId, imageIds: [] };
      }
      return withImageIds({ imageId, imageIds });
    }
    default:
      return undefined;
  }
}

/** An image target for the `imageIds`, or else the one `imageId`, given. */
function withImageIds({ imageId, imageIds }: Config): Config {
  const several = Array.isArray(imageIds) ? imageIds : [];
  const ids = several.length > 0 || !imageId ? several : [imageId];
  return { type: "image", imageIds: ids };
}

/** The library's target for one of the old type "StateImage". */
function fromOldStateImage(target: Config): Config {
  const { imageId, imageIds, stateImageId, ...rest } = target;
  const ids = withImageIds({ imageId: stateImageId || imageId, imageIds });
  return { ...rest, type: "stateImage", imageIds: ids.imageIds };
}

function convertTargets(config: Config): void {
  for (const field of TARGET_FIELDS) {
    const target = config[field];
    if (target === null) {
      delete config[field];
    } else if (typeof target === "string") {
      const named = fromTargetName(target, config);
      if (named) {
        config[field] = named;
        for (const detail of TARGET_DETAILS) delete config[detail];
      } else if (field === "destination") {
        config[field] = { type: "image", imageIds: [target] };
      }
    } else if ((target as Config | undefined)?.type === "StateImage") {
      config[field] = fromOldStateImage(target as Config);
    } else if (
      typeof target === "object" &&
      (target as Config).type === "image" &&
      "imageId" in (target as Config)
    ) {
      const { imageId, ...rest } = target as Config;
      config[field] = {
        ...rest,
        ...withImageIds({ imageId, imageIds: rest.imageIds }),
      };
    }
  }
}

/** The library's key names for a key or a combination from the menu. */
function toKeyNames(key: string): string[] {
  const placeholder = /^\{(.+)\}$/.exec(key)?.[1];
  if (placeholder === undefined) return [KEY_NAMES[key] ?? key];
  return placeholder
    .toLowerCase()
    .split("+")
    .map((name) => KEY_NAMES[name] ?? name);
}

/**
 * The fields that make a keyboard action use this key or combination. KEY_UP
 * has no modifiers of its own, so it lists them after the key.
 */
export function keyFields(type: string, key: string): Config {
  const names = toKeyNames(key);
  if (type === "KEY_UP") return { keys: names.reverse() };
  return {
    keys: names.slice(-1),
    modifiers: names.length > 1 ? names.slice(0, -1) : undefined,
  };
}

function convertKeys(type: string, config: Config): void {
  const { key } = config;
  delete config.key;
  const keys = Array.isArray(config.keys) ? (config.keys as string[]) : [];
  const only = keys.length > 1 ? undefined : (keys[0] ?? key);
  if (typeof only === "string" && only) {
    const { keys: names, modifiers } = keyFields(type, only);
    config.keys = names;
    if (modifiers) config.modifiers = modifiers;
  } else {
    config.keys = keys.flatMap(toKeyNames);
  }
}

/** A state's strings to type, which older projects hold in separate fields. */
function convertTextSource(config: Config): void {
  if (typeof config.textSource !== "string") return;
  const { textSource, selectedState } = config;
  delete config.textSource;
  if (textSource === "stateString" && selectedState) {
    config.textSource = {
      stateId: selectedState,
      stringIds: config.selectedStateStrings || [],
      useAll: config.useAllStateStrings || false,
    };
    // The library would type a leftover text instead of the strings
    delete config.text;
  }
  delete config.selectedState;
  delete config.selectedStateStrings;
  delete config.useAllStateStrings;
}

/**
 * A copy of the config in the library's fields. A value already stored under
 * the library's name wins over one under another name.
 */
export function toLibraryFields(type: string, stored: Config): Config {
  const config = { ...stored };
  for (const [name, libraryName] of Object.entries(RENAMED[type] ?? {})) {
    if (!(name in config)) continue;
    config[libraryName] ??= config[name];
    delete config[name];
  }
  for (const name of WITHOUT_COUNTERPART[type] ?? []) delete config[name];
  for (const name of WHOLE_NUMBERS) {
    if (name in config) config[name] = wholeNumber(config[name]);
  }

  if (typeof config.mouseButton === "string") {
    config.mouseButton = config.mouseButton.toUpperCase();
  }
  convertTargets(config);
  if (type === "VANISH") {
    if (config.image && !config.target) {
      config.target = withImageIds({ imageId: config.image });
    }
    delete config.image;
  }
  if (type === "KEY_PRESS" || type === "KEY_DOWN" || type === "KEY_UP") {
    convertKeys(type, config);
  }
  if (type === "TYPE") convertTextSource(config);
  return config;
}

/**
 * The config with every target that means any image of a state naming the
 * images of that state, as the library needs them. The list stays empty when
 * the state has none. In an exported file it is a fixed list: a project that
 * imports the file does not look for images added to the state later.
 */
export function withStateImages(
  config: Config,
  states: { id: string; stateImages?: { id: string }[] }[]
): Config {
  const filled = { ...config };
  for (const field of TARGET_FIELDS) {
    const target = config[field] as Config | undefined;
    if (target?.type !== "stateImage" || !target.stateId) continue;
    if (Array.isArray(target.imageIds) && target.imageIds.length > 0) continue;
    const state = states.find(({ id }) => id === target.stateId);
    const imageIds = new Set((state?.stateImages ?? []).map(({ id }) => id));
    filled[field] = { ...target, imageIds: [...imageIds] };
  }
  return filled;
}

/** The action with its config in the library's fields. */
export function withLibraryFields<
  A extends { type: string; config: Record<string, unknown> },
>(action: A): A {
  return { ...action, config: toLibraryFields(action.type, action.config) };
}

/**
 * One-line descriptions of mouse, keyboard and wait actions for action cards.
 */

import { toLibraryFields } from "./library-fields";

type Config = Record<string, unknown>;

/** An image's or a state's name, or null when none has the ID. */
type ItemName = (id: string) => string | null;

interface NamedItem {
  id: string;
  name: string;
}

/** Finds names among the states, their images and the image library. */
export function itemNameFinder(
  states: (NamedItem & { stateImages?: NamedItem[] })[],
  images: NamedItem[]
): ItemName {
  return (id) => {
    const found = [
      ...states.flatMap((state) => state.stateImages ?? []),
      ...images,
      ...states,
    ];
    const name = found.find((image) => image.id === id)?.name;
    return name?.replace(/\.(png|jpg|jpeg|gif|webp|svg)$/i, "") ?? null;
  };
}

function describeImages(target: Config, itemName: ItemName): string {
  const ids = (target.imageIds as string[] | undefined) ?? [];
  if (ids.length === 0 && target.stateId) {
    return `any image of ${itemName(String(target.stateId)) ?? "a state"}`;
  }
  if (ids.length === 0) return "an image (none selected)";
  const name = itemName(ids[0]!) ?? "image";
  return ids.length > 1 ? `${name} +${ids.length - 1} more` : name;
}

/** What a target is, by its type. */
function describeTarget(value: unknown, itemName: ItemName): string {
  if (typeof value !== "object" || value === null) return "target";
  const target = value as Config;
  // A drag can end at bare coordinates or a bare region
  const { x, y } = (target.coordinates ?? target) as Config;
  switch (target.type) {
    case "image":
    case "stateImage":
    case "StateImage":
      return describeImages(target, itemName);
    case "resultByImage":
      return itemName(String(target.imageId)) ?? "image";
    case "lastFindResult":
      return "last find result";
    case "currentPosition":
      return "current position";
    case "resultIndex":
      return `match ${Number(target.index ?? 0) + 1} of the last find`;
    case "allResults":
      return "all matches of the last find";
    case "text":
      return `text "${target.text ?? ""}"`;
    case "region":
      return "region";
    case "stateRegion":
      return "state region";
    case "stateLocation":
      return "state location";
    case "stateString":
      return "state string";
    case "coordinates":
      return `(${x}, ${y})`;
    default:
      if (target.width !== undefined) return "region";
      return x === undefined ? "target" : `(${x}, ${y})`;
  }
}

/** " at …" for a target, or nothing where the mouse already is. */
function atTarget(target: unknown, itemName: ItemName): string {
  return target ? ` at ${describeTarget(target, itemName)}` : "";
}

const KEY_LABELS: Record<string, string> = {
  win: "Win/Cmd",
  pageup: "Page Up",
  pagedown: "Page Down",
};

/** The keys of a keyboard action, such as "Ctrl + A", or "" for none. */
export function describeKeys(config: Config): string {
  const { modifiers, keys } = config as Record<string, string[] | undefined>;
  return [...(modifiers ?? []), ...(keys ?? [])]
    .map((key) => KEY_LABELS[key] ?? key.charAt(0).toUpperCase() + key.slice(1))
    .join(" + ");
}

const KEY_VERBS = {
  KEY_PRESS: "Press key",
  KEY_DOWN: "Hold key down",
  KEY_UP: "Release key",
};

/** How a click action clicks, such as "left click ×2". */
function describeClick(type: string, button: string, clicks: unknown): string {
  if (type === "DOUBLE_CLICK") {
    return button === "left"
      ? "Double click"
      : `Double click with the ${button} button`;
  }
  const verb = type === "RIGHT_CLICK" ? "Right click" : `${button} click`;
  return Number(clicks) > 1 ? `${verb} ×${clicks}` : verb;
}

export type InputActionType =
  | "CLICK"
  | "DOUBLE_CLICK"
  | "RIGHT_CLICK"
  | "MOUSE_MOVE"
  | "MOUSE_DOWN"
  | "MOUSE_UP"
  | "DRAG"
  | "SCROLL"
  | "VANISH"
  | keyof typeof KEY_VERBS;

export function summarizeInputAction(
  type: InputActionType,
  stored: Config,
  itemName: ItemName
): string {
  const config = toLibraryFields(type, stored);
  const button = String(config.mouseButton ?? "left").toLowerCase();

  switch (type) {
    case "CLICK":
    case "DOUBLE_CLICK":
    case "RIGHT_CLICK": {
      const verb = describeClick(type, button, config.numberOfClicks);
      const target = (config.target ?? { type: "currentPosition" }) as Config;
      const at = ["currentPosition", "coordinates"].includes(
        String(target.type)
      );
      return `${verb} ${at ? "at" : "on"} ${describeTarget(target, itemName)}`;
    }
    case "MOUSE_MOVE":
      return `Move mouse to ${describeTarget(config.target, itemName)}`;
    case "MOUSE_DOWN":
      return `Press ${button} button${atTarget(config.target, itemName)}`;
    case "MOUSE_UP":
      return `Release ${button} button${atTarget(config.target, itemName)}`;
    case "DRAG": {
      const to = config.removedImageTo
        ? `[REMOVED: ${config.removedImageTo}]`
        : describeTarget(config.destination, itemName);
      return `Drag from ${describeTarget(config.source, itemName)} to ${to}`;
    }
    case "SCROLL":
      return `Scroll ${config.direction ?? "down"} ${config.clicks || 3} clicks`;
    case "VANISH": {
      const what = config.removedImage
        ? `[REMOVED: ${config.removedImage}]`
        : describeTarget(config.target, itemName);
      return `Wait for ${what} to vanish`;
    }
    case "KEY_PRESS":
    case "KEY_DOWN":
    case "KEY_UP": {
      const keys = describeKeys(config);
      return keys ? `${KEY_VERBS[type]}: ${keys}` : "No key selected";
    }
  }
}

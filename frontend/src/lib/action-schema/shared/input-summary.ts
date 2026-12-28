/**
 * One-line descriptions of mouse, keyboard and wait actions for action cards.
 */

import { toLibraryFields } from "./library-fields";

type Config = Record<string, unknown>;

/** An image's name, or null when no image has the ID. */
type ImageName = (id: string) => string | null;

interface NamedItem {
  id: string;
  name: string;
}

/** Finds names among the images of the states and in the image library. */
export function imageNameFinder(
  states: { stateImages?: NamedItem[] }[],
  images: NamedItem[]
): ImageName {
  return (id) => {
    const found = [...states.flatMap((s) => s.stateImages ?? []), ...images];
    const name = found.find((image) => image.id === id)?.name;
    return name?.replace(/\.(png|jpg|jpeg|gif|webp|svg)$/i, "") ?? null;
  };
}

function describeImages(target: Config, imageName: ImageName): string {
  const ids = (target.imageIds as string[] | undefined) ?? [];
  if (ids.length === 0) return "an image (none selected)";
  const name = imageName(ids[0]!) ?? "image";
  return ids.length > 1 ? `${name} +${ids.length - 1} more` : name;
}

/** What a target is, by its type. */
function describeTarget(value: unknown, imageName: ImageName): string {
  if (typeof value !== "object" || value === null) return "target";
  const target = value as Config;
  // A drag can end at bare coordinates or a bare region
  const { x, y } = (target.coordinates ?? target) as Config;
  switch (target.type) {
    case "image":
    case "stateImage":
    case "StateImage":
      return describeImages(target, imageName);
    case "resultByImage":
      return imageName(String(target.imageId)) ?? "image";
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
function atTarget(target: unknown, imageName: ImageName): string {
  return target ? ` at ${describeTarget(target, imageName)}` : "";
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

const CLICK_VERBS = {
  DOUBLE_CLICK: "Double click",
  RIGHT_CLICK: "Right click",
};

export type InputActionType =
  | "CLICK"
  | keyof typeof CLICK_VERBS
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
  imageName: ImageName
): string {
  const config = toLibraryFields(type, stored);
  const button = String(config.mouseButton ?? "left").toLowerCase();

  switch (type) {
    case "CLICK":
    case "DOUBLE_CLICK":
    case "RIGHT_CLICK": {
      const verb = type === "CLICK" ? `${button} click` : CLICK_VERBS[type];
      const target = (config.target ?? { type: "currentPosition" }) as Config;
      const at = ["currentPosition", "coordinates"].includes(
        String(target.type)
      );
      return `${verb} ${at ? "at" : "on"} ${describeTarget(target, imageName)}`;
    }
    case "MOUSE_MOVE":
      return `Move mouse to ${describeTarget(config.target, imageName)}`;
    case "MOUSE_DOWN":
      return `Press ${button} button${atTarget(config.target, imageName)}`;
    case "MOUSE_UP":
      return `Release ${button} button${atTarget(config.target, imageName)}`;
    case "DRAG": {
      const to = config.removedImageTo
        ? `[REMOVED: ${config.removedImageTo}]`
        : describeTarget(config.destination, imageName);
      return `Drag from ${describeTarget(config.source, imageName)} to ${to}`;
    }
    case "SCROLL":
      return `Scroll ${config.direction ?? "down"} ${config.clicks || 3} clicks`;
    case "VANISH": {
      const what = config.removedImage
        ? `[REMOVED: ${config.removedImage}]`
        : describeTarget(config.target, imageName);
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

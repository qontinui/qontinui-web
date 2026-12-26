/**
 * The page side of the style gate's containment facts: which registered
 * element holds which, and the clip each one is painted through.
 *
 * The clip is measured by the UI Bridge SDK's own script
 * (`@qontinui/ui-bridge/vision/clip.global.js`), the measurement the in-tab
 * `no_clipping` evaluator reads, so the gate and the tab compare a child with
 * the same edges. The script comes from an exact-pinned, test-only alias of
 * the published package (`@qontinui/ui-bridge-clip` in package.json) because
 * the app's own SDK range predates it. Drop the alias once the app's range
 * covers 0.92.0.
 *
 * Both capture lanes, and `tests/e2e/style-gate-clip.spec.ts`, go through
 * `installClipMeasurer` + `measureElementHierarchy`.
 */

import { createRequire } from "node:module";
import type { BrowserContext, Page } from "@playwright/test";
import type { ElementClip, ElementHierarchy } from "./normalize";

const CLIP_SCRIPT_SPECIFIER = "@qontinui/ui-bridge-clip/vision/clip.global.js";

/**
 * Install the SDK's clip measurer on every document the target loads. Call it
 * before navigation. Resolving the script throws when the package is missing.
 */
export async function installClipMeasurer(
  target: Page | BrowserContext
): Promise<void> {
  await target.addInitScript({
    path: createRequire(__filename).resolve(CLIP_SCRIPT_SPECIFIER),
  });
}

/** Measure the hierarchy of a page `installClipMeasurer` was installed on. */
export function measureElementHierarchy(page: Page): Promise<ElementHierarchy> {
  return page.evaluate(collectElementHierarchy);
}

/**
 * Measure every registered element IN THE PAGE, in one synchronous pass.
 * Self-contained by construction (DOM globals only, no imports or module
 * state): `page.evaluate` serializes the function body.
 *
 * Snapshot ids are registry ids and the SDK writes none of them to the DOM, so
 * the nodes come from the registry the page's SDK publishes on `globalThis`.
 * Each node carries its id in a temporary attribute while the SDK's script
 * measures; the attribute is gone again when this returns or throws.
 *
 *   - `parent_id`: the id of the nearest ancestor that is registered itself
 *     (through an open shadow root to its host), or null. Unregistered
 *     wrappers are skipped, so the edge names something the snapshot can hold.
 *   - `clip`: the SDK's measurement, verbatim.
 *   - `bbox`: the box at that same moment. The snapshot's own is older, and
 *     the page may have scrolled or shifted since.
 *
 * An id with no node to measure gets no entry: one whose node has left the
 * document, and one drawn inside another element's node (`geometry`), whose
 * `element` is the shared host and not its own. The tab's evaluator measures
 * no clip for those either. Two ids on one node get the same facts.
 */
export function collectElementHierarchy(): ElementHierarchy {
  const attribute = "data-style-gate-id";
  interface RegistryEntry {
    id: string;
    element: unknown;
    geometry?: unknown;
  }
  const registry = (
    globalThis as unknown as Record<
      symbol,
      { getAllElements(): RegistryEntry[] } | null | undefined
    >
  )[Symbol.for("@qontinui/ui-bridge/globalRegistry")];
  if (!registry) {
    throw new Error(
      "[style-gate] the page has no UI Bridge registry, so no element can be measured"
    );
  }
  const measure = (
    window as unknown as {
      __uiBridgeMeasureClips?: (
        idAttribute: string
      ) => Record<string, ElementClip>;
    }
  ).__uiBridgeMeasureClips;
  if (typeof measure !== "function") {
    throw new Error(
      "[style-gate] the page has no __uiBridgeMeasureClips: the SDK's clip script did not load"
    );
  }

  // Every id a node answers to, the stamped one first.
  const idsOf = new Map<Element, string[]>();
  try {
    for (const { id, element, geometry } of registry.getAllElements()) {
      if (geometry || !(element instanceof Element) || !element.isConnected) {
        continue;
      }
      const ids = idsOf.get(element);
      if (ids) {
        ids.push(id);
        continue;
      }
      idsOf.set(element, [id]);
      element.setAttribute(attribute, id);
    }

    const clips = measure(attribute);
    const out: ElementHierarchy = {};
    for (const [node, ids] of idsOf) {
      const clip = clips[ids[0]!];
      if (!clip) continue;
      let parentId: string | null = null;
      let at: Element | null = node;
      while (at && parentId === null) {
        const root: Node = at.getRootNode();
        at =
          at.parentElement ?? (root instanceof ShadowRoot ? root.host : null);
        parentId = at ? (idsOf.get(at)?.[0] ?? null) : null;
      }
      const r = node.getBoundingClientRect();
      const bbox = { x: r.left, y: r.top, w: r.width, h: r.height };
      for (const id of ids) out[id] = { parent_id: parentId, clip, bbox };
    }
    return out;
  } finally {
    for (const node of idsOf.keys()) node.removeAttribute(attribute);
  }
}

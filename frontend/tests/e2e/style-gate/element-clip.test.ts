/**
 * Unit tests for `collectElementHierarchy` over the installed SDK's registry.
 *
 * jsdom lays nothing out, so the SDK's measurer is replaced by one that records
 * what it was shown. The real measurement is `../style-gate-clip.spec.ts`.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { getGlobalRegistry, type UIBridgeRegistry } from "@qontinui/ui-bridge";
import { collectElementHierarchy } from "./element-clip";

const win = window as unknown as {
  __uiBridgeMeasureClips?: (attribute: string) => Record<string, unknown>;
};

/** The slot the SDK publishes its registry in. */
const REGISTRY_SLOT = Symbol.for("@qontinui/ui-bridge/globalRegistry");
const clearRegistry = () => Reflect.deleteProperty(globalThis, REGISTRY_SLOT);

/** Every id stamped when the measurer ran, each clipped at its own index. */
const measure = vi.fn((attribute: string) =>
  Object.fromEntries(
    [...document.querySelectorAll(`[${attribute}]`)].map((el, i) => [
      el.getAttribute(attribute)!,
      { left: i },
    ])
  )
);

/** jsdom lays nothing out. */
const bbox = { x: 0, y: 0, w: 0, h: 0 };

let registry: UIBridgeRegistry;

/** Mount `html` and register each element under its DOM id. */
function mount(html: string): void {
  document.body.innerHTML = html;
  for (const el of document.querySelectorAll<HTMLElement>("[id]")) {
    registry.registerElement(el.id, el);
  }
}

const stamped = () => document.querySelectorAll("[data-style-gate-id]").length;

beforeEach(() => {
  clearRegistry();
  // The SDK creates and publishes it, so a moved slot fails these tests.
  registry = getGlobalRegistry();
  win.__uiBridgeMeasureClips = measure;
  measure.mockClear();
});

afterEach(() => {
  clearRegistry();
  delete win.__uiBridgeMeasureClips;
  document.body.innerHTML = "";
});

describe("collectElementHierarchy", () => {
  it("names the nearest registered ancestor and carries the clip verbatim", () => {
    mount(
      '<div id="root"><section><button id="child"></button></section></div>'
    );
    expect(collectElementHierarchy()).toEqual({
      root: { parent_id: null, clip: { left: 0 }, bbox },
      child: { parent_id: "root", clip: { left: 1 }, bbox },
    });
  });

  it("removes its attribute, also when the measurer throws", () => {
    mount('<button id="a"></button>');
    collectElementHierarchy();
    expect(stamped()).toBe(0);

    win.__uiBridgeMeasureClips = () => {
      expect(stamped()).toBe(1);
      throw new Error("measure failed");
    };
    expect(() => collectElementHierarchy()).toThrow("measure failed");
    expect(stamped()).toBe(0);
  });

  it("gives two ids on one node the same facts", () => {
    mount('<div id="root"><button id="a"></button></div>');
    registry.registerElement("alias", document.getElementById("a")!);
    const facts = collectElementHierarchy();
    expect(facts.alias).toEqual({ parent_id: "root", clip: { left: 1 }, bbox });
    expect(facts.a).toEqual(facts.alias);
  });

  it("crosses an open shadow root to the host", () => {
    mount('<div id="host"></div>');
    const root = document
      .getElementById("host")!
      .attachShadow({ mode: "open" });
    root.innerHTML = "<button></button>";
    registry.registerElement("inner", root.querySelector("button")!);
    win.__uiBridgeMeasureClips = () => ({ host: {}, inner: {} });
    expect(collectElementHierarchy().inner).toEqual({
      parent_id: "host",
      clip: {},
      bbox,
    });
  });

  it("does not measure a detached node or one drawn inside another's", () => {
    mount('<canvas id="canvas"></canvas><button id="gone"></button>');
    document.getElementById("gone")!.remove();
    vi.spyOn(registry, "getAllElements").mockReturnValue([
      // First, so that stamping it would take the canvas's own id away.
      {
        id: "drawn",
        element: document.getElementById("canvas")!,
        geometry: () => ({}),
      } as never,
      ...registry.getAllElements(),
    ]);
    expect(collectElementHierarchy()).toEqual({
      canvas: { parent_id: null, clip: { left: 0 }, bbox },
    });
  });

  it("throws without a registry", () => {
    clearRegistry();
    expect(() => collectElementHierarchy()).toThrow(/no UI Bridge registry/);
  });

  it("throws without the SDK's clip script", () => {
    delete win.__uiBridgeMeasureClips;
    expect(() => collectElementHierarchy()).toThrow(/clip script did not load/);
  });
});

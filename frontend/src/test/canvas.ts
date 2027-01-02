/**
 * jsdom lays nothing out, and React Flow draws no line between nodes it could
 * not measure. These stubs give every element a size, so that nodes, handles
 * and lines are all there. Call before each test, and undo with
 * `vi.unstubAllGlobals()` and `vi.restoreAllMocks()` after it.
 */

import { act, fireEvent } from "@testing-library/react";
import { vi } from "vitest";

export function stubCanvasLayout(): void {
  vi.stubGlobal(
    "ResizeObserver",
    class {
      constructor(private readonly callback: ResizeObserverCallback) {}
      observe(target: Element) {
        this.callback(
          [
            {
              target,
              contentRect: target.getBoundingClientRect(),
            } as ResizeObserverEntry,
          ],
          this as unknown as ResizeObserver
        );
      }
      unobserve() {}
      disconnect() {}
    }
  );
  vi.stubGlobal(
    "DOMMatrixReadOnly",
    class {
      m22 = 1;
    }
  );
  vi.spyOn(HTMLElement.prototype, "offsetWidth", "get").mockReturnValue(200);
  vi.spyOn(HTMLElement.prototype, "offsetHeight", "get").mockReturnValue(80);
}

export const canvasNode = (container: HTMLElement, id: string) =>
  container.querySelector<HTMLElement>(`.react-flow__node[data-id="${id}"]`);

/** Longer than any write the canvas might still hold back. */
export const settle = () =>
  act(() => new Promise<void>((resolve) => setTimeout(resolve, 200)));

/** Select a node and move it one grid step to the right, as the arrow key does. */
export async function moveNode(container: HTMLElement, id: string) {
  const element = canvasNode(container, id);
  if (!element) throw new Error(`no node ${id}`);
  fireEvent.click(element);
  await act(async () => {
    fireEvent.keyDown(element, { key: "ArrowRight" });
  });
  await settle();
}

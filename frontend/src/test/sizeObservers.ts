import { act } from "@testing-library/react";
import { vi } from "vitest";

/**
 * jsdom lays nothing out, so it never reports a new size. With this, a test
 * says when one has changed, and sees whether an element is still observed.
 */
export function followSizeObservers() {
  const observing = new Map<ResizeObserver, Set<Element>>();
  const callbacks = new Map<ResizeObserver, ResizeObserverCallback>();
  vi.stubGlobal(
    "ResizeObserver",
    class implements ResizeObserver {
      constructor(callback: ResizeObserverCallback) {
        callbacks.set(this, callback);
      }
      observe(element: Element) {
        observing.set(this, (observing.get(this) ?? new Set()).add(element));
      }
      unobserve(element: Element) {
        observing.get(this)?.delete(element);
      }
      disconnect() {
        observing.delete(this);
      }
    }
  );
  const observersOf = (element: Element) =>
    [...observing].flatMap(([observer, elements]) =>
      elements.has(element) ? [observer] : []
    );
  return {
    /** Tells those who observe this element that it has another size. */
    hasNewSize: (element: Element) =>
      act(() => {
        for (const observer of observersOf(element))
          callbacks.get(observer)!([], observer);
      }),
    isObserved: (element: Element) => observersOf(element).length > 0,
  };
}

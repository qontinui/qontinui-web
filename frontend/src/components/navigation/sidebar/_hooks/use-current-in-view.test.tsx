import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, render, screen } from "@testing-library/react";
import { useRef } from "react";

const path = vi.hoisted(() => ({ now: "/far" }));
vi.mock("next/navigation", () => ({ usePathname: () => path.now }));

import { useCurrentInView } from "./use-current-in-view";

const VIEW_HEIGHT = 500;
const TOP_OF: Record<string, number> = { "/near": 100, "/far": 2000 };

function Menu() {
  const nav = useRef<HTMLElement>(null);
  useCurrentInView(nav, "open");
  return (
    <div data-radix-scroll-area-viewport="" data-testid="viewport">
      <nav ref={nav}>
        {Object.keys(TOP_OF).map((route) => (
          <button
            key={route}
            data-route={route}
            aria-current={route === path.now ? "page" : undefined}
          >
            {route}
          </button>
        ))}
      </nav>
    </div>
  );
}

const viewport = () => screen.getByTestId("viewport");
/** A group that opens over some frames: the menu cannot scroll further yet. */
function growing() {
  let height = 600;
  let scrolled = 0;
  Object.defineProperties(viewport(), {
    scrollHeight: { get: () => (height = Math.min(2500, height + 200)) },
    scrollTop: {
      get: () => scrolled,
      set: (to: number) => (scrolled = Math.min(to, height - VIEW_HEIGHT)),
    },
  });
}
const frames = () => act(() => vi.advanceTimersByTimeAsync(300));

beforeEach(() => {
  path.now = "/far";
  vi.useFakeTimers();
  // jsdom lays nothing out: a 500 px window on a long menu.
  vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockImplementation(
    function (this: HTMLElement) {
      const route = this.dataset.route;
      const top = route
        ? (TOP_OF[route] ?? 0) - (viewport().scrollTop ?? 0)
        : 0;
      const height = route ? 30 : VIEW_HEIGHT;
      return { top, bottom: top + height, height } as DOMRect;
    }
  );
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

describe("useCurrentInView", () => {
  it("brings an entry below the edge into view and leaves the focus alone", async () => {
    render(<Menu />);
    await frames();
    const top = 2000 - viewport().scrollTop;
    expect(top).toBeGreaterThan(0);
    expect(top + 30).toBeLessThan(VIEW_HEIGHT);
    expect(document.body).toHaveFocus();
  });

  it("waits for a group that is still opening", async () => {
    render(<Menu />);
    growing();
    await act(() => vi.advanceTimersByTimeAsync(1000));
    expect(2000 - viewport().scrollTop + 30).toBeLessThan(VIEW_HEIGHT);
  });

  it("does not move for an entry already in view", async () => {
    path.now = "/near";
    render(<Menu />);
    await frames();
    expect(viewport().scrollTop).toBe(0);
  });

  it("follows a navigation, back up too", async () => {
    const { rerender } = render(<Menu />);
    await frames();
    path.now = "/near";
    rerender(<Menu />);
    await frames();
    expect(viewport().scrollTop).toBeLessThan(100);
  });

  it("leaves the menu to the operator once they scroll it", async () => {
    render(<Menu />);
    viewport().dispatchEvent(new Event("wheel"));
    await frames();
    expect(viewport().scrollTop).toBe(0);
  });

  it("does not pull the menu back after it was scrolled away", async () => {
    const { rerender } = render(<Menu />);
    await frames();
    viewport().scrollTop = 0;
    rerender(<Menu />);
    await frames();
    expect(viewport().scrollTop).toBe(0);
  });
});

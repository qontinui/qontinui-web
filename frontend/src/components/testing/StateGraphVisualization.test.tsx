/** The graph of the states a run went through, from its steps. */

import {
  createEvent,
  fireEvent,
  render,
  screen,
  within,
} from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TransitionResult } from "@/services/testing-service";
import { followSizeObservers } from "@/test/sizeObservers";

import { StateGraphVisualization } from "./StateGraphVisualization";

const step = (
  from_state: string,
  to_state: string,
  said: Partial<TransitionResult> = {}
): TransitionResult => ({
  id: `${from_state}-${to_state}-${Math.random()}`,
  test_run_id: "run",
  from_state,
  to_state,
  action_type: "click",
  action_name: "Go",
  status: "success",
  duration_ms: 120,
  error_message: null,
  executed_at: "2026-12-28T22:10:00Z",
  ...said,
});
const FAILED = { status: "failed" } as const;

const show = (steps: TransitionResult[]) =>
  render(<StateGraphVisualization steps={steps} />);

/** The states in the graph, and its arrows in the words below it. */
const states = () =>
  screen.queryAllByTestId("graph-state").map((node) => node.textContent);
const arrows = () =>
  screen.queryAllByText(/^From /).map((way) => way.textContent);
const drawnArrows = () => document.querySelectorAll(".react-flow__edge");

it("draws the states of the steps, and how often each way was gone", () => {
  show([
    step("Home", "Cart"),
    step("Cart", "Home"),
    step("Home", "Cart", FAILED),
    step("Home", "Cart"),
    step("Cart", "Paid", FAILED),
  ]);

  expect(
    screen.getByRole("heading", { name: "States this run went through" })
  ).toBeInTheDocument();
  expect(states()).toEqual(["Home", "Cart", "Paid"]);
  expect(arrows()).toEqual([
    "From Home to Cart: 3 times, 1 failed",
    "From Cart to Home: 1 time",
    "From Cart to Paid: 1 time, 1 failed",
  ]);
  expect(drawnArrows()).toHaveLength(3);
  // The words on the arrow itself.
  expect(screen.getByText("3 times, 1 failed")).toBeInTheDocument();
  expect(document.body).not.toHaveTextContent(/%|NaN/);
});

it("draws steps that arrive after the first drawing", () => {
  const { rerender } = show([]);
  expect(states()).toEqual([]);

  rerender(<StateGraphVisualization steps={[step("Home", "Cart")]} />);
  expect(states()).toEqual(["Home", "Cart"]);

  rerender(
    <StateGraphVisualization
      steps={[step("Home", "Cart"), step("Cart", "Paid")]}
    />
  );
  expect(states()).toEqual(["Home", "Cart", "Paid"]);
  expect(arrows()).toHaveLength(2);
});

it("keeps a state whose name looks like an arrow in one piece", () => {
  show([step("A -> B", "C"), step("A", "B -> C")]);

  expect(states()).toEqual(["A -> B", "C", "A", "B -> C"]);
  expect(arrows()).toEqual([
    "From A -> B to C: 1 time",
    "From A to B -> C: 1 time",
  ]);
});

it("draws a step that stays in its state", () => {
  show([step("Cart", "Cart"), step("Cart", "Cart")]);

  expect(states()).toEqual(["Cart"]);
  expect(arrows()).toEqual(["From Cart to Cart: 2 times"]);
  expect(drawnArrows()).toHaveLength(1);
});

it("draws a state without an arrow when a step recorded only one", () => {
  show([step("", "Home"), step("Cart", "")]);

  expect(states()).toEqual(["Home", "Cart"]);
  expect(arrows()).toEqual([]);
  expect(screen.queryByText("The arrows as text")).not.toBeInTheDocument();
});

it.each([
  ["no step recorded a state", [step("", "")]],
  ["there is no step", []],
  ["a step was skipped", [step("Home", "Cart", { status: "skipped" })]],
  ["a step is pending", [step("Home", "Cart", { status: "pending" })]],
  [
    "a look for an image found nothing",
    [step("Home", "Cart", { ...FAILED, action_type: "find", duration_ms: 0 })],
  ],
])("is not there when %s", (_why, steps) => {
  const { container } = show(steps);

  expect(container).toBeEmptyDOMElement();
});

describe("the box of the graph", () => {
  afterEach(() => {
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  const NAMES = ["Log in", "Start page", "Orders", "Order", "Lines", "Printed"];
  const chain = (names: string[]) =>
    names.slice(1).map((to, index) => step(names[index]!, to));
  const showIn = (width: number, names = NAMES) => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
    return show(chain(names));
  };
  const many = (count: number) =>
    Array.from({ length: count }, (_, index) => `State ${index + 1}`);
  const LARGER_THAN_BOX =
    "This graph is larger than its box. Drag it to see the rest.";
  const numbers = (text: string) =>
    [...text.matchAll(/-?[\d.]+/g)].map(([number]) => Number(number));

  /** The height of the box, the zoom, and the sides of the states in it. */
  function measure(container: HTMLElement) {
    const flow = container.querySelector(".react-flow")!;
    const [left, top, zoom] = numbers(
      container.querySelector<HTMLElement>(".react-flow__viewport")!.style
        .transform
    ) as [number, number, number];
    const sides = Array.from(
      container.querySelectorAll<HTMLElement>(".react-flow__node"),
      ({ style }) => {
        const [x, y] = numbers(style.transform) as [number, number];
        return {
          left: left + x * zoom,
          top: top + y * zoom,
          right: left + (x + parseFloat(style.width)) * zoom,
          bottom: top + (y + parseFloat(style.height)) * zoom,
        };
      }
    );
    return {
      height: parseFloat(flow.parentElement!.style.height),
      zoom,
      sides,
    };
  }

  it.each([
    ["a small screen", 926, NAMES],
    ["a large screen", 2206, NAMES],
    ["a small screen, with 7 states", 926, [..."ABCDEFG"]],
  ])("holds every state on %s", (_which, width, names) => {
    const { height, sides } = measure(showIn(width, names).container);

    expect(sides).toHaveLength(names.length);
    expect(Math.min(...sides.map(({ left }) => left))).toBeGreaterThan(0);
    expect(Math.min(...sides.map(({ top }) => top))).toBeGreaterThan(0);
    expect(Math.max(...sides.map(({ right }) => right))).toBeLessThan(width);
    expect(Math.max(...sides.map(({ bottom }) => bottom))).toBeLessThan(height);
    expect(screen.queryByText(LARGER_THAN_BOX)).not.toBeInTheDocument();
  });

  it.each([
    [12, 926],
    [30, 1400],
    [80, 926],
  ])(
    "begins at the first of %i states, large enough to read, on %i px",
    (count, width) => {
      const { height, zoom, sides } = measure(
        showIn(width, many(count)).container
      );

      expect(zoom).toBeGreaterThanOrEqual(0.8);
      expect(height).toBeLessThanOrEqual(640);
      expect(sides[0]!.left).toBeGreaterThan(0);
      expect(sides[0]!.top).toBeGreaterThan(0);
      expect(sides[0]!.right).toBeLessThan(width);
      expect(sides[0]!.bottom).toBeLessThan(height);
      expect(screen.getByText(LARGER_THAN_BOX)).toBeInTheDocument();
    }
  );

  it("shows all of 80 states when it is asked for the whole graph", async () => {
    const { container } = showIn(926, many(80));
    await userEvent.click(
      screen.getByRole("button", { name: "Show the whole graph" })
    );

    const { height, sides } = measure(container);
    expect(Math.min(...sides.map(({ left }) => left))).toBeGreaterThan(0);
    expect(Math.min(...sides.map(({ top }) => top))).toBeGreaterThan(0);
    expect(Math.max(...sides.map(({ right }) => right))).toBeLessThan(926);
    expect(Math.max(...sides.map(({ bottom }) => bottom))).toBeLessThan(height);
  });

  describe("when its width changes", () => {
    const flow = (container: HTMLElement) =>
      container.querySelector(".react-flow");
    const press = async (name: string) =>
      userEvent.click(screen.getByRole("button", { name }));

    function showAndNarrow(names = NAMES) {
      const { hasNewSize, isObserved } = followSizeObservers();
      const view = showIn(926, names);
      const box = flow(view.container)!.parentElement!;
      const become = (width: number) => {
        vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(
          width
        );
        hasNewSize(box);
      };
      return { ...view, become, isObserved: () => isObserved(box) };
    }

    it("is drawn for the new width", () => {
      const { container, become } = showAndNarrow();
      const tops = () =>
        new Set(measure(container).sides.map(({ top }) => top)).size;
      expect(tops()).toBe(6);

      become(2206);

      expect(tops()).toBe(1);
      expect(measure(container).height).toBeLessThan(200);
    });

    it("stays as it is when only a scrollbar has come or gone", () => {
      const { container, become } = showAndNarrow();
      const before = measure(container);

      become(911);
      expect(measure(container)).toEqual(before);
      become(926);
      expect(measure(container)).toEqual(before);
    });

    it("is drawn anew when many small changes have added up", () => {
      const { container, become } = showAndNarrow();
      const before = measure(container);

      become(916);
      become(906);

      expect(measure(container).sides[0]!.left).toBe(
        before.sides[0]!.left - 10
      );
    });

    it("keeps the zoom that the reader chose, and the focus on the button", async () => {
      const { container, become } = showAndNarrow();
      const drawing = flow(container);
      await press("Zoom In");
      const { zoom } = measure(container);
      expect(zoom).toBeGreaterThan(1);

      become(800);

      expect(measure(container).zoom).toBe(zoom);
      expect(flow(container)).toBe(drawing);
      expect(screen.getByRole("button", { name: "Zoom In" })).toHaveFocus();
    });

    it("keeps the whole graph in view for a reader who asked for it", async () => {
      const { container, become } = showAndNarrow(many(80));
      await press("Show the whole graph");

      become(700);

      const { sides } = measure(container);
      expect(Math.min(...sides.map(({ left }) => left))).toBeGreaterThan(0);
      expect(Math.max(...sides.map(({ right }) => right))).toBeLessThan(700);
      expect(Math.max(...sides.map(({ bottom }) => bottom))).toBeLessThan(640);
    });

    it("is not observed any more once it has left the page", () => {
      const { unmount, isObserved } = showAndNarrow();
      expect(isObserved()).toBe(true);

      unmount();

      expect(isObserved()).toBe(false);
    });
  });

  it("makes room for a step that arrives, and stays the same drawing", () => {
    const { container, rerender } = showIn(926, ["Home", "Cart"]);
    const drawing = container.querySelector(".react-flow");

    rerender(<StateGraphVisualization steps={chain(NAMES)} />);

    const { height, sides } = measure(container);
    expect(container.querySelector(".react-flow")).toBe(drawing);
    expect(Math.min(...sides.map(({ top }) => top))).toBeGreaterThan(0);
    expect(Math.max(...sides.map(({ bottom }) => bottom))).toBeLessThan(height);
  });

  it("leaves the wheel to the page", () => {
    const { container } = showIn(926);
    const before = measure(container);
    const pane = container.querySelector(".react-flow__pane")!;
    const turn = createEvent.wheel(pane, { deltaY: 100 });

    fireEvent(pane, turn);

    expect(turn.defaultPrevented).toBe(false);
    expect(measure(container)).toEqual(before);
  });

  it("has no tab stop but its buttons, and its arrows as text", async () => {
    const { container } = showIn(926);
    const stops: string[] = [];
    for (;;) {
      await userEvent.tab();
      const at = document.activeElement!;
      if (at === document.body) break;
      stops.push(at.getAttribute("aria-label") ?? at.textContent!);
    }

    // Else a screen reader says them twice.
    const arrows = [...container.querySelectorAll(".react-flow__edge")];
    expect(arrows).toHaveLength(5);
    for (const arrow of arrows)
      expect(arrow).toHaveAttribute("aria-hidden", "true");
    expect(stops).toEqual([
      "Zoom In",
      "Zoom Out",
      "Show the whole graph",
      "React Flow attribution",
    ]);
    // Those would say how to move and delete a state.
    expect(container.querySelector("[aria-describedby]")).toBeNull();
    expect(
      within(
        screen.getByText("The arrows as text").closest("details")!
      ).getAllByText(/^From /)
    ).toHaveLength(5);
  });

  it.each([926, 2206])("draws six states in full size at %i px", (width) => {
    expect(measure(showIn(width).container).zoom).toBe(1);
  });

  it("is as high as its graph needs, and never higher than 640 px", () => {
    const { container, unmount } = showIn(926, ["Home", "Cart", "Paid"]);
    expect(measure(container).height).toBeLessThan(200);
    unmount();

    const long = showIn(926, many(80));
    expect(measure(long.container).height).toBeLessThanOrEqual(640);
  });

  it("is dark, and has named buttons but no overview map", async () => {
    const { container } = showIn(926);

    expect(container.querySelector(".react-flow")).toHaveClass("dark");
    expect(container.querySelector(".react-flow__minimap")).toBeNull();
    expect(
      screen.getAllByRole("button").map((button) => button.ariaLabel)
    ).toEqual(["Zoom In", "Zoom Out", "Show the whole graph"]);
  });

  it("shows the whole graph again on request", async () => {
    const { container } = showIn(926);
    const before = measure(container);

    await userEvent.click(screen.getByRole("button", { name: "Zoom Out" }));
    expect(measure(container).zoom).toBeLessThan(1);
    await userEvent.click(
      screen.getByRole("button", { name: "Show the whole graph" })
    );

    expect(measure(container)).toEqual(before);
  });
});

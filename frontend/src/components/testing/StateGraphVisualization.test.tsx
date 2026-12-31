/** The graph of the states a run went through, from its steps. */

import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, describe, expect, it, vi } from "vitest";

import type { TransitionResult } from "@/services/testing-service";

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

/** What stands in the graph: each state, and each arrow with its name. */
const states = () =>
  screen.queryAllByTestId("graph-state").map((node) => node.textContent);
const arrows = () =>
  screen
    .queryAllByRole("group", { name: /^From / })
    .map((edge) => edge.getAttribute("aria-label"));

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
});

it("draws a state without an arrow when a step recorded only one", () => {
  show([step("", "Home"), step("Cart", "")]);

  expect(states()).toEqual(["Home", "Cart"]);
  expect(arrows()).toEqual([]);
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
  afterEach(() => vi.restoreAllMocks());

  const NAMES = ["Log in", "Start page", "Orders", "Order", "Lines", "Printed"];
  const showIn = (width: number, names = NAMES) => {
    vi.spyOn(Element.prototype, "clientWidth", "get").mockReturnValue(width);
    return show(names.slice(1).map((to, index) => step(names[index]!, to)));
  };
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
    ["a small screen, with 15 states", 926, [..."ABCDEFGHIJKLMNO"]],
  ])("holds every state on %s", (_which, width, names) => {
    const { height, sides } = measure(showIn(width, names).container);

    expect(sides).toHaveLength(names.length);
    expect(Math.min(...sides.map(({ left }) => left))).toBeGreaterThan(0);
    expect(Math.min(...sides.map(({ top }) => top))).toBeGreaterThan(0);
    expect(Math.max(...sides.map(({ right }) => right))).toBeLessThan(width);
    expect(Math.max(...sides.map(({ bottom }) => bottom))).toBeLessThan(height);
  });

  it.each([926, 2206])("draws six states in full size at %i px", (width) => {
    expect(measure(showIn(width).container).zoom).toBe(1);
  });

  it("is as high as its graph needs, and never higher than 640 px", () => {
    const { container, unmount } = showIn(926, ["Home", "Cart", "Paid"]);
    expect(measure(container).height).toBeLessThan(200);
    unmount();

    const long = showIn(926, [..."ABCDEFGHIJKLMNO"]);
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

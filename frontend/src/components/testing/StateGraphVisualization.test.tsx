/** The graph of the states a run went through, from its steps. */

import { render, screen } from "@testing-library/react";
import { expect, it } from "vitest";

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

/**
 * Two test runs side by side, from the API's answers to the screen: only what
 * the two runs recorded, and never the numbers of a pair chosen before.
 */

import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  api,
  FAILED_READS,
  OTHER_RUN_ID,
  renderWithQueries,
  RUN_ID,
} from "@/test/executionApiFixture";

vi.mock(
  "@/services/service-factory",
  () => import("@/test/executionApiFixture")
);

import { TestRunComparison } from "./TestRunComparison";

const THIRD_RUN_ID = "3c2b1a09-8f7e-4d6c-8b5a-0f1e2d3c4b5a";

const coverage = (coverage_percentage: number, states_total = 10) => ({
  coverage_percentage,
  states_covered: 8,
  states_total,
  transitions_covered: 0,
  transitions_total: 0,
});

type RecordedRun = Parameters<typeof api.record>[0];

/** Records the two runs and compares them. */
function compare(first: RecordedRun = {}, second: RecordedRun = {}) {
  const steps = [{}, {}];
  api.record({ run_name: "Order a book", ...first }, steps);
  api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp", ...second }, steps);
  return showPair();
}

const showPair = (second = OTHER_RUN_ID) =>
  renderWithQueries(<TestRunComparison run1Id={RUN_ID} run2Id={second} />);

/** The column of one of the two runs. */
const column = (label: "Baseline Run" | "Comparison Run") =>
  within(screen.getByText(label).parentElement!.parentElement!);

beforeEach(() => api.reset());

describe("two runs that were read", () => {
  it("stand with the status that was reported for each", async () => {
    compare({ status: "timeout" }, { status: "cancelled" });
    await screen.findByText("Order a book");

    expect(column("Baseline Run").getByText("Timed out")).toBeInTheDocument();
    expect(column("Comparison Run").getByText("Cancelled")).toBeInTheDocument();
  });

  it("show that a completed run has a failed step", async () => {
    api.record({ run_name: "Order a book" }, [{}, { status: "error" }]);
    api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp" }, [{}]);
    showPair();
    await screen.findByText("Order a book");

    expect(column("Baseline Run").getByText("Completed").className).toMatch(
      /red/
    );
    expect(
      column("Comparison Run").getByText("Completed").className
    ).not.toMatch(/red|green/);
  });

  it("differ where both have a number", async () => {
    compare(
      { coverage: coverage(80), duration_seconds: 65 },
      { coverage: coverage(85), duration_seconds: 100 }
    );
    await screen.findByText("Order a book");

    expect(column("Baseline Run").getByText("80.0%")).toBeInTheDocument();
    expect(column("Baseline Run").getByText("1m 5s")).toBeInTheDocument();
    expect(column("Comparison Run").getByText("85.0%")).toBeInTheDocument();
    expect(column("Comparison Run").getByText("(+5.0%)")).toBeInTheDocument();
    expect(column("Comparison Run").getByText("1m 40s")).toBeInTheDocument();
    expect(column("Comparison Run").getByText("(+35s)")).toBeInTheDocument();
    expect(screen.getByText("+5.00%")).toBeInTheDocument();
  });

  it.each([
    ["first", null, coverage(80)],
    ["second", coverage(80), null],
    // The runner does not know the total and sends 0.
    ["second, which sent a total of 0", coverage(80), coverage(0, 0)],
  ])(
    "do not differ in coverage without a total in the %s",
    async (_which, first, second) => {
      compare({ coverage: first }, { coverage: second });
      await screen.findByText("Order a book");

      expect(screen.getByText("80.0%")).toBeInTheDocument();
      expect(
        screen.getByText(/^States visited: \d \(total not recorded\)$/)
      ).toBeInTheDocument();
      expect(screen.queryByText("0.0%")).not.toBeInTheDocument();
      expect(screen.queryByText(/^\([+-]?\d+\.\d%\)$/)).not.toBeInTheDocument();
      expect(screen.queryByText("Coverage %")).not.toBeInTheDocument();
    }
  );

  it.each([
    ["first", null, 65],
    ["second", 65, null],
  ])(
    "do not differ in duration while the %s is not finished",
    async (_which, first, second) => {
      compare({ duration_seconds: first }, { duration_seconds: second });
      await screen.findByText("Order a book");

      expect(screen.getByText("not finished")).toBeInTheDocument();
      expect(screen.getByText("1m 5s")).toBeInTheDocument();
      expect(screen.queryByText("0m 0s")).not.toBeInTheDocument();
      expect(screen.queryByText(/^\([+-]?\d+s\)$/)).not.toBeInTheDocument();
    }
  );

  it("have no pass rate without a step", async () => {
    api.record({ run_name: "Order a book" });
    api.record({ id: OTHER_RUN_ID, run_name: "Order a lamp" }, [{}]);
    showPair();
    await screen.findByText("Order a book");

    expect(column("Baseline Run").getByText("no steps")).toBeInTheDocument();
    expect(column("Comparison Run").getByText("100.0%")).toBeInTheDocument();
  });
});

describe("two runs that cannot be shown", () => {
  it("are loading until both are read", () => {
    api.waitsFor = () => new Promise(() => {});
    compare();

    expect(screen.getByText("Loading…")).toBeInTheDocument();
  });

  it.each([
    ["nobody has", OTHER_RUN_ID],
    ["that is no run id", "latest"],
  ])("say that one was not found under an id %s", async (_which, id) => {
    api.record({ run_name: "Order a book" });
    showPair(id);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "One of the two runs was not found. The link may be wrong, the run may have been deleted, or its project may not be shared with you."
    );
    expect(screen.queryByRole("button")).not.toBeInTheDocument();
    expect(screen.queryByText("Order a book")).not.toBeInTheDocument();
  });

  it.each(FAILED_READS)("say why after a %s", async (reason, cause) => {
    api.failsWith = (path) =>
      path.includes(OTHER_RUN_ID) ? reason : undefined;
    compare();

    expect(await screen.findByRole("alert")).toHaveTextContent(
      `Couldn’t load one of the two runs.${cause}`
    );
  });

  it("are there after Try again", async () => {
    api.failsWith = () => 500;
    compare();
    const tryAgain = await screen.findByRole("button", { name: "Try again" });

    api.failsWith = () => undefined;
    await userEvent.click(tryAgain);

    expect(await screen.findByText("Order a book")).toBeInTheDocument();
    expect(screen.getByText("Order a lamp")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("stay under the notice when the next reading fails", async () => {
    const { client } = compare();
    await screen.findByText("Order a book");

    api.failsWith = () => 500;
    await act(() => client.refetchQueries());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load one of the two runs."
    );
    expect(screen.getByText("Order a book")).toBeInTheDocument();
    expect(screen.getByText("Order a lamp")).toBeInTheDocument();
  });
});

describe("another pair, chosen while one is on the page", () => {
  it("is loading, without the numbers of the pair before", async () => {
    const { rerender } = compare();
    await screen.findByText("Order a lamp");
    api.record({ id: THIRD_RUN_ID, run_name: "Order a chair" });
    let answer = () => {};
    const answered = new Promise<void>((resolve) => (answer = resolve));
    api.waitsFor = () => answered;

    rerender(<TestRunComparison run1Id={RUN_ID} run2Id={THIRD_RUN_ID} />);

    expect(screen.getByText("Loading…")).toBeInTheDocument();
    expect(screen.queryByText("Order a lamp")).not.toBeInTheDocument();

    await act(async () => answer());

    expect(await screen.findByText("Order a chair")).toBeInTheDocument();
    expect(screen.queryByText("Loading…")).not.toBeInTheDocument();
  });

  it("does not leave the pair before under a notice of its own", async () => {
    const { rerender } = compare();
    await screen.findByText("Order a lamp");

    rerender(<TestRunComparison run1Id={RUN_ID} run2Id={THIRD_RUN_ID} />);

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "One of the two runs was not found."
    );
    expect(screen.queryByText("Order a lamp")).not.toBeInTheDocument();
  });
});

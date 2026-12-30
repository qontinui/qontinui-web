/**
 * Two test runs side by side, from the API's answers to the screen: what the
 * later one broke, and never anything of a pair chosen before.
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

type RecordedRun = Parameters<typeof api.record>[0];
type Steps = Parameters<typeof api.record>[1];

/** Records two runs with these steps and compares them. */
function compare(
  earlier: Steps = [{}],
  later: Steps = [{}],
  said: RecordedRun = {}
) {
  api.record({ run_name: "Order a book" }, earlier);
  api.record(
    {
      id: OTHER_RUN_ID,
      run_name: "Order a lamp",
      started_at: "2026-12-30T08:00:00Z",
      ...said,
    },
    later
  );
  return showPair();
}

const showPair = (second = OTHER_RUN_ID) =>
  renderWithQueries(<TestRunComparison run1Id={RUN_ID} run2Id={second} />);

const head = (label: "The earlier run" | "The later run") =>
  within(screen.getByRole("region", { name: label }));
const list = (name: string) => screen.queryByRole("list", { name });

const failed = (action_name: string, error_message: string | null = null) => ({
  action_name,
  error_message,
  status: "failed" as const,
});

beforeEach(() => api.reset());

describe("two runs that were read", () => {
  it("stand with their status, and with the count of their failed steps", async () => {
    compare([{}, { status: "error" }], [{}], { status: "cancelled" });
    await screen.findByText("Order a lamp");

    const earlier = head("The earlier run");
    expect(earlier.getByText("Completed").className).toMatch(/red/);
    expect(earlier.getByText("1 failed of 2")).toBeInTheDocument();
    expect(earlier.getByRole("link")).toHaveAttribute(
      "href",
      `/testing/runs/${RUN_ID}`
    );
    const later = head("The later run");
    expect(later.getByText("Cancelled")).toBeInTheDocument();
    expect(later.getByText("0 failed of 1")).toBeInTheDocument();
  });

  it("list what broke, what still fails and what was repaired, in this order", async () => {
    compare(
      [
        { action_name: "Pay" },
        failed("Print", "Old"),
        failed("Log in", "Wrong key"),
      ],
      [
        failed("Pay", "No button"),
        failed("Print", "New"),
        { action_name: "Log in" },
        failed("Ship"),
      ]
    );
    await screen.findByText("Order a lamp");

    expect(
      screen.getAllByRole("list").map((one) => one.getAttribute("aria-label"))
    ).toEqual(["Broke", "Still fails", "Repaired"]);
    const [pay, ship] = within(list("Broke")!).getAllByRole("listitem");
    expect(pay).toHaveTextContent("Pay (click)");
    expect(pay).toHaveTextContent("No button");
    expect(pay).not.toHaveTextContent("New in the later run");
    expect(ship).toHaveTextContent("New in the later run");
    expect(ship).toHaveTextContent("No reason was recorded.");
    expect(list("Still fails")).toHaveTextContent("New");
    expect(list("Still fails")).not.toHaveTextContent("Old");
    expect(list("Repaired")).toHaveTextContent(
      "In the earlier run it failed with: Wrong key"
    );
  });

  it.each([
    [
      {},
      "The later run did not reach 2 steps. The first of them is “Pay (click)”.",
    ],
    [
      { status: "running" } as const,
      "The later run has not reached 2 steps yet. The first of them is “Pay (click)”.",
    ],
  ])("say where the later run ended: %j", async (said, sentence) => {
    compare(
      [
        { action_name: "Open" },
        { action_name: "Pay" },
        { action_name: "Leave" },
      ],
      [{ action_name: "Open" }],
      said
    );

    expect(await screen.findByText(sentence)).toBeInTheDocument();
    expect(
      screen.getByText(
        "Nothing broke among the steps that the later run reached."
      )
    ).toBeInTheDocument();
    expect(screen.queryByText("Nothing broke.")).not.toBeInTheDocument();
  });

  it("say that nothing broke, or that there is nothing to compare", async () => {
    const { unmount } = compare();
    expect(await screen.findByText("Nothing broke.")).toBeInTheDocument();
    unmount();

    compare([], []);
    expect(
      await screen.findByText("Neither of the two runs recorded a step.")
    ).toBeInTheDocument();
    expect(screen.queryByText("Nothing broke.")).not.toBeInTheDocument();
  });

  it("do not need their deficiencies", async () => {
    api.failsWith = (path) => (path.endsWith("/issues") ? 500 : undefined);
    compare();

    expect(await screen.findByText("Nothing broke.")).toBeInTheDocument();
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

    expect(await screen.findByText("Order a lamp")).toBeInTheDocument();
    expect(screen.queryByRole("alert")).not.toBeInTheDocument();
  });

  it("stay under the notice when the next reading fails", async () => {
    const { client } = compare();
    await screen.findByText("Order a lamp");

    api.failsWith = () => 500;
    await act(() => client.refetchQueries());

    expect(await screen.findByRole("alert")).toHaveTextContent(
      "Couldn’t load one of the two runs."
    );
    expect(screen.getByText("Order a lamp")).toBeInTheDocument();
  });
});

describe("another pair, chosen while one is on the page", () => {
  it("is loading, without the numbers of the pair before", async () => {
    const { rerender } = compare();
    await screen.findByText("Order a lamp");
    api.record({
      id: THIRD_RUN_ID,
      run_name: "Order a chair",
      started_at: "2026-12-31T08:00:00Z",
    });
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

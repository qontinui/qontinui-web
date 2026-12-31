/**
 * What both pages of a run have in common. Their test files call these with
 * the way to open the page.
 */

import "@testing-library/jest-dom/vitest";
import { focusManager } from "@tanstack/react-query";
import { act, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import { NO_STATE } from "@/components/testing/utils";
import { NO_CONNECTION_MESSAGE } from "@/services/http-client";
import { api, RUN_ID } from "@/test/executionApiFixture";

const RUN = `/api/v1/execution/runs/${RUN_ID}`;
const OPENED_AT = new Date(2026, 11, 28, 9, 14, 30);

const GOING = {
  status: "running",
  ended_at: null,
  duration_seconds: null,
} as const;

const reads = (path: string) =>
  api.requests.filter(({ pathname }) => pathname === path).length;

const steps = () =>
  within(screen.getByRole("list", { name: "Steps" }))
    .getAllByRole("listitem")
    .map((row) => /Step \d/.exec(row.textContent ?? "")?.[0]);

const wait = (seconds: number) =>
  act(() => vi.advanceTimersByTimeAsync(seconds * 1000));

const openTab = async (name: string | RegExp) =>
  userEvent.click(await screen.findByRole("tab", { name }));

/** The words for what a run found, and for the kinds of its steps. */
export function describeRunDetails(open: () => void) {
  it("names the severity and the status of a deficiency as the list does", async () => {
    api.record(
      {},
      [{}],
      [
        { title: "Total is wrong", severity: "high", status: "open" },
        { title: "Logo is missing", severity: "low", status: "resolved" },
      ]
    );
    open();
    await openTab(/^Deficiencies/);

    const list = await screen.findByRole("list", { name: "Deficiencies" });
    const [wrong, missing] = within(list).getAllByRole("listitem");
    expect(within(wrong!).getByText("High")).toBeInTheDocument();
    expect(within(wrong!).getByText("Open")).toBeInTheDocument();
    expect(within(missing!).getByText("Low")).toBeInTheDocument();
    expect(within(missing!).getByText("Resolved")).toBeInTheDocument();
  });

  it("says when it started as the lists do, without seconds", async () => {
    api.record({ started_at: "2025-11-03T08:05:40" });
    open();

    expect(await screen.findByText(/3 Nov 2025 08:05(?!:)/)).toBeVisible();
  });

  it("marks a state in red only when a visit to it failed", async () => {
    api.record({}, [
      { from_state: "Login", to_state: "Home" },
      { from_state: "Home", to_state: "Cart", status: "failed" },
    ]);
    open();
    await openTab(/^States$/);

    const list = await screen.findByRole("list", { name: "States" });
    expect(
      within(list)
        .getAllByText(/^Failed: /)
        .map((text) => [text.textContent, /text-red/.test(text.className)])
        .sort()
    ).toEqual([
      ["Failed: 0", false],
      ["Failed: 1", true],
    ]);
  });

  it("names the kind of a step in words", async () => {
    api.record({}, [{ action_type: "go_to_state" }, { action_type: "custom" }]);
    open();

    const list = await screen.findByRole("list", { name: "Steps" });
    const [first, second] = within(list).getAllByRole("listitem");
    expect(within(first!).getByText("Go to state")).toBeInTheDocument();
    expect(within(second!).getByText("Custom")).toBeInTheDocument();
  });
}

/** The graph stands in the tab that lists the states, and nowhere else. */
export function describeStateGraph(open: () => void) {
  const graph = () =>
    screen.queryByRole("heading", { name: "States this run went through" });

  describe("the state graph of a run", () => {
    it("is one click away from 501 steps, and nothing stands below them", async () => {
      api.record(
        {},
        Array.from({ length: 501 }, () => ({}))
      );
      open();
      const list = await screen.findByRole("list", { name: "Steps" });
      expect(within(list).getAllByRole("listitem")).toHaveLength(501);
      expect(graph()).not.toBeInTheDocument();
      const lastRow = within(list).getAllByRole("listitem").at(-1)!;
      expect(
        screen.getByRole("main").textContent!.endsWith(lastRow.textContent!)
      ).toBe(true);

      await openTab("States");

      expect(graph()).toBeInTheDocument();
      expect(
        screen
          .getAllByTestId("graph-state")
          .map(({ textContent }) => textContent)
      ).toEqual(["Home", "Cart"]);
      expect(screen.getByText("501 times")).toBeInTheDocument();
      // Above the list of states, which grows with the run.
      expect(
        graph()!.compareDocumentPosition(
          screen.getByRole("list", { name: "States" })
        )
      ).toBe(Node.DOCUMENT_POSITION_FOLLOWING);
      // What the page has read is not read again for the graph.
      expect(reads(`${RUN}/actions`)).toBe(2);
    });

    it("says without a connection that the steps could not be read", async () => {
      api.record({}, [{}]);
      api.failsWith = (path) =>
        path.endsWith("/actions") ? NO_CONNECTION_MESSAGE : undefined;
      open();
      await openTab("States");

      expect(
        await screen.findByText("Couldn’t load the steps.")
      ).toBeInTheDocument();
      expect(
        screen.getByText(/^This device has no internet connection/)
      ).toBeInTheDocument();
      expect(graph()).not.toBeInTheDocument();
      expect(screen.queryByText(NO_STATE)).not.toBeInTheDocument();
    });
  });
}

export function describeGoingRun(open: () => void) {
  describe("a run that is still going", () => {
    beforeEach(() => {
      vi.useFakeTimers({ now: OPENED_AT });
      vi.spyOn(console, "error").mockImplementation(() => {});
    });
    afterEach(() => {
      focusManager.setFocused(undefined);
      vi.useRealTimers();
    });

    it("shows a new step without a press, and when it was read", async () => {
      api.record(GOING, [{}]);
      open();
      await wait(2);
      expect(steps()).toEqual(["Step 1"]);
      expect(
        screen.getByText("Still going. Last read at 09:14:30.")
      ).toBeInTheDocument();

      api.record(GOING, [{}, {}]);
      await wait(10);

      expect(steps()).toEqual(["Step 1", "Step 2"]);
      expect(
        screen.getByText("Still going. Last read at 09:14:40.")
      ).toBeInTheDocument();
    });

    it("does not ask for its lists again while nothing is new", async () => {
      api.record(GOING, [{}], [{}]);
      open();
      await wait(32);

      expect(reads(RUN)).toBe(4);
      expect(reads(`${RUN}/actions`)).toBe(1);
      expect(reads(`${RUN}/issues`)).toBe(1);
    });

    it("shows its end and its last steps, and is then left alone", async () => {
      api.record(GOING, [{}]);
      open();
      await wait(2);
      expect(screen.getByText("Running")).toBeInTheDocument();

      api.record({ status: "failed", error_message: "The shop was closed" }, [
        {},
        {},
        {},
      ]);
      await wait(10);

      expect(screen.getByText("Failed")).toBeInTheDocument();
      expect(screen.queryByText("Running")).not.toBeInTheDocument();
      expect(screen.queryByText(/^Still going/)).not.toBeInTheDocument();
      expect(steps()).toEqual(["Step 1", "Step 2", "Step 3"]);

      const before = api.requests.length;
      await wait(60);
      expect(api.requests).toHaveLength(before);
    });

    it("keeps the steps and the old time when a read fails", async () => {
      api.record(GOING, [{}]);
      open();
      await wait(2);

      api.failsWith = () => 500;
      await wait(10);

      expect(screen.getByRole("alert")).toHaveTextContent(
        "Couldn’t load this run."
      );
      expect(steps()).toEqual(["Step 1"]);
      expect(
        screen.getByText("Still going. Last read at 09:14:30.")
      ).toBeInTheDocument();

      api.failsWith = () => undefined;
      await wait(10);
      expect(screen.queryByRole("alert")).not.toBeInTheDocument();
      expect(
        screen.getByText("Still going. Last read at 09:14:50.")
      ).toBeInTheDocument();
    });

    it("is not read in a window that nobody looks at", async () => {
      api.record(GOING, [{}]);
      open();
      await wait(2);

      focusManager.setFocused(false);
      await wait(60);

      expect(reads(RUN)).toBe(1);
    });
  });

  it("is not read every ten seconds when it had ended", async () => {
    vi.useFakeTimers({ now: OPENED_AT });
    try {
      api.record({}, [{}]);
      open();
      await wait(60);

      expect(steps()).toEqual(["Step 1"]);
      expect(screen.queryByText(/^Still going/)).not.toBeInTheDocument();
      expect(reads(RUN)).toBe(1);
    } finally {
      vi.useRealTimers();
    }
  });
}

/**
 * What both pages of a run do while the run is still going. Their test files
 * call this with the way to open the page.
 */

import "@testing-library/jest-dom/vitest";
import { focusManager } from "@tanstack/react-query";
import { act, screen, within } from "@testing-library/react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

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

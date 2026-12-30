import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { describe, expect, it } from "vitest";

import {
  countStepOutcomes,
  type RecordedStep,
} from "@/services/test-run-steps";
import type { TestRunStatus } from "@/services/testing-service";

import { RunStatusBadge } from "./RunStatusBadge";
import { runVerdict } from "./utils";

const step = (fields: Partial<RecordedStep> = {}): RecordedStep => ({
  status: "success",
  action_type: "click",
  duration_ms: 120,
  error_message: null,
  ...fields,
});

const renderBadge = (status: TestRunStatus, steps?: RecordedStep[]) =>
  render(
    <RunStatusBadge
      verdict={runVerdict({
        status,
        failed_steps: steps ? countStepOutcomes(steps).failed : null,
      })}
    />
  );

const WORDS = {
  completed: "Completed",
  failed: "Failed",
  timeout: "Timed out",
  cancelled: "Cancelled",
  running: "Running",
  paused: "Paused",
  pending: "Pending",
};
const STATUSES = Object.keys(WORDS) as TestRunStatus[];

describe("the badge of a run", () => {
  it.each(STATUSES)("says what was reported: %s", (status) => {
    renderBadge(status);

    expect(screen.getByText(WORDS[status])).toBeInTheDocument();
  });

  it.each(STATUSES)("has the colour of the status alone: %s", (status) => {
    renderBadge(status);

    const badge = screen.getByText(WORDS[status]);
    const isRed = status === "failed" || status === "timeout";
    expect(/red/.test(badge.className)).toBe(isRed);
    expect(/blue/.test(badge.className)).toBe(status === "running");
  });

  it.each(STATUSES)("is red when a step has failed: %s", (status) => {
    renderBadge(status, [step(), step({ status: "error" }), step()]);

    const badge = screen.getByText(WORDS[status]);
    expect(badge.className).toMatch(/red/);
    expect(badge.className).not.toMatch(/blue/);
  });

  it("is red when the one failed step is a find action", () => {
    renderBadge("completed", [
      step({ status: "failed", action_type: "find", duration_ms: 3000 }),
    ]);

    expect(screen.getByText("Completed").className).toMatch(/red/);
  });

  it("stays plain when a look for an image found nothing", () => {
    renderBadge("completed", [
      step({ status: "failed", action_type: "find", duration_ms: 0 }),
      step({ status: "skipped" }),
      step(),
    ]);

    expect(screen.getByText("Completed").className).not.toMatch(/red/);
  });

  it.each(STATUSES)("is never green: %s", (status) => {
    renderBadge(status, [step()]);

    expect(screen.getByText(WORDS[status]).className).not.toMatch(
      /green|success/
    );
  });

  it("says that Completed is not a verdict, also to the keyboard", async () => {
    renderBadge("completed");

    await userEvent.tab();

    expect(screen.getByText("Completed")).toHaveFocus();
    expect(await screen.findByRole("tooltip")).toHaveTextContent(
      "The run ended. A run that was stopped or ran out of time also reads “Completed” today."
    );
  });

  it("explains no other word", async () => {
    renderBadge("cancelled");

    await userEvent.tab();
    await userEvent.hover(screen.getByText("Cancelled"));

    expect(screen.queryByRole("tooltip")).not.toBeInTheDocument();
  });
});

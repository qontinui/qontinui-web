import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import type { RecordedStep } from "@/services/test-run-steps";

import { StepMark } from "./StepMark";

const step = (fields: Partial<RecordedStep> = {}): RecordedStep => ({
  status: "success",
  action_type: "click",
  duration_ms: 120,
  error_message: null,
  ...fields,
});

/** One look for an image that found nothing, as the runner records it. */
const look = step({ status: "failed", action_type: "find", duration_ms: 0 });

const colour = (container: HTMLElement) =>
  /text-(green|red)-500|text-muted-foreground/.exec(
    container.querySelector("svg")?.getAttribute("class") ?? ""
  )?.[0];

describe("the mark of a step", () => {
  it.each([
    [step(), "Succeeded", "text-green-500"],
    [step({ status: "failed" }), "Failed", "text-red-500"],
    [step({ status: "timeout" }), "Failed", "text-red-500"],
    [step({ status: "error" }), "Failed", "text-red-500"],
    // It is red because its find action failed, not because of one look.
    [{ ...look, duration_ms: 3000 }, "Failed", "text-red-500"],
    [step({ status: "skipped" }), "skipped", "text-muted-foreground"],
    [step({ status: "pending" }), "pending", "text-muted-foreground"],
    [look, "found nothing", "text-muted-foreground"],
  ])("%o has the word %s and the colour %s", (recorded, word, expected) => {
    const { container } = render(<StepMark step={recorded} />);

    expect(container).toHaveTextContent(new RegExp(`^${word}$`));
    expect(colour(container)).toBe(expected);
  });

  it.each([
    [look, "found nothing"],
    [step({ status: "skipped" }), "skipped"],
    [step({ status: "pending" }), "pending"],
  ])("shows everybody why %o is grey", (recorded, words) => {
    render(<StepMark step={recorded} />);

    expect(screen.getByText(words)).not.toHaveClass("sr-only");
    // Small text: `muted-foreground` has 4.1:1 on a row under the mouse.
    expect(screen.getByText(words)).toHaveClass("text-text-secondary");
  });

  it.each([
    [step(), "Succeeded"],
    [step({ status: "failed" }), "Failed"],
  ])("tells a screen reader what the picture of %o says", (recorded, word) => {
    render(<StepMark step={recorded} />);

    expect(screen.getByText(word)).toHaveClass("sr-only");
  });
});

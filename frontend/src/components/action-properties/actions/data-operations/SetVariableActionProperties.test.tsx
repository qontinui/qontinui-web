import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SetVariableActionProperties } from "./SetVariableActionProperties";
import type { Action } from "../../types";

const show = (valueSource?: Record<string, unknown>) =>
  render(
    <SetVariableActionProperties
      action={
        {
          id: "a",
          type: "SET_VARIABLE",
          config: { variableName: "x", valueSource },
        } as Action
      }
      updateConfig={vi.fn()}
      images={[]}
      states={[]}
      processes={[]}
    />
  );

describe("SetVariableActionProperties", () => {
  it("says that a stored target source is gone and another must be chosen", () => {
    show({ type: "target", target: { type: "currentPosition" } });

    expect(screen.getByRole("alert")).toHaveTextContent(
      "This action took its value from a target on the screen. That source no longer exists, so the action cannot run. Choose another source."
    );
    expect(screen.getByText("Choose a source")).toBeInTheDocument();
  });

  it("says nothing of it for a source that exists", () => {
    show({ type: "clipboard" });

    expect(screen.queryByRole("alert")).toBeNull();
    expect(screen.getByText("From Clipboard")).toBeInTheDocument();
  });
});

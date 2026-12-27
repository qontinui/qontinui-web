import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { PullDecisionRow, type PullDecisionRowData } from "./PullDecisionRow";

describe("PullDecisionRow", () => {
  it("shows no posture or rate line under a pull decision", () => {
    render(
      <PullDecisionRow
        expanded
        onToggle={() => {}}
        row={
          {
            resolution_id: "r1",
            repo: "qontinui-web",
            verdict: "pull",
            timing: "now",
            timing_evidence: { posture: "now_safe" },
          } as PullDecisionRowData
        }
      />
    );
    // The detail is open, so the line would be on screen if it still existed.
    expect(screen.getByText(/resolution id: r1/)).toBeInTheDocument();
    expect(screen.queryByTestId("coord-pull-decision-evidence")).toBeNull();
    expect(screen.queryByText(/posture/)).toBeNull();
  });
});

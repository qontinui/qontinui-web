import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";

import { ExtractionIdleNotice } from "./ExtractionIdleNotice";

const EMPTY = /No extraction results yet/;

describe("ExtractionIdleNotice", () => {
  it("shows why the history did not load, and does not call it empty", () => {
    render(
      <ExtractionIdleNotice
        historyError={new Error("Project p-1 not found")}
        isIdle
        iconColor="red"
      />
    );
    expect(screen.getByRole("alert")).toHaveTextContent(
      "Could not load the extraction history: Project p-1 not found"
    );
    expect(screen.queryByText(EMPTY)).toBeNull();
  });

  it("says there are no results only when idle", () => {
    const { rerender } = render(
      <ExtractionIdleNotice historyError={null} isIdle iconColor="red" />
    );
    expect(screen.getByText(EMPTY)).toBeInTheDocument();
    rerender(
      <ExtractionIdleNotice
        historyError={null}
        isIdle={false}
        iconColor="red"
      />
    );
    expect(screen.queryByRole("alert")).toBeNull();
  });
});

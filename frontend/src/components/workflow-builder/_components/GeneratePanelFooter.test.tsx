import React from "react";
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { GeneratePanelFooter } from "./GeneratePanelFooter";

/**
 * The style gate names these two buttons by id. Without an authored stamp the
 * SDK derives one from `title`, which carries the runtime refusal reason.
 */
describe("GeneratePanelFooter style-gate ids", () => {
  it.each([
    ["no refusal", null],
    ["a refusal", "Loading runners…"],
  ])("stamps both buttons with stable ids with %s", (_name, refusal) => {
    render(
      <GeneratePanelFooter
        canGenerate
        refusal={refusal}
        submittingAction={null}
        isBatchMode={false}
        batchPageCount={0}
        onGenerate={vi.fn()}
        onGenerateAndRun={vi.fn()}
      />
    );

    expect(screen.getByRole("button", { name: "Generate" })).toHaveAttribute(
      "data-ui-bridge-id",
      "workflow-builder.generate"
    );
    expect(
      screen.getByRole("button", { name: "Generate & Run" })
    ).toHaveAttribute("data-ui-bridge-id", "workflow-builder.generate-and-run");
  });
});

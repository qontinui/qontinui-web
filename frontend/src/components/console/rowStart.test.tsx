import { describe, expect, it } from "vitest";
import { render, screen } from "@testing-library/react";
import { HealthStrip } from "./HealthStrip";
import { RecordRow } from "./RecordRow";

describe("a row starts with what the thing is", () => {
  it("has no chip before the label when the page gives none", () => {
    const { container } = render(
      <RecordRow label="A plan" expanded={false} onToggle={() => {}} />
    );
    expect(screen.getByText("A plan")).toBeInTheDocument();
    expect(container.querySelector("[data-slot=badge]")).toBeNull();
  });
});

describe("HealthStrip with information only", () => {
  it("has a grey light, no traffic colour", () => {
    const { container } = render(
      <HealthStrip level="neutral" headline="41 findings" />
    );
    expect(container.innerHTML).not.toMatch(/(red|amber|emerald|green)-\d/);
    expect(container.querySelector(".bg-muted-foreground")).not.toBeNull();
  });
});

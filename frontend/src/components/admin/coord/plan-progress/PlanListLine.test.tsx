import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import { planLine, type PlanLine } from "./planLine";
import { PlanListLine } from "./PlanListLine";
import { NOW, row } from "./testData";

const show = (more: Partial<PlanLine> = {}, expanded = false) =>
  render(
    <PlanListLine
      line={{ ...planLine("stopped", row(), NOW), ...more }}
      expanded={expanded}
      onToggle={vi.fn()}
    />
  );
const row45 = "45rem]/record-row:hidden";

describe("a plan in a list", () => {
  it("says what is confirmed, and that a session is on it", () => {
    show({ atWork: true });
    const line = screen.getByTestId("coord-plan-line");
    expect(line).toHaveTextContent("1 of 4 phases");
    expect(line).toHaveTextContent("a session is on it");
  });

  it("names its repository beside the reason only where there is room", () => {
    const { unmount } = show();
    expect(screen.getByText("qontinui-coord")).toHaveClass("hidden");
    unmount();
    show({ reason: "" });
    expect(screen.getByText("qontinui-coord")).not.toHaveClass("hidden");
  });

  it("leaves no gap where it has no reason", () => {
    const { container, unmount } = show();
    expect(container.querySelector(`[class*="${row45}"]`)).not.toBeNull();
    unmount();
    const without = show({ reason: "" });
    expect(without.container.querySelector(`[class*="${row45}"]`)).toBeNull();
  });
});

describe("the opened line", () => {
  it("names the phases that are not confirmed and counts the rest", () => {
    show({ missing: ["Phase 2: The proof", "Phase 3"], missingMore: 4 }, true);
    expect(
      screen.getAllByRole("listitem").map((item) => item.textContent)
    ).toEqual(["Phase 2: The proof", "Phase 3", "4 more"]);
  });

  it("ends with the plan's own name, and leads to its page", () => {
    show({ slug: "2026-12-01-a-plan" }, true);
    expect(screen.getByText("2026-12-01-a-plan")).toBeInTheDocument();
    expect(screen.getByRole("link", { name: "Open the plan" })).toHaveAttribute(
      "href",
      "/admin/coord/subprojects/2026-12-01-a-plan"
    );
  });
});

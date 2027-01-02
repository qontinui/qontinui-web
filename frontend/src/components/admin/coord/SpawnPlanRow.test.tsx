/**
 * SpawnPlanRow — coord serves no `current_phase` on a work unit, so a row that
 * carries one anyway must not show it: not on the line, not in a `title`, and
 * not in the raw line of the detail.
 */

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";
import { SpawnPlanRow } from "./SpawnPlanRow";

// `CoordAdminOnly` reads `useAuth().isCoordAdmin`; unmocked it throws without
// a provider.
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ isCoordAdmin: true }),
}));

describe("SpawnPlanRow", () => {
  it("renders the expanded row without a stray `current_phase`", () => {
    const stray = {
      slug: "2026-08-16-a-plan",
      status: "in_progress",
      current_phase: "stray-7",
    };
    render(
      <SpawnPlanRow
        plan={stray}
        expanded
        onToggle={() => {}}
        onSpawn={() => {}}
      />
    );
    expect(screen.getByTestId("coord-spawn-plan-row")).toHaveTextContent(
      "a-plan"
    );
    // The detail is open, so the raw line is part of what is checked below.
    expect(
      screen.getByText(/work_unit slug: 2026-08-16-a-plan/)
    ).toBeInTheDocument();
    expect(document.body.innerHTML).not.toContain("stray-7");
  });
});

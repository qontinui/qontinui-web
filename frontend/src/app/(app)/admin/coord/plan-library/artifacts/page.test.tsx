/**
 * `/admin/coord/plan-library/artifacts` — the all-kinds artifact list keeps
 * every non-plan kind browsable now that `/admin/coord/plans` reads plans
 * only. The list owns its own test; this pins that it is here and linked.
 */

import { describe, expect, it, vi } from "vitest";
import type { ReactNode } from "react";
import { render, screen } from "@testing-library/react";

vi.mock("../_components/PlanLibraryList", () => ({
  PlanLibraryList: ({ between }: { between?: ReactNode }) => (
    <div data-testid="stub-artifact-list">{between}</div>
  ),
}));

vi.mock("../_components/LatestReports", () => ({
  LatestReports: () => <div data-testid="stub-latest-reports" />,
}));

vi.mock("../_hooks/useLatestReports", () => ({
  useLatestReports: () => ({
    readings: [{ state: "failed" }, { state: "none" }],
  }),
}));

import PlanLibraryArtifactsPage from "./page";

describe("/admin/coord/plan-library/artifacts", () => {
  it("renders the all-kinds list and links to plans and settings", () => {
    render(<PlanLibraryArtifactsPage />);
    expect(screen.getByTestId("stub-artifact-list")).toBeInTheDocument();
    expect(
      screen.getByTestId("plan-library-artifacts-health")
    ).toHaveTextContent("Could not be read");
    expect(screen.getByTestId("stub-latest-reports")).toBeInTheDocument();
    expect(
      screen.getByTestId("plan-library-artifacts-plans-link")
    ).toHaveAttribute("href", "/admin/coord/plans");
    expect(
      screen.getByTestId("plan-library-artifacts-settings-link")
    ).toHaveAttribute("href", "/admin/coord/plan-library/settings");
  });
});

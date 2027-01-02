/**
 * `/admin/coord/plan-library/settings` — the policy dials' and model routing's stable,
 * linkable home (plan
 * `2026-09-19-plan-library-cannot-answer-what-to-work-on-next` Design
 * decision 4b). The panels own their own tests; this pins that both are here.
 */

import { describe, expect, it, vi } from "vitest";
import { render, screen } from "@testing-library/react";

vi.mock("../_components/CapturePolicyPanel", () => ({
  CapturePolicyPanel: () => <div data-testid="stub-capture-policy" />,
}));
vi.mock("../_components/CitationBackfillPolicyPanel", () => ({
  CitationBackfillPolicyPanel: () => <div data-testid="stub-backfill-policy" />,
}));
vi.mock("../_components/ModelRoutingPanel", () => ({
  ModelRoutingPanel: () => <div data-testid="stub-model-routing" />,
}));

const tenantMock = vi.fn();
vi.mock("@/contexts/tenant-context", () => ({
  useOptionalTenant: () => tenantMock(),
}));

import PlanLibrarySettingsPage from "./page";

describe("/admin/coord/plan-library/settings", () => {
  it("names the project the two project settings are written to", () => {
    tenantMock.mockReturnValue({
      activeTenantId: "t2",
      tenants: [
        { id: "t1", slug: "one", name: "One" },
        { id: "t2", slug: "two", name: "Two" },
      ],
    });
    render(<PlanLibrarySettingsPage />);
    expect(
      screen.getByTestId("plan-library-settings-project")
    ).toHaveTextContent("For the project Two");
  });

  it("does not invent a name when the project is not known", () => {
    tenantMock.mockReturnValue(null);
    render(<PlanLibrarySettingsPage />);
    expect(
      screen.getByTestId("plan-library-settings-project")
    ).toHaveTextContent("For the selected project");
  });

  it("renders both policy dials, the model routing, and links back to the plan browser", () => {
    render(<PlanLibrarySettingsPage />);
    expect(screen.getByTestId("stub-capture-policy")).toBeInTheDocument();
    expect(screen.getByTestId("stub-backfill-policy")).toBeInTheDocument();
    expect(screen.getByTestId("stub-model-routing")).toBeInTheDocument();
    expect(
      screen.getByTestId("plan-library-settings-plans-link")
    ).toHaveAttribute("href", "/admin/coord/plans");
    expect(
      screen.getByTestId("plan-library-settings-artifacts-link")
    ).toHaveAttribute("href", "/admin/coord/plan-library/artifacts");
  });
});

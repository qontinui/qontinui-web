import { describe, expect, it } from "vitest";
import { devNavItems } from "@/components/navigation/sidebar/nav-items";
import { OVERVIEW_SECTIONS, findOverviewSection } from "./sections";

/**
 * The overview's pages are ONE list that the sidebar and the overview's own
 * sub-navigation are both built from (plan
 * `2026-11-07-interactive-stakeholder-reports-in-the-project-overview`
 * Phase 3): Reports is in it, after Objectives, and so in both.
 */
describe("the Reports section", () => {
  it("is listed after Objectives, as an available page", () => {
    const ids = OVERVIEW_SECTIONS.map((s) => s.id);
    expect(ids.indexOf("overview-reports")).toBe(
      ids.indexOf("overview-objectives") + 1
    );
    const reports = OVERVIEW_SECTIONS.find((s) => s.id === "overview-reports");
    expect(reports).toMatchObject({
      label: "Reports",
      route: "/overview/reports",
      available: true,
    });
  });

  it("owns the report pages, not the Summary", () => {
    expect(findOverviewSection("/overview/reports")?.id).toBe(
      "overview-reports"
    );
    expect(findOverviewSection("/overview/reports/platform-review")?.id).toBe(
      "overview-reports"
    );
  });

  it("is in the sidebar, in the same place", () => {
    const sidebar = devNavItems
      .filter((i) => i.id.startsWith("overview-"))
      .map((i) => i.id);
    expect(sidebar).toEqual(OVERVIEW_SECTIONS.map((s) => s.id));
    const item = devNavItems.find((i) => i.id === "overview-reports");
    expect(item?.route).toBe("/overview/reports");
    expect(item?.matchPrefix).toBe(true);
  });
});

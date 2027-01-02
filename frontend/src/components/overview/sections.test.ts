import { describe, expect, it } from "vitest";
import { devNavItems } from "@/components/navigation/sidebar/nav-items";
import {
  OVERVIEW_CLIENT_KEYS,
  OVERVIEW_ROOT,
  OVERVIEW_SECTIONS,
  findOverviewSection,
  rebaseOverviewHref,
  sectionHref,
} from "./sections";

const BASE = "/workspace/u/overview";

describe("the overview's sections, wherever it is mounted", () => {
  it("names exactly the eleven sections a customer's view can hide", () => {
    expect([...OVERVIEW_CLIENT_KEYS].sort()).toEqual(
      [
        "summary",
        "objectives",
        "reports",
        "timeline",
        "costs",
        "team",
        "risks",
        "diagrams",
        "documents",
        "wiki",
        "slides",
      ].sort()
    );
    for (const s of OVERVIEW_SECTIONS)
      expect(s.id).toBe(`overview-${s.clientKey}`);
  });

  it.each([OVERVIEW_ROOT, BASE])("finds each section under %s", (base) => {
    for (const section of OVERVIEW_SECTIONS) {
      expect(findOverviewSection(sectionHref(section, base), base)?.id).toBe(
        section.id
      );
    }
    expect(findOverviewSection(`${base}/timeline`, base)?.clientKey).toBe(
      "timeline"
    );
    expect(findOverviewSection(`${base}/documents/d1`, base)?.clientKey).toBe(
      "documents"
    );
  });

  it("does not let the Summary claim the pages below it", () => {
    expect(findOverviewSection(BASE, BASE)?.clientKey).toBe("summary");
    expect(findOverviewSection(`${BASE}/nowhere`, BASE)).toBeUndefined();
    // Nor one section another whose name it begins.
    expect(findOverviewSection(`${BASE}/teamwork`, BASE)).toBeUndefined();
    // Nor this mount a page of the other one.
    expect(findOverviewSection("/overview/timeline", BASE)).toBeUndefined();
  });

  it("keeps the console's addresses", () => {
    expect(OVERVIEW_SECTIONS.map((s) => sectionHref(s, OVERVIEW_ROOT))).toEqual(
      [
        "/overview",
        "/overview/objectives",
        "/overview/reports",
        "/overview/timeline",
        "/overview/financials",
        "/overview/team",
        "/overview/risks",
        "/overview/diagrams",
        "/overview/documents",
        "/overview/wiki",
        "/overview/slides",
      ]
    );
  });

  it("moves an address written for the console, and no other", () => {
    expect(rebaseOverviewHref("/overview/wiki/x?a=1#b", BASE)).toBe(
      `${BASE}/wiki/x?a=1#b`
    );
    expect(rebaseOverviewHref("/overview", BASE)).toBe(BASE);
    expect(rebaseOverviewHref("/overviews/x", BASE)).toBe("/overviews/x");
    expect(rebaseOverviewHref("https://a.test/overview/x", BASE)).toBe(
      "https://a.test/overview/x"
    );
    expect(rebaseOverviewHref("/overview/wiki/x", OVERVIEW_ROOT)).toBe(
      "/overview/wiki/x"
    );
  });
});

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
      route: "/reports",
      available: true,
    });
  });

  it.each([OVERVIEW_ROOT, BASE])(
    "owns the report pages under %s, not the Summary",
    (base) => {
      expect(findOverviewSection(`${base}/reports`, base)?.id).toBe(
        "overview-reports"
      );
      expect(
        findOverviewSection(`${base}/reports/platform-review`, base)?.id
      ).toBe("overview-reports");
    }
  );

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

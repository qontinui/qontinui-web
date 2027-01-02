import { describe, expect, it } from "vitest";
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
        "timeline",
        "costs",
        "team",
        "risks",
        "diagrams",
        "style",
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
        "/overview/timeline",
        "/overview/financials",
        "/overview/team",
        "/overview/risks",
        "/overview/diagrams",
        "/overview/style",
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

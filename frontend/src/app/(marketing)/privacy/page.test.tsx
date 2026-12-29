import { render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { metadata as marketingMetadata } from "../layout";
import PrivacyPolicy from "./page";

// The Overview tells a reader what the product is before the notice says what
// it does with their data, so it must describe the product the site sells.
// The marketing layout's metadata carries that positioning (written from the
// served intent documents). POSITIONING is checked against BOTH the layout
// title and the Overview: a layout retitle fails here, and updating this
// constant to the new positioning then fails until the Overview says it too
// (plan
// 2026-12-07-the-privacy-page-overview-describes-qontinui-as-browser-and-desktop-automation,
// D4).
const POSITIONING = "Software Factory";

describe("privacy page Overview", () => {
  it("names the open-source software factory and its AI agents, not automation", () => {
    render(<PrivacyPolicy />);
    const overview = screen.getByTestId("privacy-overview-section");
    expect(overview.textContent).toContain("open-source software factory");
    expect(overview.textContent).toContain("AI agents");
    expect(overview.textContent).not.toMatch(/automation/i);
  });

  it("follows the marketing layout's positioning", () => {
    expect(marketingMetadata.title).toEqual(
      expect.stringContaining(POSITIONING)
    );
    render(<PrivacyPolicy />);
    expect(
      screen.getByTestId("privacy-overview-section").textContent?.toLowerCase()
    ).toContain(POSITIONING.toLowerCase());
  });

  it("is dated, in YYYY-MM-DD form, after the automation-era 2026-06-03", () => {
    render(<PrivacyPolicy />);
    const line = screen.getByText(/Last updated:/).textContent ?? "";
    expect(line).toMatch(/^Last updated: \d{4}-\d{2}-\d{2}$/);
    // ISO dates sort as strings, so this also holds for a later sibling date.
    expect(line.slice("Last updated: ".length) > "2026-06-03").toBe(true);
  });
});

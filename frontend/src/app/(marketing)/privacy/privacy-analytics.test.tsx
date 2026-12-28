import { render, screen } from "@testing-library/react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
import { isMarketingAnalyticsPath } from "@/lib/marketing-analytics-paths";
import PrivacyPolicy from "./page";

// /privacy names what still runs on the public pages, in the PR that changes
// where it runs (plan
// `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`,
// Phase 1, D8).
describe("/privacy analytics notice", () => {
  const markup = renderToStaticMarkup(<PrivacyPolicy />);

  // The site left Vercel and its Web Analytics (plan
  // `2026-12-17-frontend-moves-off-vercel-onto-nilan-behind-the-tunnel`), so
  // the notice names no Vercel processor and no second analytics company.
  it("the privacy page names no Vercel processor", () => {
    expect(markup).not.toMatch(/vercel/i);
    expect(markup.replace(/\s+/g, " ")).toContain(
      "load analytics from one other company, Google"
    );
  });

  // Every request to the site passes through Cloudflare's edge and tunnel.
  it("the privacy page says Cloudflare carries the traffic and processes IP addresses", () => {
    expect(markup.replace(/\s+/g, " ")).toContain(
      "Cloudflare, Inc. carries the traffic between your browser and this site, and so processes your IP address."
    );
  });

  it("the privacy page names Google Analytics while it runs", () => {
    expect(markup).toContain("Google Analytics");
  });

  // The marketing header's Sign In opens the dialog on every public page
  // (`components/marketing/header.tsx`), not only on the home page.
  it("the privacy page says Sign In opens over any public page, not only the home page", () => {
    const text = markup.replace(/\s+/g, " ");
    expect(text).toContain("Sign In button at the top of our public pages");
    expect(text).not.toContain("Sign In button on the home page");
  });

  it("the privacy page says GPC and Do Not Track do not turn off the analytics", () => {
    expect(markup.replace(/\s+/g, " ")).toContain(
      "does not use them to turn off Google Analytics"
    );
  });
});

// The sign-up page's own notice (`/privacy#proposals`): what is stored, who
// handles it on the way, and which analytics a visitor meets there.
describe("/privacy project proposals notice", () => {
  const notice = () => {
    render(<PrivacyPolicy />);
    const section = screen.getByTestId("privacy-proposals-section");
    expect(section.id).toBe("proposals");
    return (section.textContent ?? "").replace(/\s+/g, " ");
  };

  it("names everything the form and the server keep", () => {
    const text = notice();
    for (const what of [
      "your name",
      "your email address",
      "your company",
      "the proposal itself",
      "internet (IP) address",
      "the browser it was sent from",
    ]) {
      expect(text, what).toContain(what);
    }
  });

  it("names every company a proposal passes on its way to us", () => {
    const text = notice();
    for (const company of ["Cloudflare", "Amazon Web Services", "Google"]) {
      expect(text, company).toContain(company);
    }
  });

  it("says how long it is kept, here and in the visitor's browser", () => {
    const text = notice();
    expect(text).toContain("until you ask us to delete it");
    expect(text).toMatch(
      /deleted when you send the proposal, and normally when you close the tab/
    );
  });

  it("says where analytics run, as the pages really load them", () => {
    const text = notice();
    expect(text).toContain("No analytics run on the sign-up page.");
    expect(isMarketingAnalyticsPath("/signup")).toBe(false);
    expect(text).toContain("Google Analytics does run on the home page");
    expect(isMarketingAnalyticsPath("/")).toBe(true);
  });
});

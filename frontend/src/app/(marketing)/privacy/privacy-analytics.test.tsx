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

  it("the privacy page names Vercel Web Analytics", () => {
    expect(markup).toContain("Vercel Web Analytics");
  });

  it("the privacy page names Google Analytics while it runs", () => {
    expect(markup).toContain("Google Analytics");
  });

  // What Google's own script sent from these pages, with the site's measurement
  // id, when every message was caught on the way, also while somebody typed in
  // the home page's two forms. The location is not in a message: Google derives it.
  it("the privacy page names what Google Analytics was seen to send, and the location it derives", () => {
    render(<PrivacyPolicy />);
    const text = (document.body.textContent ?? "").replace(/\s+/g, " ");
    expect(text).toContain(
      "It sends Google these identifiers and how many visits you have made, the address and the title of the page, the referring page, how long you look at the page, whether you scroll down nearly to its end, which links to other sites you click, and that you start or submit a form on the home page, but not what you write in it. It also sends your browser, operating system, screen size and language. From your IP address, Google works out an approximate location."
    );
  });

  // The marketing header's Sign In opens the dialog on every public page
  // (`components/marketing/header.tsx`), not only on the home page.
  it("the privacy page says Sign In opens over any public page, not only the home page", () => {
    const text = markup.replace(/\s+/g, " ");
    expect(text).toContain("Sign In button at the top of our public pages");
    expect(text).not.toContain("Sign In button on the home page");
  });

  it("the privacy page counts the game among the pages with analytics, as it really loads them, and says what becomes of a game", () => {
    const text = markup.replace(/\s+/g, " ");
    expect(text).toContain(
      "the home page, the product pages, the game, and the legal pages — load analytics"
    );
    expect(isMarketingAnalyticsPath("/play")).toBe(true);
    expect(text).toContain(
      "The game keeps your decisions in this browser tab. They are not sent to us."
    );
    expect(text).toContain("Last updated: 2027-01-01");
  });

  it("the privacy page says GPC and Do Not Track do not turn off the analytics", () => {
    expect(markup).toContain(
      "does not use them to turn off either analytics service"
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

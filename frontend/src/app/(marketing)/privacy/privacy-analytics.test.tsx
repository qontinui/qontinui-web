import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it } from "vitest";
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

  // The marketing header's Sign In opens the dialog on every public page
  // (`components/marketing/header.tsx`), not only on the home page.
  it("the privacy page says Sign In opens over any public page, not only the home page", () => {
    const text = markup.replace(/\s+/g, " ");
    expect(text).toContain("Sign In button at the top of our public pages");
    expect(text).not.toContain("Sign In button on the home page");
  });

  it("the privacy page says GPC and Do Not Track do not turn off the analytics", () => {
    expect(markup).toContain(
      "does not use them to turn off either analytics service"
    );
  });
});

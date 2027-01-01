/**
 * E2E tests for Dashboard pages
 *
 * Pages tested:
 * - /analytics - Standalone page (auth-gated only); the heading is just
 *   "Analytics" — there is no "Analytics Dashboard" copy and no
 *   "Back to Dashboard" button on this page.
 *
 * The /dashboard route itself is a redirect-only stub (to /build/workflows or
 * /tools/visual-automation depending on product mode), so it has no tests.
 */

import { test, expect } from "../fixtures";

test.describe("Analytics Page", () => {
  test("loads without errors and shows heading", async ({ page }) => {
    await page.goto("/analytics");
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-analytics.png",
      fullPage: true,
    });

    // Should not have 500 error
    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    // The heading is "Analytics" (not "Analytics Dashboard" — that copy
    // belongs to the workflow-analytics component on a different page).
    await expect(page.locator("h1:has-text('Analytics')").first()).toBeVisible({
      timeout: 15000,
    });
  });

  test("shows metric cards area", async ({ page }) => {
    await page.goto("/analytics");
    await page.waitForLoadState("domcontentloaded");

    // Verify metric card titles are present (the first read auto-waits for
    // loading to finish)
    await expect(page.getByText("Total Projects").first()).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText("Storage Used").first()).toBeVisible();
  });

  // Removed: "has back to dashboard button" — /analytics has no
  // "Back to Dashboard" control. The page header is just an h1 + the user's
  // name/email, and the body renders metric cards only.
});

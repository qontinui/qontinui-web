/**
 * E2E tests for Dashboard pages
 *
 * Pages tested:
 * - /project-dashboard - Renders the DashboardContent (mock data); does NOT
 *   wrap in <RequireProject> so no `?project=` query param is required. The
 *   page heading is "Project Dashboard" and exposes Overview/Resources/Health
 *   tabs plus metric cards (Total Workflows, Total States, Total Images,
 *   Total Transitions) and a "Project Health Score" panel.
 *
 * The /dashboard route itself is a redirect-only stub (to /build/workflows or
 * /tools/visual-automation depending on product mode), so it has no tests.
 */

import { test, expect } from "../fixtures";
import { gotoWithRetry } from "../helpers/network-retry";

test.describe("Project Dashboard Page", () => {
  test("loads without errors and shows heading", async ({ page }) => {
    await page.goto("/project-dashboard");
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-project-dashboard.png",
      fullPage: true,
    });

    // Should not have 500 error
    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    // Verify the Project Dashboard heading is present
    await expect(page.getByText("Project Dashboard").first()).toBeVisible({
      timeout: 15000,
    });
  });

  test("shows metric cards and resource overview tabs", async ({ page }) => {
    // firefox occasionally hits ERR_CONNECTION_REFUSED on the first
    // goto of this test under CI load (browser-init timing window).
    await gotoWithRetry(page, "/project-dashboard");
    await page.waitForLoadState("domcontentloaded");

    // Verify metric cards are visible (rendered by MetricsOverview).
    await expect(page.getByText("Total Workflows")).toBeVisible({
      timeout: 15000,
    });
    await expect(page.getByText("Total States")).toBeVisible();
    await expect(page.getByText("Total Images")).toBeVisible();
    await expect(page.getByText("Total Transitions")).toBeVisible();

    // Verify main content tabs exist (DashboardContent has six tabs; the
    // first three are asserted as a representative sample).
    await expect(page.getByText("Overview").first()).toBeVisible();
    await expect(page.getByText("Resources").first()).toBeVisible();
    await expect(page.getByText("Health").first()).toBeVisible();
  });

  test("shows project health score section", async ({ page }) => {
    await page.goto("/project-dashboard");
    await page.waitForLoadState("domcontentloaded");

    // Project Health Score card should be visible
    await expect(page.getByText("Project Health Score").first()).toBeVisible({
      timeout: 15000,
    });

    // Health score label should show (Excellent, Good, Fair, Poor, or Critical
    // — see HealthScoreGauge.getScoreLabel).
    const healthLabel = page.getByText(/(Excellent|Good|Fair|Poor|Critical)/);
    await expect(healthLabel.first()).toBeVisible();
  });
});

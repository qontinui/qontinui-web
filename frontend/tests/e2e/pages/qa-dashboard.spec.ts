/**
 * E2E tests for QA Dashboard pages
 *
 * Pages covered:
 * - /qa-dashboard (main dashboard with view selector)
 * - /qa-dashboard/runs (all test runs list)
 * - /qa-dashboard/runs/[id] (individual run detail)
 * - /qa-dashboard/coverage (coverage trends and stats)
 * - /qa-dashboard/deficiencies (deficiency management)
 * - /qa-dashboard/compare (side-by-side run comparison)
 *
 * No fixed sleeps. Every wait here is an auto-waiting assertion on the state
 * the test then checks, or a bounded `waitFor(...).catch(() => null)` in
 * front of a read the test already tolerated — never a `waitForTimeout(N)`
 * followed by a non-waiting read, which asserts on wall-clock. Timeouts are
 * the replaced sleep × 3, floor 5 s.
 * Plan: 2026-09-05-web-e2e-fixed-sleeps-red-main-one-test-at-a-time.
 */

import { test, expect } from "../fixtures";
import { TEST_PROJECT_ID } from "../test-project";

// `/qa-dashboard/*` pages wrap in <RequireProject>, except the two named
// below; the URL `?project=` param is the cheapest way to mark the project as
// selected (`src/components/require-project.tsx:37`). Backed by the
// seeded test project (`backend/tests/utils/seed_test_project.py`).
//
// The run detail page has no `?project=`: the run itself says which project it
// belongs to, so the page must open without a selected one.
//
// The `/compare` route uses a different param name (`project_id`,
// underscored) which it reads directly with `searchParams.get`.
const QA_URL = `/qa-dashboard?project=${TEST_PROJECT_ID}`;
const QA_RUNS_URL = `/qa-dashboard/runs?project=${TEST_PROJECT_ID}`;
const QA_RUN_DETAIL_URL = "/qa-dashboard/runs/non-existent-id-12345";
const QA_COVERAGE_URL = `/qa-dashboard/coverage?project=${TEST_PROJECT_ID}`;
const QA_DEFICIENCIES_URL = `/qa-dashboard/deficiencies?project=${TEST_PROJECT_ID}`;
const QA_COMPARE_URL = `/qa-dashboard/compare?project_id=${TEST_PROJECT_ID}`;

/** Replaces the old `waitForTimeout(500)` after a view-selector click. */
const VIEW_SWITCH_TIMEOUT = 5000;

/**
 * The view selector is a row of plain buttons; the selected one carries
 * `bg-primary` (page.tsx). Bounded wait for that, tolerated — the test only
 * asserts that switching does not error.
 */
async function waitForSelectedView(
  page: import("@playwright/test").Page,
  key: string
): Promise<void> {
  await page
    .locator(`[data-testid="qa-dashboard-${key}-tab"].bg-primary`)
    .waitFor({ state: "visible", timeout: VIEW_SWITCH_TIMEOUT })
    .catch(() => null);
}

test.describe("QA Dashboard - Main Page", () => {
  test("should load without errors and display heading", async ({ page }) => {
    await page.goto(QA_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-qa-dashboard.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    // Verify the main heading is visible
    await expect(page.locator("h1")).toContainText("QA Dashboard");
  });

  test("should display 3-view selector buttons", async ({ page }) => {
    await page.goto(QA_URL);
    await page.waitForLoadState("domcontentloaded");

    // The view selector has 3 buttons: Test Runs, Coverage Trends, Reliability
    const viewSelector = page.locator(
      '[data-testid="qa-dashboard-view-selector"]'
    );
    await expect(viewSelector).toBeVisible();

    await expect(
      page.locator('[data-testid="qa-dashboard-overview-tab"]')
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="qa-dashboard-trends-tab"]')
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="qa-dashboard-reliability-tab"]')
    ).toBeVisible();
  });

  test("should have navigation links to sub-pages", async ({ page }) => {
    await page.goto(QA_URL);
    await page.waitForLoadState("domcontentloaded");

    // All Runs button
    const allRunsBtn = page.locator(
      '[data-testid="qa-dashboard-all-runs-btn"]'
    );
    await expect(allRunsBtn).toBeVisible();

    // Deficiencies button
    const deficienciesBtn = page.locator(
      '[data-testid="qa-dashboard-deficiencies-btn"]'
    );
    await expect(deficienciesBtn).toBeVisible();
  });

  test("should display welcome section text", async ({ page }) => {
    await page.goto(QA_URL);
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByText("View historical test results, coverage trends").first()
    ).toBeVisible();
  });

  test("should switch between views when clicking selector buttons", async ({
    page,
  }) => {
    await page.goto(QA_URL);
    await page.waitForLoadState("domcontentloaded");

    // Click Coverage Trends tab — with project selected, the chart mounts.
    await page.locator('[data-testid="qa-dashboard-trends-tab"]').click();
    await waitForSelectedView(page, "trends");

    // Click Reliability tab
    await page.locator('[data-testid="qa-dashboard-reliability-tab"]').click();
    await waitForSelectedView(page, "reliability");
  });
});

test.describe("QA Dashboard - Runs Page", () => {
  test("should load without errors and display heading", async ({ page }) => {
    await page.goto(QA_RUNS_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-qa-dashboard-runs.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await expect(page.locator("h1")).toContainText("All Test Runs");
  });

  test("should display back button to QA dashboard", async ({ page }) => {
    await page.goto(QA_RUNS_URL);
    await page.waitForLoadState("domcontentloaded");

    const backBtn = page.locator('[data-testid="qa-runs-page-back-btn"]');
    await expect(backBtn).toBeVisible();
  });

  test("should display description text", async ({ page }) => {
    await page.goto(QA_RUNS_URL);
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByText("View all historical test runs").first()
    ).toBeVisible();
  });
});

test.describe("QA Dashboard - Run Detail Page", () => {
  test("should show not-found message for non-existent run ID", async ({
    page,
  }) => {
    await page.goto(QA_RUN_DETAIL_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-qa-dashboard-run-detail-missing.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    // The page heading should still render
    await expect(page.locator("h1")).toContainText("Test Run Details");

    // A failed read is repeated three times, over about 7 s, before the page
    // says so.
    await expect(
      page.getByRole("alert").filter({ hasText: "This run was not found." })
    ).toBeVisible({ timeout: 20000 });
  });

  test("should display heading and back button", async ({ page }) => {
    await page.goto(QA_RUN_DETAIL_URL);
    await page.waitForLoadState("domcontentloaded");

    await expect(page.locator("h1")).toContainText("Test Run Details");

    const backBtn = page.locator('[data-testid="qa-run-details-back-btn"]');
    await expect(backBtn).toBeVisible();
  });
});

test.describe("QA Dashboard - Coverage Page", () => {
  test("should load without errors and display heading", async ({ page }) => {
    await page.goto(QA_COVERAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-qa-dashboard-coverage.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await expect(page.locator("h1")).toContainText("Test Coverage");
  });

  test("should display coverage stat cards", async ({ page }) => {
    await page.goto(QA_COVERAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    // Three stat cards: Overall Coverage, Passing Tests, Failing Tests
    await expect(page.getByText("Overall Coverage").first()).toBeVisible();
    await expect(page.getByText("Passing Tests").first()).toBeVisible();
    await expect(page.getByText("Failing Tests").first()).toBeVisible();
  });

  test("should have navigation buttons to sub-pages", async ({ page }) => {
    await page.goto(QA_COVERAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    // Test Runs and Deficiencies buttons in header
    await expect(
      page.locator('[data-testid="qa-coverage-runs-btn"]')
    ).toBeVisible();
    await expect(
      page.locator('[data-testid="qa-coverage-deficiencies-btn"]')
    ).toBeVisible();
  });
});

test.describe("QA Dashboard - Deficiencies Page", () => {
  test("should load without errors and display heading", async ({ page }) => {
    await page.goto(QA_DEFICIENCIES_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-qa-dashboard-deficiencies.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await expect(page.locator("h1")).toContainText("Deficiency Management");
  });

  test("should display deficiency list section", async ({ page }) => {
    await page.goto(QA_DEFICIENCIES_URL);
    await page.waitForLoadState("domcontentloaded");

    // The page has a single h1 ("Deficiency Management") asserted in the
    // sibling test; only the description copy is sub-heading-equivalent.
    await expect(
      page
        .getByText("Track and manage deficiencies found during testing")
        .first()
    ).toBeVisible();
  });

  test("should display back button", async ({ page }) => {
    await page.goto(QA_DEFICIENCIES_URL);
    await page.waitForLoadState("domcontentloaded");

    const backBtn = page.locator(
      '[data-testid="qa-deficiencies-page-back-btn"]'
    );
    await expect(backBtn).toBeVisible();
  });
});

test.describe("QA Dashboard - Compare Page", () => {
  test("should load without errors", async ({ page }) => {
    await page.goto(QA_COMPARE_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-qa-dashboard-compare.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");
  });

  test("should show no-project message when no project_id param", async ({
    page,
  }) => {
    await page.goto("/qa-dashboard/compare");
    await page.waitForLoadState("domcontentloaded");

    // Without project_id, it shows a message asking to select a project
    await expect(page.getByText("No project specified").first()).toBeVisible();
    await expect(page.getByText("Back to QA Dashboard").first()).toBeVisible();
  });

  test("should display comparison interface with project_id param", async ({
    page,
  }) => {
    await page.goto(QA_COMPARE_URL);
    await page.waitForLoadState("domcontentloaded");

    // With project_id, should show the comparison page heading
    await expect(
      page.getByRole("heading", { name: "Compare Test Runs" })
    ).toBeVisible();

    // Should show prompt to select two runs
    await expect(page.getByText("Select two test runs").first()).toBeVisible();

    // Back to Runs button should be visible
    await expect(
      page.locator('[data-testid="qa-compare-back-btn"]')
    ).toBeVisible();
  });
});

/**
 * E2E tests for global Testing pages (non-project-scoped)
 *
 * Pages covered:
 * - /testing (how the automations of a project did)
 * - /testing/runs (all test runs list)
 * - /testing/runs/[id] (individual run detail)
 * - /testing/deficiencies (deficiency tracking)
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

// `/testing/*` pages wrap in <RequireProject>, except the run detail page; the
// URL `?project=` param is the cheapest way to mark the project as selected
// (`src/components/require-project.tsx:37`). Backed by the seeded test
// project (`backend/tests/utils/seed_test_project.py`).
const TESTING_URL = `/testing?project=${TEST_PROJECT_ID}`;
const TESTING_RUNS_URL = `/testing/runs?project=${TEST_PROJECT_ID}`;
const TESTING_DEFICIENCIES_URL = `/testing/deficiencies?project=${TEST_PROJECT_ID}`;

test.describe("Testing Dashboard - Main Page", () => {
  test("should load without errors and display heading", async ({ page }) => {
    await page.goto(TESTING_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-testing-global.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await expect(page.locator("h1")).toContainText("Your automations");
  });

  test("should say how the automations did, and since when", async ({
    page,
  }) => {
    await page.goto(TESTING_URL);
    await page.waitForLoadState("domcontentloaded");

    // The first sentence follows from the runs of the project; with every
    // one of them stands when they were read.
    await expect(page.locator("main h2").first()).toContainText(
      /automation|has not run|have not run/
    );
    await expect(page.getByText(/^Last read at \d\d:\d\d\.$/)).toBeVisible();
  });

  test("should lead to all runs of the project", async ({ page }) => {
    await page.goto(TESTING_URL);
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.locator('[data-testid="testing-page-all-runs-btn"]')
    ).toHaveAttribute("href", TESTING_RUNS_URL);
  });
});

test.describe("Testing - Runs Page", () => {
  test("should load without errors and display heading", async ({ page }) => {
    await page.goto(TESTING_RUNS_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-testing-global-runs.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await expect(page.locator("h1")).toContainText("All runs");
  });

  test("should display back button and the filters of the list", async ({
    page,
  }) => {
    await page.goto(TESTING_RUNS_URL);
    await page.waitForLoadState("domcontentloaded");

    const backBtn = page.locator('[data-testid="testing-page-runs-back-btn"]');
    await expect(backBtn).toBeVisible();

    for (const name of ["Automation", "Type", "Status"]) {
      await expect(page.getByRole("combobox", { name })).toBeVisible();
    }
  });
});

test.describe("Testing - Run Detail Page", () => {
  // No `?project=`: the run itself says which project it belongs to, so the page
  // must open without a selected one. The id is a valid one that no run has, so
  // the backend answers 404 rather than refusing the id.
  const RUN_DETAIL_URL = "/testing/runs/00000000-0000-0000-0000-000000000000";

  test("should show not-found message for non-existent run ID", async ({
    page,
  }) => {
    await page.goto(RUN_DETAIL_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-testing-global-run-detail-missing.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    // The page heading should still be present
    await expect(page.locator("h1")).toContainText("Test Run Details");

    // A failed read is repeated three times, over about 7 s, before the page
    // says so.
    await expect(
      page.getByRole("alert").filter({ hasText: "This run was not found." })
    ).toBeVisible({ timeout: 20000 });
  });

  test("should display heading and back button", async ({ page }) => {
    await page.goto(RUN_DETAIL_URL);
    await page.waitForLoadState("domcontentloaded");

    await expect(page.locator("h1")).toContainText("Test Run Details");

    const backBtn = page.locator(
      '[data-testid="testing-page-run-details-back-btn"]'
    );
    await expect(backBtn).toBeVisible();
  });
});

test.describe("Testing - Deficiencies Page", () => {
  test("should load without errors and display heading", async ({ page }) => {
    await page.goto(TESTING_DEFICIENCIES_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-testing-global-deficiencies.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await expect(page.locator("h1")).toContainText("Deficiency Management");
  });

  test("should display deficiency list section", async ({ page }) => {
    await page.goto(TESTING_DEFICIENCIES_URL);
    await page.waitForLoadState("domcontentloaded");

    // The page has a single h1 ("Deficiency Management") asserted in the
    // sibling test; only the description copy is sub-heading-equivalent.
    await expect(
      page
        .getByText("Track and manage deficiencies found during testing")
        .first()
    ).toBeVisible();
  });

  test("should display back button to testing dashboard", async ({ page }) => {
    await page.goto(TESTING_DEFICIENCIES_URL);
    await page.waitForLoadState("domcontentloaded");

    const backBtn = page.locator(
      '[data-testid="testing-page-deficiencies-back-btn"]'
    );
    await expect(backBtn).toBeVisible();
  });
});

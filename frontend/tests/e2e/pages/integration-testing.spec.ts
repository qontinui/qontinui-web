/**
 * E2E tests for the top-level Integration Testing page
 *
 * Page covered: /integration-testing
 *
 * This is the main integration testing page that uses RequireProject
 * and features a dual-column layout with a control panel and run list.
 *
 * The page wraps its content in <RequireProject>, which renders an empty
 * "select a project" card unless a project is selected via context, local
 * imported data, or a `?project=<uuid>` URL param. We pass the seeded dev
 * project UUID inline so the real page renders.
 */

import { test, expect } from "../fixtures";

const PROJECT_ID = "fb93478d-98bd-4e40-99f4-0f2c08c1fd5a";
const PAGE_URL = `/integration-testing?project=${PROJECT_ID}`;

test.describe("Integration Testing Page", () => {
  test("should load without errors and display heading", async ({ page }) => {
    await page.goto(PAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-integration-testing.png",
      fullPage: true,
    });

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await expect(page.locator("h1")).toContainText("Integration Testing");
  });

  test("should display Mock Mode badge", async ({ page }) => {
    await page.goto(PAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByText("Mock Mode").first()).toBeVisible();
  });

  test("should display API health monitoring badge", async ({ page }) => {
    await page.goto(PAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    // The API health badge shows one of: "Checking API...", "API Connected", "API Offline"
    const healthBadge = page
      .getByText(/API Connected|API Offline|Checking API/i)
      .first();
    await expect(healthBadge).toBeVisible({ timeout: 10000 });
  });

  test("should display dual-column layout with control panel and runs list", async ({
    page,
  }) => {
    await page.goto(PAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    // The page uses a grid layout: control panel on left, runs list on right
    // The right column has the "Test Run History" heading
    await expect(
      page.getByRole("heading", { name: /Test Run History/i })
    ).toBeVisible();

    // The description text for the runs list
    await expect(
      page
        .getByText("Previous integration test results using historical")
        .first()
    ).toBeVisible();
  });

  test("should display Refresh button in list mode", async ({ page }) => {
    await page.goto(PAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByRole("button", { name: /Refresh/i })).toBeVisible();
  });

  test("should show empty state or runs list", async ({ page }) => {
    await page.goto(PAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    // The runs area heading is always rendered after RequireProject hydrates;
    // wait for it explicitly so the immediate isVisible() snapshot below
    // doesn't race the initial render.
    const runsArea = page.getByRole("heading", { name: /Test Run History/i });
    await expect(runsArea).toBeVisible({ timeout: 15000 });

    // Either shows run cards or empty state message
    const emptyState = page.getByText("No Integration Tests Yet");
    const hasEmpty = await emptyState.isVisible().catch(() => false);

    // If there are no runs, empty state should be visible
    if (hasEmpty) {
      await expect(
        page
          .getByText(/Select a workflow from the configuration panel/i)
          .first()
      ).toBeVisible();
    }
  });

  test("should display run history with status badges when runs exist", async ({
    page,
  }) => {
    // One row for each run, in the shape of `ExecutionRunSummary`.
    const run = (
      id: string,
      workflow_name: string,
      status: string,
      fields: Record<string, unknown> = {}
    ) => {
      const started_at = new Date().toISOString();
      return {
        id,
        project_id: PROJECT_ID,
        run_type: "integration_test",
        run_name: `${workflow_name} run`,
        status,
        started_at,
        ended_at: started_at,
        duration_seconds: 65,
        created_at: started_at,
        runner_metadata: {
          runner_version: "1.0.0",
          os: "linux",
          hostname: "desk",
        },
        workflow_metadata: {
          workflow_id: `flow-${id}`,
          workflow_name,
          total_states: 0,
          total_transitions: 0,
        },
        steps: { total: 12, succeeded: 12, failed: 0, skipped: 0 },
        issue_count: 0,
        error_message: null,
        first_failed_step: null,
        execution_mode: "mock",
        ...fields,
      };
    };
    const runs = [
      run("run-1", "Login Workflow", "completed"),
      run("run-2", "Checkout Flow", "failed", {
        steps: { total: 10, succeeded: 9, failed: 1, skipped: 0 },
        issue_count: 3,
        first_failed_step: {
          number: 4,
          name: "Pay",
          type: "click",
          error_message: "The button was not found.",
        },
      }),
      run("run-3", "Settings", "running", {
        ended_at: null,
        duration_seconds: null,
      }),
      run("run-4", "Slow Export", "timeout", {
        error_message: "No end was reported.",
      }),
    ];
    await page.route("**/api/v1/execution/runs?**", async (route) => {
      await route.fulfill({
        status: 200,
        contentType: "application/json",
        body: JSON.stringify({
          runs,
          pagination: {
            total: runs.length,
            limit: 20,
            offset: 0,
            has_more: false,
          },
        }),
      });
    });

    await page.goto(PAGE_URL);
    await page.waitForLoadState("domcontentloaded");

    await page.screenshot({
      path: "test-results/pages-integration-testing-with-runs.png",
      fullPage: true,
    });

    // The first row waits for the gate, the project and the answer. On slower
    // engines (webkit, Mobile Safari) the default 5s is not enough for that.
    const row = (name: string) =>
      page
        .getByRole("listitem")
        .filter({ has: page.getByRole("link", { name, exact: true }) });
    await expect(row("Login Workflow")).toBeVisible({ timeout: 15000 });
    await expect(
      page.getByRole("link", { name: "Login Workflow", exact: true })
    ).toHaveAttribute("href", "/testing/runs/run-1");
    await expect(row("Login Workflow")).toContainText("Completed");
    await expect(row("Login Workflow")).toContainText("0 failed of 12");
    await expect(row("Checkout Flow")).toContainText("Failed");
    await expect(row("Checkout Flow")).toContainText("1 failed of 10");
    await expect(row("Checkout Flow")).toContainText(
      "The button was not found."
    );
    await expect(row("Settings")).toContainText("Running");
    await expect(row("Settings")).toContainText("not finished");
    await expect(row("Slow Export")).toContainText("Timed out");
    await expect(row("Slow Export")).toContainText("No end was reported.");
  });
});

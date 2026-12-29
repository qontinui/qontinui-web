/**
 * End-to-end tests for marketing/public pages
 *
 * Tests the public-facing marketing pages:
 * - Homepage (/) - branding, sign-in button, the two products, runner links
 * - Runner page (/runner) - hero section, features, download CTAs
 * - Runner download page (/runner/download) - platform detection, download buttons, system requirements
 *
 * These pages do not require authentication.
 */

import { test, expect } from "@playwright/test";

import {
  RUNNER_RELEASE_STUB,
  stubRunnerRelease,
} from "../helpers/runner-release-stub";

test.describe("Homepage (/)", () => {
  // An authenticated visitor to `/` is forwarded to `/admin/coord`
  // (src/app/_landing/signed-in-redirect.tsx). The
  // chromium storageState carries an admin session, so the marketing page is
  // never rendered without clearing auth. Override storageState for the whole
  // describe block so all tests see the marketing landing.
  test.use({ storageState: { cookies: [], origins: [] } });

  test("loads without 500 error", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await page.screenshot({
      path: "test-results/marketing-homepage.png",
      // Mobile Safari/WebKit caps screenshot canvas at 32767px;
      // long landing pages exceed that with fullPage: true.
      fullPage: false,
    });
  });

  test("displays Qontinui branding", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // The header's home link carries the logo and the wordmark.
    const pageContent = await page.content();
    expect(pageContent).toContain("ontinui");
    await expect(page.getByRole("link", { name: "Qontinui home" })).toBeVisible(
      { timeout: 10000 }
    );
  });

  test.describe("when unauthenticated", () => {
    // Override the saved auth state so the header shows the Sign In button.
    // Without this, the chromium project loads with `.auth/user.json` and
    // renders Dashboard + email instead of Sign In.
    test.use({ storageState: { cookies: [], origins: [] } });

    test("shows Sign In button when not authenticated", async ({ page }) => {
      await page.goto("/");
      await page.waitForLoadState("domcontentloaded");

      // Belt-and-braces: also clear any per-origin storage that survived.
      await page.evaluate(() => {
        localStorage.clear();
        sessionStorage.clear();
      });
      await page.reload();
      await page.waitForLoadState("domcontentloaded");

      const signInButton = page.getByRole("button", { name: /sign in/i });
      await expect(signInButton).toBeVisible({ timeout: 10000 });
    });
  });

  test("shows the two products the factory built", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByRole("heading", { name: "Portofino Pizzeria" })
    ).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByRole("heading", { name: "B2B trade portal" })
    ).toBeVisible({ timeout: 10000 });
  });

  test("keeps the runner's Download link one step away", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const download = page.getByRole("link", { name: /^download$/i }).first();
    await expect(download).toBeVisible({ timeout: 10000 });
    await expect(download).toHaveAttribute("href", "/runner/download");
  });

  test("has a GitHub link", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const github = page.getByRole("link", { name: /github/i }).first();
    await expect(github).toBeVisible({ timeout: 10000 });
  });

  test("offers a way to start a project", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByText("contact@qontinui.com", { exact: true })
    ).toBeVisible({ timeout: 10000 });
  });

  test("shows the How the factory works section", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByRole("heading", { name: "How the factory works" })
    ).toBeVisible({ timeout: 10000 });
  });
});

test.describe("Runner Page (/runner)", () => {
  test("loads without 500 error", async ({ page }) => {
    await page.goto("/runner");
    await page.waitForLoadState("domcontentloaded");

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await page.screenshot({
      path: "test-results/marketing-runner.png",
      fullPage: true,
    });
  });

  test("displays hero section with title", async ({ page }) => {
    await page.goto("/runner");
    await page.waitForLoadState("domcontentloaded");

    const heading = page.getByRole("heading", { name: /qontinui runner/i });
    await expect(heading).toBeVisible({ timeout: 10000 });

    // Verify subtitle/description
    await expect(
      page.getByText(/AI development desktop app/i).first()
    ).toBeVisible();
  });

  test("shows feature cards", async ({ page }) => {
    await page.goto("/runner");
    await page.waitForLoadState("domcontentloaded");

    // Feature section heading
    await expect(
      page.getByRole("heading", { name: "Built for AI-Assisted Development" })
    ).toBeVisible({ timeout: 10000 });

    // Individual feature cards — match by heading role so descriptions in
    // adjacent sections ("Watch real-time progress…") don't break strict mode.
    await expect(
      page.getByRole("heading", { name: "Orchestrated Workflows" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Self-Correcting AI" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Error Monitoring" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "UI Bridge Feedback" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Multi-Provider" })
    ).toBeVisible();
    await expect(
      page.getByRole("heading", { name: "Persistent Knowledge" })
    ).toBeVisible();
  });

  test("has Download Now CTA linking to download page", async ({ page }) => {
    await page.goto("/runner");
    await page.waitForLoadState("domcontentloaded");

    const downloadLink = page.getByRole("link", { name: /download now/i });
    await expect(downloadLink).toBeVisible({ timeout: 10000 });
    await expect(downloadLink).toHaveAttribute("href", "/runner/download");
  });

  test("has Documentation link", async ({ page }) => {
    await page.goto("/runner");
    await page.waitForLoadState("domcontentloaded");

    const docsLink = page.getByRole("link", { name: /documentation/i }).first();
    await expect(docsLink).toBeVisible({ timeout: 10000 });
    await expect(docsLink).toHaveAttribute("href", "/docs/runner");
  });

  test("shows How it works section with steps", async ({ page }) => {
    await page.goto("/runner");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByRole("heading", { name: /how it works/i })
    ).toBeVisible({ timeout: 10000 });

    // Verify steps
    await expect(page.getByText("Configure your AI provider")).toBeVisible();
    await expect(page.getByText("Build agentic workflows")).toBeVisible();
    await expect(page.getByText("Run with verification")).toBeVisible();
    await expect(page.getByText("Monitor and iterate")).toBeVisible();
  });

  test("shows Security & verification section", async ({ page }) => {
    await page.goto("/runner");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByRole("heading", { name: "Security & verification" })
    ).toBeVisible({ timeout: 10000 });

    // The installers are not platform code-signed yet, so the section says so
    // and sends the reader to the install guide's SmartScreen/Gatekeeper steps.
    await expect(page.getByText(/not yet platform code-signed/i)).toBeVisible();
    await expect(
      page.getByRole("link", { name: "installation guide", exact: true })
    ).toHaveAttribute("href", "/docs/runner/installation");
    // The section used to claim SignPath-signed installers, which was false;
    // that claim must not come back beside the new paragraph.
    await expect(page.getByText(/SignPath/i)).toHaveCount(0);
  });

  test("has bottom CTA section", async ({ page }) => {
    await page.goto("/runner");
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByText("Ready to get started?")).toBeVisible({
      timeout: 10000,
    });

    const downloadForFree = page.getByRole("link", {
      name: /download for free/i,
    });
    await expect(downloadForFree).toBeVisible();
  });
});

test.describe("Runner Download Page (/runner/download)", () => {
  // Without the stub the backend has no verified release, and the page offers
  // no installer. See helpers/runner-release-stub.ts.
  test.beforeEach(async ({ page }) => {
    await stubRunnerRelease(page);
  });

  test("loads without 500 error", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    const pageContent = await page.content();
    expect(pageContent).not.toContain("Internal Server Error");

    await page.screenshot({
      path: "test-results/marketing-runner-download.png",
      fullPage: true,
    });
  });

  test("displays page title", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    const heading = page.getByRole("heading", {
      name: /download qontinui runner/i,
    });
    await expect(heading).toBeVisible({ timeout: 10000 });
  });

  test("shows latest version info", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    // Version badge should be present
    await expect(page.getByText(/latest version/i)).toBeVisible({
      timeout: 10000,
    });
    await expect(page.getByText(/\d+\.\d+\.\d+/).first()).toBeVisible();
  });

  test("offers the verified Windows installer with its SHA-256", async ({
    page,
    isMobile,
  }) => {
    test.skip(isMobile, "phones get a link to open on a computer instead");
    await page.goto("/runner/download");

    await expect(
      page.getByRole("link", { name: /download for (a )?windows/i })
    ).toHaveAttribute("href", /^\/api\/v1\/releases\/runner\/download\?/);
    await expect(
      page.getByText(RUNNER_RELEASE_STUB.assets![0]!.sha256, { exact: true })
    ).toBeVisible();
    await expect(page.getByText(/release process signed/i)).toBeVisible();
  });

  test("explains a refused update where the runner links to", async ({
    page,
  }) => {
    await page.goto("/runner/download#could-not-be-verified");

    await expect(
      page.locator("#could-not-be-verified").getByRole("heading")
    ).toBeInViewport({ timeout: 10000 });
  });

  test("shows System Requirements section", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByRole("heading", { name: /system requirements/i })
    ).toBeVisible({ timeout: 10000 });

    // Platform-specific requirements
    await expect(
      page.getByText("Windows 10 or later", { exact: true })
    ).toBeVisible();
    await expect(page.getByText(/64-bit processor/i).first()).toBeVisible();
    await expect(page.getByText(/4 GB RAM/i).first()).toBeVisible();
  });

  test("shows Installation Instructions section", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByRole("heading", { name: /installation instructions/i })
    ).toBeVisible({ timeout: 10000 });
  });

  test("does not send visitors to the GitHub release list", async ({
    page,
  }) => {
    await page.goto("/runner/download");
    await expect(page.getByText(/latest version/i)).toBeVisible({
      timeout: 10000,
    });

    await expect(page.locator('a[href$="/releases"]')).toHaveCount(0);
  });

  test("has Need Help section with links", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByRole("heading", { name: /need help/i })).toBeVisible(
      { timeout: 10000 }
    );

    await expect(
      page.getByRole("link", { name: /documentation/i }).first()
    ).toBeVisible();
    await expect(
      page.getByRole("link", { name: /report an issue/i })
    ).toBeVisible();
  });
});

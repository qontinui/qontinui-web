/**
 * End-to-end tests for marketing/public pages
 *
 * Tests the public-facing marketing pages:
 * - Homepage (/) - the opening statement, the film, the live project page, the way to sign up
 * - Work page (/work) - the two products the factory built
 * - Sign-up page (/signup) - an account and the first project proposal, asked for together
 * - Runner page (/runner) - hero section, features, download CTAs
 * - Runner download page (/runner/download) - platform detection, download buttons, system requirements
 *
 * These pages do not require authentication.
 */

import { test, expect, type Page } from "@playwright/test";

import { stubRunnerRelease } from "../helpers/runner-release-stub";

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

  test("opens with the statement", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByRole("heading", {
        level: 1,
        name: "Qontinui is the first fully automated factory capable of producing extremely complex applications.",
      })
    ).toBeVisible({ timeout: 10000 });
  });

  test("writes the statement at a reader's pace, then puts the glass away for good", async ({
    page,
  }) => {
    test.setTimeout(90000);
    // Once to warm the page: the words show themselves when the script takes longer than five seconds.
    await page.goto("/", { waitUntil: "load" });
    await page.goto("/");
    const written = page.locator(".ql-opening .ql-w[data-ink]");
    const phase = () => page.locator(".ql-opening").getAttribute("data-phase");
    await expect
      .poll(() => written.count(), { timeout: 30000 })
      .toBeGreaterThan(3);
    const [from, since] = [await written.count(), Date.now()];
    await expect.poll(phase, { timeout: 30000 }).toBe("read");
    const words = await page.locator(".ql-opening-real .ql-w").count();
    const pace = (words - from) / ((Date.now() - since) / 60000);
    // People read about 240 words a minute.
    expect(pace).toBeGreaterThan(200);
    expect(pace).toBeLessThan(340);
    await expect(page.locator(".ql-lens")).toHaveCount(0, { timeout: 5000 });
    await page.mouse.move(300, 300);
    await page.mouse.move(600, 320, { steps: 5 });
    await expect(page.locator(".ql-lens")).toHaveCount(0);
  });

  test("shows the whole statement at once to someone who presses a key or clicks", async ({
    page,
  }) => {
    await page.goto("/", { waitUntil: "load" });
    for (const skip of [
      () => page.keyboard.press("Shift"),
      () => page.mouse.click(20, 300),
    ]) {
      await page.goto("/");
      await expect(
        page.locator(".ql-opening .ql-w[data-ink]").first()
      ).toBeAttached({ timeout: 30000 });
      await skip();
      await expect(page.locator(".ql-opening")).toHaveAttribute(
        "data-phase",
        "read",
        { timeout: 1000 }
      );
      await expect(page.locator(".ql-lens")).toHaveCount(0, { timeout: 5000 });
      await expect(page.locator(".ql-opening-real .ql-w").last()).toHaveCSS(
        "opacity",
        "1"
      );
    }
  });

  test("shows the statement without the script, too: at once where there is none, by itself where it never comes", async ({
    browser,
    baseURL,
  }) => {
    for (const javaScriptEnabled of [false, true]) {
      const context = await browser.newContext({
        baseURL,
        javaScriptEnabled,
        storageState: { cookies: [], origins: [] },
      });
      const page = await context.newPage();
      await page.route(/\/_next\/.*\.js/, (route) => route.abort());
      await page.goto("/", { waitUntil: "domcontentloaded" });
      const word = page.locator(".ql-opening-real .ql-w").last();
      if (javaScriptEnabled) await expect(word).toHaveCSS("opacity", "0.13");
      await expect(word).toHaveCSS("opacity", "1", {
        timeout: javaScriptEnabled ? 12000 : 1000,
      });
      await context.close();
    }
  });

  test("plays the film where the visitor asks for it, and pauses it", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await page
      .getByRole("link", { name: "An example project", exact: true })
      .click();
    const pause = page.getByRole("button", { name: "Pause", exact: true });
    await expect(pause).toBeVisible({ timeout: 30000 });
    await pause.click();
    await expect(
      page.getByRole("button", { name: "Play", exact: true })
    ).toBeVisible({ timeout: 10000 });
  });

  test("plays the film for someone who only scrolls", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // No click and no key anywhere: a browser gives no page the leave to make sound for a wheel alone,
    // and a player that waits for that leave would stand still for good.
    await page.mouse.move(640, 400);
    await expect
      .poll(
        async () => {
          await page.mouse.wheel(0, 200);
          return page.evaluate(() => window.scrollY / window.innerHeight);
        },
        { timeout: 30000 }
      )
      .toBeGreaterThan(0.75);
    const position = async () =>
      Number(
        await page
          .getByRole("slider", { name: "Position in the film" })
          .inputValue()
      );
    await expect.poll(position, { timeout: 30000 }).toBeGreaterThan(1);
    const before = await position();
    await expect
      .poll(position, { timeout: 10000 })
      .toBeGreaterThan(before + 0.5);
  });

  test("gives every chapter room for a thumb on the smallest phone, and names the one that plays", async ({
    page,
  }) => {
    await page.setViewportSize({ width: 320, height: 640 });
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    // The longest of the seven titles, whole on every width a phone has.
    await page.getByRole("button", { name: "4 First report" }).click();
    const title = page.locator(".ql-film-time b");
    await expect(title).toHaveText("First report", { timeout: 10000 });
    for (const width of [390, 375, 360, 320]) {
      await page.setViewportSize({ width, height: 640 });
      expect(
        await title.evaluate((b) => b.scrollWidth <= b.clientWidth),
        `cut off at ${width}`
      ).toBe(true);
    }

    const sides = await page
      .locator(".ql-film-chapters button")
      .evaluateAll((all) =>
        all
          .map((b) => b.getBoundingClientRect())
          .map(({ width, height }) => Math.min(width, height))
      );
    expect(sides).toHaveLength(7);
    expect(Math.min(...sides)).toBeGreaterThanOrEqual(24);
  });

  test("answers a large change with a new timeline and cost, and asks first", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await page
      .getByRole("button", { name: "Write about the whole project" })
      .click();
    await expect(
      page.getByRole("heading", { name: "The whole project" })
    ).toBeVisible({ timeout: 10000 });
    await page.getByRole("button", { name: "Send", exact: true }).click();
    await expect(
      page.getByRole("heading", { name: "This is a larger change" })
    ).toBeVisible({ timeout: 10000 });
    await page.getByRole("button", { name: "Go ahead" }).click();
    await expect(page.getByText(/^Agreed\. Days/)).toBeVisible({
      timeout: 10000,
    });
  });

  test("takes the visitor's words to the sign-up page, and not into the address", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const words = "A booking system for our 12 physiotherapy clinics.";
    await page
      .getByRole("textbox", { name: "What do you want to build?" })
      .fill(words);
    await page.getByRole("button", { name: "Continue", exact: true }).click();
    await page.waitForURL((url) => url.pathname === "/signup");
    expect(new URL(page.url()).search.replace("?", "")).toBe("");
    await expect(page.getByLabel("What do you want to build?")).toHaveValue(
      words,
      { timeout: 30000 }
    );
  });

  test("shows the two products the factory built", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByRole("heading", { name: "Portofino Pizzeria" })
    ).toBeVisible({ timeout: 10000 });
    await expect(
      page.getByRole("heading", { name: "B2B trade portal", exact: true })
    ).toBeVisible({ timeout: 10000 });
  });

  test("does not send a visitor to the runner or the documentation", async ({
    page,
  }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByRole("link", { name: "Impressum" })).toBeVisible({
      timeout: 10000,
    });
    await expect(
      page.locator('a[href^="/runner"], a[href^="/docs"]')
    ).toHaveCount(0);
  });

  test("the removed documentation leads to the homepage", async ({ page }) => {
    for (const old of [
      "/docs",
      "/docs/runner/installation",
      "/docs/architecture/auth-architecture.md",
    ]) {
      await page.goto(old);
      await expect(page).toHaveURL((url) => url.pathname === "/");
    }
  });

  test("has a GitHub link", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    const github = page.getByRole("link", { name: /github/i }).first();
    await expect(github).toBeVisible({ timeout: 10000 });
  });

  test("offers a way to write instead", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.locator("#start").getByRole("link", { name: "info@qontinui.com" })
    ).toBeVisible({ timeout: 10000 });
  });
});

test.describe("Work page (/work)", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  test("shows both products and how the factory works", async ({ page }) => {
    const response = await page.goto("/work");
    expect(response?.status()).toBe(200);

    for (const name of [
      "Two products the factory built.",
      "Portofino Pizzeria",
      "B2B trade portal",
      "How the factory works",
    ]) {
      await expect(
        page.getByRole("heading", { name, exact: true })
      ).toBeVisible({ timeout: 10000 });
    }
  });

  test("is where the landing page's product links lead", async ({ page }) => {
    await page.goto("/");
    await page.waitForLoadState("domcontentloaded");

    await page.getByRole("link", { name: /B2B trade portal/ }).click();
    await page.waitForURL("**/work#b2b");
    await expect(
      page.getByRole("heading", { name: "B2B trade portal", exact: true })
    ).toBeInViewport({ timeout: 10000 });
  });
});

test.describe("Sign-up page (/signup)", () => {
  test.use({ storageState: { cookies: [], origins: [] } });

  const PROPOSALS = "**/api/v1/project-proposals";
  const PROPOSAL = "A booking system for our 12 physiotherapy clinics.";

  /** Fills the form. Send comes on with the page's script, so waiting for it is waiting for the page. */
  async function fill(page: Page) {
    await page.goto("/signup");
    await expect(page.getByRole("button", { name: /^Send/ })).toBeEnabled({
      timeout: 30000,
    });
    await page.getByLabel("What do you want to build?").fill(PROPOSAL);
    await page.getByLabel("Your name").fill("Ana Ruiz");
    await page.getByLabel("Email").fill("ana@clinic.example");
  }

  // The backend is stubbed in every test here: a real proposal is stored and mails the team.
  test("sends the proposal and shows its reference", async ({ page }) => {
    const sent: unknown[] = [];
    await page.route(PROPOSALS, async (route) => {
      sent.push(route.request().postDataJSON());
      await route.fulfill({
        status: 201,
        json: { reference: "QP-7F3K9M", received_at: "2026-12-25T21:00:00Z" },
        headers: { "access-control-allow-origin": "*" },
      });
    });
    await fill(page);
    await page.getByRole("button", { name: /^Send/ }).click();

    await expect(
      page.getByRole("heading", { level: 1, name: "Your proposal is with us." })
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByText("QP-7F3K9M")).toBeVisible();
    expect(sent).toEqual([
      {
        proposal: PROPOSAL,
        name: "Ana Ruiz",
        email: "ana@clinic.example",
        company: null,
        website: "",
        submission_id: expect.stringMatching(/^[0-9a-f-]{36}$/),
      },
    ]);
    expect(new URL(page.url()).search).toBe("");
  });

  test("keeps the words when the server does not answer", async ({ page }) => {
    await page.route(PROPOSALS, (route) => route.abort());
    await fill(page);
    await page.getByRole("button", { name: /^Send/ }).click();

    await expect(
      page.getByText(
        /We could not confirm that your proposal arrived\. Your text is still here\./
      )
    ).toBeVisible({ timeout: 10000 });
    await expect(page.getByLabel("What do you want to build?")).toHaveValue(
      PROPOSAL
    );
    // Nor does a reload lose anything.
    await page.reload();
    await expect(page.getByLabel("What do you want to build?")).toHaveValue(
      PROPOSAL,
      { timeout: 30000 }
    );
    await expect(page.getByLabel("Email")).toHaveValue("ana@clinic.example");
  });

  test("says what is missing and sends nothing", async ({ page }) => {
    let calls = 0;
    await page.route(PROPOSALS, (route) => {
      calls++;
      return route.abort();
    });
    await page.goto("/signup");
    const send = page.getByRole("button", { name: /^Send/ });
    await expect(send).toBeEnabled({ timeout: 30000 });
    await send.click();

    await expect(
      page.getByText("Please describe it in a sentence or two.")
    ).toBeVisible();
    await expect(page.getByLabel("What do you want to build?")).toBeFocused();
    expect(calls).toBe(0);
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

    // The installers are not platform code-signed yet, so the section says so.
    await expect(page.getByText(/not yet platform code-signed/i)).toBeVisible();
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
  // The download page renders installer labels ONLY from real release assets;
  // without the stub, a GitHub-degraded backend response empties the asset
  // list and the assertions below rot (red on main since 2026-06-24). See
  // helpers/runner-release-stub.ts for the full rationale.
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
    // The version is sourced from LATEST_RELEASE on the download page and is
    // bumped every release — assert a semver is rendered rather than pinning a
    // literal (the prior hard-coded "1.0.0-beta" silently rotted once the
    // release version moved to 0.1.0, failing E2E on main for every PR).
    await expect(page.getByText(/\d+\.\d+\.\d+/).first()).toBeVisible();
  });

  test("detects platform and shows platform callout", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    // Since tests run in a browser, platform detection should work
    // The "Detected Platform" callout should appear
    const detectedPlatform = page.getByText(/detected platform/i);
    await expect(detectedPlatform).toBeVisible({ timeout: 10000 });
  });

  test("shows Windows download section", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    // Windows section should be present
    await expect(
      page.getByRole("heading", { name: /windows/i }).first()
    ).toBeVisible({ timeout: 10000 });

    // Download buttons for Windows
    await expect(page.getByText(/Windows Installer \(MSI\)/i)).toBeVisible();
    await expect(page.getByText(/Windows Installer \(EXE\)/i)).toBeVisible();
  });

  test("shows build-from-source fallback for platforms without prebuilt assets", async ({
    page,
  }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    // The stubbed release ships Windows assets only, so macOS and Linux have no
    // prebuilt binaries and render the "Build from source" state (the page no
    // longer uses a static "Coming Soon" badge — assets are resolved
    // dynamically from the release). These badges appear only after the stubbed
    // release fetch resolves, so wait for the 2nd match (macOS + Linux) with a
    // retrying visibility assertion before the one-shot count check.
    const buildFromSource = page.getByText(/build from source/i);
    await expect(buildFromSource.nth(1)).toBeVisible({ timeout: 10000 });
    expect(await buildFromSource.count()).toBeGreaterThanOrEqual(2);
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

  test("has GitHub Releases link", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    await expect(
      page.getByRole("heading", { name: /github releases/i })
    ).toBeVisible({ timeout: 10000 });

    const viewOnGithub = page.getByRole("link", { name: /view on github/i });
    await expect(viewOnGithub).toBeVisible();
  });

  test("has Need Help section with links", async ({ page }) => {
    await page.goto("/runner/download");
    await page.waitForLoadState("domcontentloaded");

    await expect(page.getByRole("heading", { name: /need help/i })).toBeVisible(
      { timeout: 10000 }
    );

    await expect(
      page.getByRole("link", { name: /report an issue/i })
    ).toBeVisible();
  });
});

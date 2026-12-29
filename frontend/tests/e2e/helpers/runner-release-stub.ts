import type { Page } from "@playwright/test";

import type { RunnerRelease } from "../../../src/lib/runner-release";

const SHA256 = "3f".repeat(32);

/**
 * A verified release, as `/api/v1/releases/runner/latest` answers with one.
 *
 * The e2e backend runs in development with Redis off, where no release is ever
 * checked, so it always answers `available: false`. Stub the endpoint so the
 * download pages have a release to show. Windows is the only platform with an
 * installer, as in the real releases.
 */
export const RUNNER_RELEASE_STUB: RunnerRelease = {
  version: "1.0.14",
  tag: "v1.0.14",
  name: "Qontinui Runner v1.0.14",
  published_at: "2026-06-01T00:00:00Z",
  html_url: "https://github.com/qontinui/qontinui-runner/releases/tag/v1.0.14",
  prerelease: false,
  available: true,
  verified: true,
  reason: null,
  sha256: SHA256,
  authenticode: null,
  checked_at: "2026-06-02T00:00:00Z",
  platforms: ["windows"],
  previous: [],
  assets: [
    {
      name: "Qontinui.Runner_1.0.14_x64-setup.exe",
      url: "/api/v1/releases/runner/download?platform=windows",
      signature_url:
        "https://github.com/qontinui/qontinui-runner/releases/download/v1.0.14/Qontinui.Runner_1.0.14_x64-setup.exe.sig",
      sha256: SHA256,
      size: 11_000_000,
      content_type: "application/octet-stream",
      platform: "windows",
      kind: "exe",
      arch: "x64",
    },
  ],
};

/** Route the release endpoint to the stub for every request on this page. */
export async function stubRunnerRelease(page: Page): Promise<void> {
  await page.route("**/api/v1/releases/runner/latest", (route) =>
    route.fulfill({
      status: 200,
      contentType: "application/json",
      body: JSON.stringify(RUNNER_RELEASE_STUB),
    })
  );
}

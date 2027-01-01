import { describe, expect, it } from "vitest";
import { isMarketingAnalyticsPath } from "./marketing-analytics-paths";

// The decision table as literals (plan
// `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`,
// Phase 1): nothing a sign-in step, the console, an emailed link or a payment
// redirect lands on may be a marketing analytics path.
describe("isMarketingAnalyticsPath", () => {
  for (const path of [
    "/",
    "/work",
    "/play",
    "/how-it-works",
    "/impressum",
    "/privacy",
    "/privacy-extension",
    "/terms",
    "/acceptable-use",
    "/responsible-use",
    "/runner",
    "/runner/download",
  ]) {
    it(`loads the tags on ${path}`, () => {
      expect(isMarketingAnalyticsPath(path)).toBe(true);
    });
  }

  for (const path of [
    "/login",
    "/auth/callback",
    "/invitations/accept",
    "/verify-device",
    "/connect-runner",
    "/connect-runner-github",
    "/admin/coord/onboarding-status",
    "/billing/success",
    "/dashboard",
    "/demo",
    "/help",
    "/docs",
    "/runner/other",
    "/privacy/x",
    "/play/x",
    "",
  ]) {
    it(`loads no tag on ${JSON.stringify(path)}`, () => {
      expect(isMarketingAnalyticsPath(path)).toBe(false);
    });
  }

  it("loads no tag when the path is unknown", () => {
    expect(isMarketingAnalyticsPath(null)).toBe(false);
  });
});

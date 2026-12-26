/**
 * The pages a document may be ENTERED on for the analytics tags to load (plan
 * `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`,
 * Phase 1).
 *
 * Nothing that a sign-in step, the console, an emailed link or a payment
 * redirect lands on may appear here: those URLs can carry a token, and both
 * tags send the page address to a third party. The exact paths are the
 * `(marketing)` pages other than `/login` and `/auth/callback`, plus `/`,
 * `/work` and `/impressum`. `/signup` is left out on purpose: people type their name, address
 * and what they want built there, and no third-party script belongs beside that.
 * Excluded by construction: `/login`, `/auth/*`, every `(app)` route
 * (`/billing/*` included), `/demo`, `/help`, `/dev/*`, `/visual`, and any path
 * with no page outside `/docs`.
 */
export const MARKETING_ANALYTICS_EXACT_PATHS = [
  "/",
  "/work",
  "/how-it-works",
  "/impressum",
  "/privacy",
  "/privacy-extension",
  "/terms",
  "/acceptable-use",
  "/responsible-use",
  "/runner",
  "/runner/download",
] as const;
export const MARKETING_ANALYTICS_PREFIXES = ["/docs"] as const;

export function isMarketingAnalyticsPath(
  pathname: string | null | undefined
): boolean {
  if (!pathname) return false; // unknown path: no tag
  if ((MARKETING_ANALYTICS_EXACT_PATHS as readonly string[]).includes(pathname))
    return true;
  return MARKETING_ANALYTICS_PREFIXES.some(
    (p) => pathname === p || pathname.startsWith(`${p}/`)
  );
}

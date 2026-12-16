"use client";

import { useEffect, useState } from "react";
import { usePathname } from "next/navigation";
import { GoogleAnalytics } from "@next/third-parties/google";
import { Analytics } from "@vercel/analytics/next";
import { isMarketingAnalyticsPath } from "@/lib/marketing-analytics-paths";
import { reloadDocument } from "@/lib/reload-document";

const GA_MEASUREMENT_ID = "G-HVSXBK77XN";

/**
 * Google Analytics and Vercel Web Analytics, loaded only in a document that
 * was ENTERED on a marketing page (plan
 * `2026-12-07-google-analytics-runs-on-token-bearing-qontinui-io-pages`,
 * Phase 1). Mounted once, by the root layout.
 *
 * - D4, the latch: a token URL (an emailed link, an OAuth or Stripe redirect,
 *   the middleware's 307 to `/login?next=…`) arrives only by a hard
 *   navigation, so a document entered on one never loads a tag, even after a
 *   soft navigation to a marketing page and a Back press.
 * - D5, the exit guard: gtag keeps its history listener after React unmounts
 *   it, so on the render in which the path first leaves the allowlist this
 *   sets Google's documented per-property off-switch, then reloads the
 *   document so the console path loads fresh, with no tag at all.
 * - Vercel Web Analytics does not run on `/`.
 */
export function MarketingAnalytics() {
  const pathname = usePathname();
  // The root layout never remounts on a soft navigation, so this is the path
  // the document was ENTERED on (D4).
  const [entryPathname] = useState(pathname);
  const armed = isMarketingAnalyticsPath(entryPathname);
  const here = isMarketingAnalyticsPath(pathname);
  const leaving = armed && !here;
  // D5: set during the render, before Next's HistoryUpdater pushes the new URL.
  // A render React discards (an abandoned navigation) leaves Google off for the
  // rest of this document with no reload; that fails toward less tracking, and
  // is intended.
  if (leaving && typeof window !== "undefined") {
    (window as unknown as Record<string, unknown>)[
      `ga-disable-${GA_MEASUREMENT_ID}`
    ] = true;
  }
  useEffect(() => {
    if (leaving) reloadDocument(); // D5: the console path loads as a fresh, untagged document
  }, [leaving]);
  if (!armed || !here) return null;
  return (
    <>
      <GoogleAnalytics gaId={GA_MEASUREMENT_ID} />
      {pathname !== "/" && <Analytics />}
    </>
  );
}

/**
 * Which addresses a page may load an image from, decided once for the two
 * places that need it: the `img-src` of the pages' content security policy
 * (`next.config.mjs` `headers()`), and the image rule of the shared Markdown
 * component (`src/components/markdown/`), which is told the list at build time.
 *
 * The storage origins are:
 *  - `NEXT_PUBLIC_API_URL`, when it is absolute: the backend serves stored
 *    files itself under `/local-storage/`. Under `next dev` with it unset, the
 *    local dev stack.
 *  - `IMAGE_STORAGE_ORIGINS`: a comma-separated list of exact origins, for a
 *    deployment that keeps files in a bucket or behind a CDN
 *    (`https://<bucket>.s3.amazonaws.com`: signed URLs carry no region). Read at
 *    BUILD time.
 *
 * There is deliberately no built-in bucket name and no wildcard. Anyone can
 * register a bucket under a shared storage domain, so `*.amazonaws.com`, or the
 * name of a bucket that no longer exists, would let an outsider's image through.
 */

import { DEV_DEFAULTS } from "./backend-rewrite.mjs";

/**
 * Origins only the policy allows, for the Google Analytics tag on marketing
 * pages (`src/components/marketing-analytics.tsx`). Markdown never loads from
 * them.
 */
const ANALYTICS_SOURCES = [
  "https://*.google-analytics.com",
  "https://*.googletagmanager.com",
];

function parseOrigin(value, variable) {
  let url;
  try {
    url = new URL(value);
  } catch {
    url = null;
  }
  if (
    !url ||
    !/^https?:$/.test(url.protocol) ||
    url.hostname.includes("*") ||
    url.username ||
    url.password ||
    url.pathname !== "/" ||
    url.search ||
    url.hash
  ) {
    throw new Error(
      `${variable} must hold exact origins such as https://files.example.com, ` +
        `with no path and no wildcard; got "${value}".`
    );
  }
  return url.origin;
}

/** The origins stored images are served from, without duplicates. */
export function imageStorageOrigins(env = process.env) {
  const origins = [];
  const api = env.NEXT_PUBLIC_API_URL?.trim();
  if (api && /^https?:\/\//i.test(api)) {
    // An API base may carry a path; only its origin matters here.
    origins.push(new URL(api).origin);
  } else if (!api && env.NODE_ENV === "development") {
    origins.push(DEV_DEFAULTS.backend);
  }
  for (const part of (env.IMAGE_STORAGE_ORIGINS ?? "").split(",")) {
    const value = part.trim();
    if (value) origins.push(parseOrigin(value, "IMAGE_STORAGE_ORIGINS"));
  }
  return [...new Set(origins)];
}

/**
 * The pages' image policy. `data:` and `blob:` make no request; the app shows
 * screenshots and uploads through both.
 *
 * Sent as `Content-Security-Policy-Report-Only`: the browser loads everything
 * and only reports what this would have blocked. The client beacon
 * (`src/lib/telemetry/beacon.ts`) sends the reports to the in-house telemetry,
 * whose window lists the hosts. It sees a part of them: page loads it is on for
 * and samples, from when it starts, which is after hydration. So "no reports"
 * does not by itself show that the policy can be enforced. There is no
 * `report-uri`, because a browser puts the page's full address in such a
 * report, and some of our addresses carry a token.
 */
export function pageImagePolicy(origins) {
  return ["img-src 'self' data: blob:", ...origins, ...ANALYTICS_SOURCES].join(
    " "
  );
}

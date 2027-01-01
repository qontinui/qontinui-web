/**
 * The storage hosts that images in Markdown may load from, besides this site
 * (`src/components/markdown/`, which is told the list at build time through the
 * `env` of `next.config.mjs`).
 *
 * They are:
 *  - `NEXT_PUBLIC_API_URL`, when it is absolute: the backend serves stored
 *    files itself under `/local-storage/`. Under `next dev` with it unset, the
 *    local dev stack.
 *  - `IMAGE_STORAGE_ORIGINS`: a comma-separated list of exact origins, for a
 *    deployment that keeps files in a bucket or behind a CDN. Read at BUILD
 *    time. A bucket has two: `https://<bucket>.s3.<region>.amazonaws.com`, which
 *    an upload returns, and `https://<bucket>.s3.amazonaws.com`.
 *
 * There is deliberately no built-in bucket name and no wildcard. Anyone can
 * register a bucket under a shared storage domain, so `*.amazonaws.com`, or the
 * name of a bucket that no longer exists, would let an outsider's image through.
 */

import { DEV_DEFAULTS } from "./backend-rewrite.mjs";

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

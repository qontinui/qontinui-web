/**
 * The one rule for images in Markdown: load them from this site or from the
 * storage hosts this build knows, and from nowhere else.
 *
 * The text comes from models and from other people. An image loads without a
 * click, so one with an outside address tells that host who read the text and
 * when, and its address can carry out whatever the author put in it.
 *
 * Only the written address is judged, not where a redirect leads. So a GET route
 * of this site must not redirect to an address taken from its own request.
 */

/** Stands in for this site's origin, which a server render does not know. */
const SITE = "https://this-site.invalid";

/**
 * The storage origins of this build, from `config/image-sources.mjs` through
 * the `env` of `next.config.mjs`. Empty when none is configured.
 */
export function storageImageOrigins(): string[] {
  return (process.env.NEXT_PUBLIC_IMAGE_STORAGE_ORIGINS ?? "")
    .split(",")
    .filter(Boolean);
}

/** A source without a scheme that stays on this site. Resolved as a browser
 *  would, so `//host`, `/\host` and a source with leading blanks are remote. */
export function isLocalImageSrc(src: string | undefined): boolean {
  if (!src || /^[a-z][a-z0-9+.-]*:/i.test(src)) return false;
  try {
    return new URL(src, `${SITE}/`).origin === SITE;
  } catch {
    return false;
  }
}

/** May this source be loaded without the reader asking for it? */
export function isAllowedImageSrc(
  src: string | undefined,
  origins: readonly string[]
): boolean {
  if (!src) return false;
  if (isLocalImageSrc(src)) return true;
  try {
    // No base: a source that is not absolute was judged above. The origin of
    // `data:` and other opaque addresses is "null", which is never listed.
    return origins.includes(new URL(src).origin);
  } catch {
    return false;
  }
}

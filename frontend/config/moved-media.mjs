/**
 * The public address of every file that moved into `public/media/`, old to new
 * (plan 2027-01-01-every-ui-project-keeps-style-and-media-in-one-layout-and-
 * the-overview-shows-it, Phase 2).
 *
 * `next.config.mjs` redirects each one permanently. We gave search engines
 * `https://qontinui.io/q-logo.png` as the organisation's logo, and a cached
 * page may still ask for any of the others, so an entry is never removed.
 *
 * One entry per file, not a pattern: a pattern such as `/landing/:file` would
 * also catch an address that never held a moved file.
 */
export const MOVED_MEDIA = {
  "/q-logo.png": "/media/brand/q-logo.png",
  "/early-access.svg": "/media/images/early-access.svg",

  "/landing/b2b-analytics.webp": "/media/images/landing/b2b-analytics.webp",
  "/landing/b2b-documents.webp": "/media/images/landing/b2b-documents.webp",
  "/landing/b2b-hero.webp": "/media/images/landing/b2b-hero.webp",
  "/landing/b2b-phone.webp": "/media/images/landing/b2b-phone.webp",
  "/landing/film-still-tall.webp": "/media/images/landing/film-still-tall.webp",
  "/landing/film-still.webp": "/media/images/landing/film-still.webp",
  "/landing/portofino-desktop-menu.webp":
    "/media/images/landing/portofino-desktop-menu.webp",
  "/landing/portofino-desktop.webp":
    "/media/images/landing/portofino-desktop.webp",
  "/landing/portofino-phone-menu.webp":
    "/media/images/landing/portofino-phone-menu.webp",

  "/studio/posters/s1-plan-lifecycle-16x9.png":
    "/media/images/studio/s1-plan-lifecycle-16x9.png",
  "/studio/posters/s2-digital-twin-16x9.png":
    "/media/images/studio/s2-digital-twin-16x9.png",
  "/studio/posters/s3-gates-continuations-16x9.png":
    "/media/images/studio/s3-gates-continuations-16x9.png",
  "/studio/posters/s4-merge-train-16x9.png":
    "/media/images/studio/s4-merge-train-16x9.png",
  "/studio/posters/s5-fleet-16x9.png": "/media/images/studio/s5-fleet-16x9.png",
  "/studio/posters/s6-self-correction-16x9.png":
    "/media/images/studio/s6-self-correction-16x9.png",
  "/studio/posters/s7-gui-automation-16x9.png":
    "/media/images/studio/s7-gui-automation-16x9.png",

  "/studio/fonts/Inter-Bold.woff2":
    "/media/fonts/studio/fonts/Inter-Bold.woff2",
  "/studio/fonts/Inter-Regular.woff2":
    "/media/fonts/studio/fonts/Inter-Regular.woff2",
  "/studio/fonts/Inter-SemiBold.woff2":
    "/media/fonts/studio/fonts/Inter-SemiBold.woff2",
  "/studio/fonts/OFL.txt": "/media/fonts/studio/fonts/OFL.txt",
};

/** The `redirects()` entries of `next.config.mjs` for the moved files. */
export function movedMediaRedirects() {
  return Object.entries(MOVED_MEDIA).map(([source, destination]) => ({
    source,
    destination,
    permanent: true,
  }));
}

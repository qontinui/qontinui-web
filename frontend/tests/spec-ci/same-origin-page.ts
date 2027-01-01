import type { Page } from "@playwright/test";

/**
 * An inert same-origin document: an icon that Next serves from `src/app/`. Not
 * a file under `/media/` or `/image-slots/`, whose `sandbox` header gives the
 * document an opaque origin: localStorage throws there, and a fetch of `origin`
 * is cross-origin.
 */
export const INERT_DOCUMENT = "/icon1.png";
const LOAD_TIMEOUT_MS = 15_000;

/**
 * A page opened to replace a crashed one is on about:blank, where localStorage
 * throws and a fetch of `origin` is cross-origin. Load a document of `origin`
 * there; a page already showing one is left alone.
 */
export async function leaveBlankPage(
  page: Pick<Page, "url" | "goto">,
  origin: string
): Promise<void> {
  if (page.url() !== "about:blank") return;
  await page.goto(`${origin}${INERT_DOCUMENT}`, { timeout: LOAD_TIMEOUT_MS });
}

/** Remove a localStorage key of `origin`, which outlives a crashed page. */
export async function clearStoredKey(
  page: Page,
  origin: string,
  key: string
): Promise<void> {
  await leaveBlankPage(page, origin);
  await page.evaluate((k) => window.localStorage.removeItem(k), key);
}

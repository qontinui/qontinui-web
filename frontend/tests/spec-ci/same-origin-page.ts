import type { Page } from "@playwright/test";

/** An inert same-origin document (frontend/public). */
const INERT_DOCUMENT = "/q-logo.png";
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

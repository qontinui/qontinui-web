/**
 * The style gate's clip measurement in a real browser.
 *
 * It lives outside `style-gate/` so the `chromium` project and the
 * changed-specs lane run it: nothing under that directory runs there, and the
 * gate's own capture step is `continue-on-error`.
 */

import { createRequire } from "node:module";
import { expect, test, type Page } from "@playwright/test";
import type {} from "@qontinui/ui-bridge/injected";
import {
  installClipMeasurer,
  measureElementHierarchy,
} from "./style-gate/element-clip";
import { applyHierarchy, normalizeBboxes } from "./style-gate/normalize";

const FIXTURE_PATH = "/style-gate-clip-fixture";

/** Neither wrapper is an element the SDK registers. */
const FIXTURE = `<!doctype html>
<style>
  body { margin: 0 }
  button { display: block; box-sizing: border-box; height: 40px; width: 90px }
  #list { position: absolute; left: 20px; top: 30px; width: 200px; height: 100px;
          border: 3px solid; overflow: auto }
  #cut { position: absolute; left: 300px; top: 30px; width: 100px; height: 60px;
         border: 5px solid; overflow: hidden }
  #cut button { width: 250px }
</style>
<div id="list">${Array.from({ length: 12 }, (_, i) => `<button>Row ${i + 1}</button>`).join("")}</div>
<div id="cut"><button>Cut off</button></div>`;

/** Elements still carrying the attribute the measurement stamps them with. */
const leftoverStamps = (page: Page) =>
  page.locator("[data-style-gate-id]").count();

test.describe("style-gate clip measurement", () => {
  // Signed out: `/` forwards a signed-in visitor, and neither page needs one.
  test.use({ storageState: { cookies: [], origins: [] } });

  test.beforeEach(async ({ page }) => {
    await installClipMeasurer(page);
  });

  test("sends the edges each element is painted through", async ({ page }) => {
    await page.addInitScript({
      path: createRequire(__filename).resolve(
        "@qontinui/ui-bridge/injected/bundle.global.js"
      ),
    });
    await page.route(`**${FIXTURE_PATH}`, (route) =>
      route.fulfill({ contentType: "text/html", body: FIXTURE })
    );
    await page.goto(FIXTURE_PATH);
    await page.waitForFunction(() => window.__uiBridgeInjected?.settled);

    const { elements } = (await page.evaluate(() =>
      window.__uiBridgeInjected!.execute("getControlSnapshot", {})
    )) as { elements: Array<Record<string, unknown>> };
    // The page moves between the snapshot and the measurement.
    await page.locator("#list").evaluate((list) => (list.scrollTop = 40));
    const hierarchy = await measureElementHierarchy(page);
    normalizeBboxes(elements);
    expect(applyHierarchy(elements, hierarchy)).toEqual([]);

    const row = (label: string) => {
      const found = elements.filter((el) => el.label === label);
      expect(found, `rows labelled "${label}"`).toHaveLength(1);
      return found[0]!;
    };

    // Below the fold of a list scrolled by 40: only the edges it scrolls from,
    // which move with its content (a row scrolled past can be scrolled back).
    // The box is the one measured with the clip, after the scroll.
    const last = row("Row 12");
    expect(last.bbox).toEqual({ x: 23, y: 33 + 11 * 40 - 40, w: 90, h: 40 });
    expect(last.clip).toMatchObject({ left: 23, top: 33 - 40 });
    expect(last.clip).not.toHaveProperty("bottom");
    expect(last.clip).not.toHaveProperty("right");

    // Cut off by an unregistered wrapper: its padding edges, on all sides.
    const cut = row("Cut off");
    expect(cut.clip).toMatchObject({
      left: 305,
      top: 35,
      right: 405,
      bottom: 95,
    });
    expect(cut).not.toHaveProperty("parent_id");

    expect(await leftoverStamps(page)).toBe(0);
  });

  test("measures the elements the app registers itself", async ({ page }) => {
    await page.goto("/");
    await expect(async () => {
      expect(await measureElementHierarchy(page)).not.toEqual({});
    }).toPass({ timeout: 20_000 });
    expect(await leftoverStamps(page)).toBe(0);
  });
});

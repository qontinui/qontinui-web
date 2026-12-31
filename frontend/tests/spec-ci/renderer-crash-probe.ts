/**
 * Real-browser check of the crash recovery in live-page.ts: Chromium's renderer
 * is crashed for real (chrome://crash) under each kind of wait the harness
 * uses, and the harness must notice at once and continue on a fresh page. The
 * gateway re-probe is then run from that fresh page, where it must still clear
 * a transient 502 and must log no console error of its own, and a localStorage
 * key set before the crash must be clearable from it.
 *
 * issuing-order-probe.ts runs it, so every Spec CI run does.
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import type { Browser, Page } from "@playwright/test";
import { attachCapture } from "./capture-listeners";
import type { ConsoleErrorEntry } from "./console-policy";
import { confirmGatewayPersistence, liveEvaluate } from "./gateway-reprobe";
import { LivePage, RendererCrashError } from "./live-page";
import { clearStoredKey } from "./same-origin-page";

/** A step that has not settled by then hangs. A loaded host can stall it. */
const HANG_MS = 15_000;

const WAITS: Record<string, (page: Page) => Promise<unknown>> = {
  // Never settles by itself once the renderer is gone.
  evaluate: (page) => page.evaluate(() => new Promise(() => {})),
  // Resolves as if nothing happened.
  waitForTimeout: (page) => page.waitForTimeout(5_000),
  waitForFunction: (page) =>
    page.waitForFunction(() => false, undefined, { timeout: 2 * HANG_MS }),
};

/** Returns what went wrong; empty when the recovery works. */
export async function probeRendererCrash(browser: Browser): Promise<string[]> {
  const failures: string[] = [];
  const server = createServer((_req, res) => {
    res.writeHead(200, { "content-type": "text/html" });
    res.end("<!doctype html><title>alive</title>");
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const context = await browser.newContext();
  const consoleSink: ConsoleErrorEntry[] = [];
  let crashes = 0;
  const live = new LivePage(
    async () => {
      const page = await context.newPage();
      attachCapture(page, {
        baseOrigin: origin,
        getCtx: () => ({ specId: "probe", transitionId: null }),
        consoleSink,
        serverSink: [],
      });
      return page;
    },
    () => crashes++
  );
  const crashDuring = async (
    wait: (page: Page) => Promise<unknown>
  ): Promise<string> => {
    let timer: NodeJS.Timeout | undefined;
    const hang = new Promise<string>((resolve) => {
      timer = setTimeout(() => resolve("hung"), HANG_MS);
    });
    const step = live
      .run(async (page) => {
        await page.goto(origin);
        const waiting = wait(page);
        void page.goto("chrome://crash").catch(() => {});
        await waiting;
      })
      .then(
        () => "passed",
        (e: unknown) => (e instanceof RendererCrashError ? "crash" : String(e))
      );
    const outcome = await Promise.race([step, hang]);
    clearTimeout(timer);
    return outcome;
  };

  try {
    for (const [name, wait] of Object.entries(WAITS)) {
      const outcome = await crashDuring(wait);
      if (outcome !== "crash")
        failures.push(`a crash during ${name}: ${outcome}`);
      const title = await live.run(async (page) => {
        await page.goto(origin);
        return page.title();
      });
      if (title !== "alive") failures.push(`the page after ${name} is dead`);
    }

    await live.run((page) =>
      page.evaluate(() => window.localStorage.setItem("probe", "stale"))
    );
    await crashDuring(WAITS.evaluate);
    const stale = await live.run(async (page) => {
      await clearStoredKey(page, origin, "probe");
      return page.evaluate(() => window.localStorage.getItem("probe"));
    });
    if (stale !== null)
      failures.push("a localStorage key outlived its reset after a crash");

    await crashDuring(WAITS.evaluate);
    const { dropped } = await confirmGatewayPersistence(
      liveEvaluate(live, origin),
      [
        {
          specId: "probe",
          transitionId: null,
          url: `${origin}/api/transient`,
          status: 502,
          method: "GET",
          ts: Date.now(),
        },
      ]
    );
    if (dropped.length !== 1)
      failures.push("the re-probe after a crash kept a transient 502");
    for (const e of consoleSink)
      failures.push(`the harness itself logged: ${e.text}`);
    const expected = Object.keys(WAITS).length + 2;
    if (crashes !== expected)
      failures.push(`${crashes} crashes seen, not ${expected}`);
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
  }
  return failures;
}

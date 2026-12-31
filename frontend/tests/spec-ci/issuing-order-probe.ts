/**
 * Real-browser check of the premise capture-attribution.ts rests on: Chromium
 * and Playwright deliver a main-frame `framenavigated` to Node BEFORE any
 * request or console event of the document it commits, and the previous
 * document's late events before it.
 *
 * It drives the production listeners (capture-listeners.ts) through A -> B
 * transitions the way the harness does: switch the context, then `goto`. Page A
 * keeps polling and logging while B's document response is held back, so A
 * issues requests and errors after the switch. Every entry says in its own URL
 * or text which page issued it and when, and must be stamped with that page.
 *
 * One last transition switches the context while page A's own document is still
 * held back, which is what a timed-out `goto` leaves behind: A commits late, and
 * what it then issues is still A's. Page A also opens iframes, whose own
 * navigation requests are A's too, not the page's next navigation.
 *
 * Exits 1 on any mis-stamp, and also when the late case never happened (a zero
 * count): a run that observed nothing proves nothing.
 *
 * It then runs renderer-crash-probe.ts, the same kind of check for the crash
 * recovery in live-page.ts.
 *
 * Usage: npx tsx tests/spec-ci/issuing-order-probe.ts
 */

import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { chromium, type Browser, type BrowserContext } from "@playwright/test";
import type { AttributionCtx } from "./capture-attribution";
import { attachCapture } from "./capture-listeners";
import type { ConsoleErrorEntry } from "./console-policy";
import { probeRendererCrash } from "./renderer-crash-probe";
import type { ServerErrorEntry } from "./server-error-policy";

const TRANSITIONS = 8;
const DOCUMENT_DELAY_MS = 500;
const SETTLE_MS = 250;
/** A loaded CI host can stall a renderer for seconds. */
const LATE_ENTRY_TIMEOUT_MS = 10_000;

const sleep = (ms: number): Promise<void> =>
  new Promise((resolve) => setTimeout(resolve, ms));

/** The context page `<name>` of transition `<i>` runs under. */
const ctxId = (name: string, i: string): string => `crawl:/${name}/${i}`;

const PAGE_A = `<!doctype html><title>a</title><body><script>
  const i = location.pathname.split("/")[2];
  setInterval(() => {
    const frame = document.createElement("iframe");
    frame.src = "/api/frame-a?i=" + i + "&t=" + Date.now();
    document.body.append(frame);
  }, 100);
  setInterval(() => {
    const t = Date.now();
    fetch("/api/poll-a?i=" + i + "&t=" + t).catch(() => {});
    console.error("probe-a i=" + i + " t=" + t);
  }, 20);
</script>`;
const PAGE_B = `<!doctype html><title>b</title><script>
  const i = location.pathname.split("/")[2];
  console.error("probe-b i=" + i + " t=" + Date.now());
  fetch("/api/b?i=" + i + "&t=" + Date.now()).catch(() => {});
</script>`;

interface Reply {
  status: number;
  contentType: string;
  body: string;
  delayMs: number;
}

/** The probe's site, served by either arm. */
function reply(pathname: string): Reply {
  if (pathname.startsWith("/a/"))
    return { status: 200, contentType: "text/html", body: PAGE_A, delayMs: 0 };
  if (pathname.startsWith("/late-a/"))
    return {
      status: 200,
      contentType: "text/html",
      body: PAGE_A,
      delayMs: DOCUMENT_DELAY_MS,
    };
  if (pathname.startsWith("/b/"))
    return {
      status: 200,
      contentType: "text/html",
      body: PAGE_B,
      delayMs: DOCUMENT_DELAY_MS,
    };
  // 500, so the production capture records it.
  if (pathname.startsWith("/api/"))
    return { status: 500, contentType: "text/plain", body: "no", delayMs: 0 };
  return { status: 204, contentType: "text/plain", body: "", delayMs: 0 };
}

interface ArmResult {
  a: number;
  aAfterSwitch: number;
  aLateCommit: number;
  aFrameAfterSwitch: number;
  b: number;
  misstamped: number;
  consoleA: number;
  consoleAAfterSwitch: number;
  consoleALateCommit: number;
  consoleB: number;
  consoleMisstamped: number;
}

async function runArm(
  context: BrowserContext,
  origin: string
): Promise<ArmResult> {
  const page = await context.newPage();
  const ctx: AttributionCtx = { specId: null, transitionId: "crawl" };
  const serverSink: ServerErrorEntry[] = [];
  const consoleSink: ConsoleErrorEntry[] = [];
  attachCapture(page, {
    baseOrigin: origin,
    getCtx: () => ctx,
    consoleSink,
    serverSink,
  });
  // When the harness left page A of each transition.
  const switchedAt = new Map<string, number>();
  for (let n = 0; n < TRANSITIONS; n++) {
    const i = String(n);
    ctx.specId = ctxId("a", i);
    await page.goto(`${origin}/a/${i}`, { waitUntil: "domcontentloaded" });
    await sleep(SETTLE_MS);
    ctx.specId = ctxId("b", i);
    switchedAt.set(i, Date.now());
    await page.goto(`${origin}/b/${i}`, { waitUntil: "domcontentloaded" });
    await sleep(SETTLE_MS);
  }
  const late = String(TRANSITIONS);
  const lateUrl = `${origin}/late-a/${late}`;
  ctx.specId = ctxId("a", late);
  let committed = false;
  let switchedFirst = false;
  page.on("framenavigated", (frame) => {
    if (frame.parentFrame() === null) committed = true;
  });
  const requested = page.waitForRequest(lateUrl);
  const lateGoto = page.goto(lateUrl, { waitUntil: "domcontentloaded" });
  await Promise.all([
    requested.then(() => {
      ctx.specId = ctxId("b", late);
      switchedFirst = !committed;
    }),
    lateGoto,
  ]);
  // The late page has one chance to be seen, so wait for its entries.
  const deadline = Date.now() + LATE_ENTRY_TIMEOUT_MS;
  const lateSeen = (): boolean =>
    serverSink.some((e) => new URL(e.url).searchParams.get("i") === late) &&
    consoleSink.some((e) => e.text.includes(` i=${late} `));
  while (!lateSeen() && Date.now() < deadline) await sleep(20);
  await page.close();

  // Judge by what the PAGE wrote into the entry, never by when it arrived.
  const judge = (
    entries: Array<{ issuer: "a" | "b"; i: string; t: number; specId: string }>
  ): {
    a: number;
    aAfterSwitch: number;
    aLateCommit: number;
    b: number;
    misstamped: number;
  } => {
    const issuedByA = entries.filter((e) => e.issuer === "a");
    const fromA = issuedByA.filter((e) => e.i !== late);
    return {
      a: fromA.length,
      aAfterSwitch: fromA.filter((e) => e.t > switchedAt.get(e.i)!).length,
      // Only a commit after the switch is the late case.
      aLateCommit: switchedFirst ? issuedByA.length - fromA.length : 0,
      b: entries.length - issuedByA.length,
      misstamped: entries.filter((e) => e.specId !== ctxId(e.issuer, e.i))
        .length,
    };
  };
  const server = judge(
    serverSink.map((e) => {
      const url = new URL(e.url);
      return {
        issuer: url.pathname === "/api/b" ? "b" : "a",
        i: url.searchParams.get("i") ?? "",
        t: Number(url.searchParams.get("t")),
        specId: e.specId,
      };
    })
  );
  const console_ = judge(
    consoleSink.map((e) => {
      const m = /^probe-([ab]) i=(\d+) t=(\d+)$/.exec(e.text);
      if (!m) throw new Error(`unexpected console entry: ${e.text}`);
      return {
        issuer: m[1] === "b" ? "b" : "a",
        i: m[2]!,
        t: Number(m[3]),
        specId: e.specId,
      };
    })
  );
  return {
    ...server,
    aFrameAfterSwitch: serverSink.filter((e) => {
      const { pathname, searchParams } = new URL(e.url);
      const left = switchedAt.get(searchParams.get("i") ?? "");
      return (
        pathname === "/api/frame-a" &&
        left !== undefined &&
        Number(searchParams.get("t")) > left
      );
    }).length,
    consoleA: console_.a,
    consoleAAfterSwitch: console_.aAfterSwitch,
    consoleALateCommit: console_.aLateCommit,
    consoleB: console_.b,
    consoleMisstamped: console_.misstamped,
  };
}

/** Arm 1: a real HTTP server. */
async function httpArm(browser: Browser): Promise<ArmResult> {
  const server = createServer((req, res) => {
    const r = reply(new URL(req.url ?? "/", "http://probe").pathname);
    setTimeout(() => {
      res.writeHead(r.status, { "content-type": r.contentType });
      res.end(r.body);
    }, r.delayMs);
  });
  await new Promise<void>((resolve) =>
    server.listen(0, "127.0.0.1", () => resolve())
  );
  const context = await browser.newContext();
  try {
    const { port } = server.address() as AddressInfo;
    return await runArm(context, `http://127.0.0.1:${port}`);
  } finally {
    await context.close();
    server.closeAllConnections();
    server.close();
  }
}

/** Arm 2: the same site fulfilled by `context.route`, the harness's stubs. */
async function routedArm(browser: Browser): Promise<ArmResult> {
  const context = await browser.newContext();
  try {
    await context.route("**/*", async (route) => {
      const r = reply(new URL(route.request().url()).pathname);
      if (r.delayMs > 0) await sleep(r.delayMs);
      // The page can navigate away from a request that is still being routed.
      await route
        .fulfill({
          status: r.status,
          contentType: r.contentType,
          body: r.body,
        })
        .catch(() => {});
    });
    return await runArm(context, "http://issuing-order.test");
  } finally {
    await context.close();
  }
}

async function main(): Promise<number> {
  const browser = await chromium.launch();
  let failed = false;
  try {
    const arms = await Promise.all([
      httpArm(browser).then((r) => ["http", r] as const),
      routedArm(browser).then((r) => ["routed", r] as const),
    ]);
    for (const [arm, r] of arms) {
      process.stdout.write(
        `issuing-order ${arm}: a=${r.a} a_after_switch=${r.aAfterSwitch} a_late_commit=${r.aLateCommit} a_frame_after_switch=${r.aFrameAfterSwitch} b=${r.b} misstamped=${r.misstamped} ` +
          `console_a=${r.consoleA} console_a_after_switch=${r.consoleAAfterSwitch} console_a_late_commit=${r.consoleALateCommit} console_b=${r.consoleB} console_misstamped=${r.consoleMisstamped}\n`
      );
      const unobserved = (
        [
          "a",
          "aAfterSwitch",
          "aLateCommit",
          "aFrameAfterSwitch",
          "b",
          "consoleA",
          "consoleAAfterSwitch",
          "consoleALateCommit",
          "consoleB",
        ] as const
      ).filter((k) => r[k] === 0);
      if (unobserved.length > 0) {
        process.stdout.write(
          `issuing-order ${arm}: FAILED, never observed: ${unobserved.join(", ")}\n`
        );
        failed = true;
      }
      if (r.misstamped > 0 || r.consoleMisstamped > 0) {
        process.stdout.write(
          `issuing-order ${arm}: FAILED, entries stamped with a page that did not issue them. ` +
            `Spec CI's late 5xx and console findings would gate the wrong route (capture-attribution.ts).\n`
        );
        failed = true;
      }
    }
    const crashFailures = await probeRendererCrash(browser);
    process.stdout.write(
      `renderer-crash: ${crashFailures.length === 0 ? "ok" : `FAILED, ${crashFailures.join("; ")}`}\n`
    );
    if (crashFailures.length > 0) failed = true;
  } finally {
    await browser.close();
  }
  return failed ? 1 : 0;
}

main()
  .then((code) => process.exit(code))
  .catch((err: unknown) => {
    process.stderr.write(
      `issuing-order probe: ${err instanceof Error ? (err.stack ?? err.message) : String(err)}\n`
    );
    process.exit(1);
  });

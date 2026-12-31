import { errors, type Page } from "@playwright/test";
import { isGatewayClass } from "./crawl-resample";
import { retryOnceOnCrash, type LivePage } from "./live-page";
import { leaveBlankPage } from "./same-origin-page";
import {
  REPROBE_HEADER,
  REPROBE_TIMEOUT_MS,
  reprobeInPage,
  type ServerErrorEntry,
} from "./server-error-policy";

// ---------------------------------------------------------------------------
// Gateway-class re-probe (502/503/504 transient-vs-persistent confirmation)
//
// The response capture (capture-listeners.ts) records any same-origin status
// >= 500 (per `isSameOriginServerError`). In practice the localhost:3001 →
// `api.qontinui.io` proxy intermittently returns 502/503/504 when the upstream
// blips for sub-second windows — global background calls (e.g.
// `/api/v1/operations/tenants`, fleet-devices) catch one and red the whole
// run while the page itself rendered perfectly (full_match). That's an
// upstream-availability artifact, not the backend-failure signal the invariant
// exists to surface.
//
// Distinguish the two by re-probing each captured GET gateway-class entry
// ONCE: a real persistent outage re-probes to >= 500 (kept, gates); a
// transient blip re-probes to < 500 (dropped). App 500/501/505+ pass through
// unchanged — a single app 500 is the exact signal we want to catch.
// Non-GET 5xx pass through too (re-probing a mutating verb is unsafe).
// Re-probe failures / page-evaluate errors keep the entry (ambiguous —
// default to "don't hide a possibly real failure").
//
// The re-probe runs via `page.evaluate(fetch, {credentials:'include'})` so it
// inherits the page's cookies / auth, matching the original failing request.
// ---------------------------------------------------------------------------

/**
 * The re-probe's `evaluate`, over the live page. A page opened to replace a
 * crashed one is on about:blank, where the re-probe's fetch is cross-origin: it
 * cannot answer, and Chromium logs a CORS console error that would itself gate.
 * So such a page first loads a document of `origin`. If that times out, the later
 * calls fail at once: a stall costs one timeout, not one per entry. A re-probe
 * whose renderer crashes is repeated once.
 */
export function liveEvaluate(
  live: LivePage<Page>,
  origin: string
): Pick<Page, "evaluate"> {
  let unloadable: { error: unknown } | null = null;
  const evaluate = (fn: never, arg: never): Promise<unknown> =>
    retryOnceOnCrash(() =>
      live.run(async (page) => {
        if (unloadable) throw unloadable.error;
        await leaveBlankPage(page, origin).catch((error: unknown) => {
          if (error instanceof errors.TimeoutError) unloadable = { error };
          throw error;
        });
        return page.evaluate(fn, arg);
      })
    );
  return { evaluate: evaluate as Page["evaluate"] };
}

export async function confirmGatewayPersistence(
  page: Pick<Page, "evaluate">,
  entries: ServerErrorEntry[]
): Promise<{ kept: ServerErrorEntry[]; dropped: ServerErrorEntry[] }> {
  const kept: ServerErrorEntry[] = [];
  const dropped: ServerErrorEntry[] = [];
  // URLs that already returned no status in this call, so one hung endpoint
  // costs one timeout however many times it failed.
  const unanswered = new Set<string>();
  for (const e of entries) {
    if (!isGatewayClass(e) || unanswered.has(e.url)) {
      kept.push(e);
      continue;
    }
    let reprobed: number;
    try {
      reprobed = await page.evaluate(reprobeInPage, {
        url: e.url,
        header: REPROBE_HEADER,
        timeoutMs: REPROBE_TIMEOUT_MS,
      });
    } catch {
      kept.push(e);
      continue;
    }
    if (reprobed === 0) unanswered.add(e.url);
    if (reprobed >= 100 && reprobed < 500) {
      dropped.push(e);
    } else {
      kept.push(e);
    }
  }
  return { kept, dropped };
}

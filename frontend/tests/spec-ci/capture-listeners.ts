/**
 * The Playwright listeners behind Spec CI's two run-level invariants: critical
 * console errors (console-policy.ts) and same-origin HTTP 5xx
 * (server-error-policy.ts).
 *
 * They live outside run-spec-ci.ts, which runs `main()` on import, so that
 * issuing-order-probe.ts can exercise the production listeners in a real
 * browser.
 */

import type { Page, Request as PwRequest } from "@playwright/test";
import {
  createRequestAttributor,
  UNATTRIBUTED,
  type AttributionCtx,
  type RequestAttributor,
} from "./capture-attribution";
import {
  classifyConsole,
  type ConsoleErrorEntry,
  type ConsoleLevel,
} from "./console-policy";
import {
  isHarnessReprobe,
  isSameOriginServerError,
  type ServerErrorEntry,
} from "./server-error-policy";

export interface CaptureOptions {
  /** Only responses from this origin can gate. */
  baseOrigin: string;
  /** The harness's live context. */
  getCtx: () => AttributionCtx;
  consoleSink: ConsoleErrorEntry[];
  serverSink: ServerErrorEntry[];
}

/**
 * Attach both captures to a page. Call it on EVERY page the harness drives (the
 * shared authed page and each unauth page), before the first navigation.
 *
 * Returns the attributor's request lookup, so another listener on the same page
 * can stamp a response with the document that issued it.
 *
 * Both captures share one attributor, so they agree on which document the page
 * holds. Its premise is that a main-frame `framenavigated` reaches Node after
 * its navigation's `request` and before any `request` or `console` event of the
 * document it commits; issuing-order-probe.ts checks that in Chromium on every Spec CI run.
 */
export function attachCapture(
  page: Page,
  opts: CaptureOptions
): (request: PwRequest) => AttributionCtx {
  const attributor = createRequestAttributor<PwRequest>(opts.getCtx);
  page.on("framenavigated", (frame) => {
    if (frame.parentFrame() === null) attributor.documentCommitted();
  });
  attachConsoleCapture(page, attributor, opts.consoleSink);
  attachResponseCapture(page, opts.baseOrigin, attributor, opts.serverSink);
  return (request) => attributor.ctxFor(request);
}

/** Whether a request asks for the page's own next document. */
function isMainNavigation(request: PwRequest): boolean {
  if (!request.isNavigationRequest()) return false;
  try {
    return request.frame().parentFrame() === null;
  } catch {
    // Playwright throws while the frame does not exist yet, which is only the
    // case for the first navigation of a new page.
    return true;
  }
}

/** Push gate-relevant (critical) `console` and `pageerror` events to `sink`. */
function attachConsoleCapture(
  page: Page,
  attributor: RequestAttributor<PwRequest>,
  sink: ConsoleErrorEntry[]
): void {
  const capture = (
    level: ConsoleLevel,
    text: string,
    stack: string | null
  ): void => {
    // pageerrors go through the same classifier as console events so the
    // network-noise denylist (e.g. aborted "Failed to fetch" rejections)
    // applies to them too; otherwise the gate reds on environmental fetch
    // failures on every page.
    if (classifyConsole(level, text) !== "critical") return;
    const ctx = attributor.stampNow();
    sink.push({
      specId: ctx.specId ?? UNATTRIBUTED,
      transitionId: ctx.transitionId,
      level,
      text,
      stack,
      ts: Date.now(),
    });
  };
  page.on("console", (msg) => {
    capture(msg.type() as ConsoleLevel, msg.text(), null);
  });
  page.on("pageerror", (err) => {
    capture("pageerror", err.message, err.stack ?? null);
  });
}

/**
 * Push same-origin 5xx responses to `sink`, stamped with the context of the
 * document that issued the REQUEST. The `response` event can arrive after the
 * harness has moved on, and a finding stamped with the next route's id gates a
 * page that never made the request (Spec CI run 48795118014: a registry 502
 * gated /admin/coord/agent-skills, which never calls that endpoint).
 */
function attachResponseCapture(
  page: Page,
  baseOrigin: string,
  attributor: RequestAttributor<PwRequest>,
  sink: ServerErrorEntry[]
): void {
  page.on("request", (request) => {
    attributor.noteRequest(request, {
      isMainNavigation: isMainNavigation(request),
      redirectedFrom: request.redirectedFrom(),
    });
  });
  page.on("response", (response) => {
    const status = response.status();
    const url = response.url();
    if (!isSameOriginServerError(url, status, baseOrigin)) return;
    const request = response.request();
    // The harness's own gateway re-probe is not an app request; see
    // REPROBE_HEADER for how recording it misattributed a finding.
    if (isHarnessReprobe(request.headers())) return;
    const ctx = attributor.ctxFor(request);
    sink.push({
      specId: ctx.specId ?? UNATTRIBUTED,
      transitionId: ctx.transitionId,
      url,
      status,
      method: request.method(),
      ts: Date.now(),
    });
  });
}

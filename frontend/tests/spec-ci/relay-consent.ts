/**
 * Lets a spec's transitions reach the page.
 *
 * A transition's action goes through the UI Bridge relay to the tab
 * (src/lib/ui-bridge/spec-ci-execute-action.ts). A production build mounts the
 * relay listener only for a user who opted in to the co-pilot and granted it for
 * this browser session (src/lib/ui-bridge/co-pilot-gates.ts). Spec CI's browser
 * had done neither, so every action failed with "No browser connected" (plan
 * 2026-12-01-spec-ci-counts-a-failing-transition-as-not-executed-so-its-behavioural-checks-are-green-while-they-fail,
 * Phase 5).
 *
 * The opt-in is given in the browser only, and only while a spec with
 * transitions runs: every other page, the route crawl included, renders as it
 * does for a user who never opted in. A signed-out spec runs in a context of its
 * own, so that context gets it too.
 */

import type { BrowserContext } from "@playwright/test";

/** The sessionStorage entry src/hooks/useCoPilotSessionConsent.ts reads. */
export const SESSION_CONSENT = {
  key: "qontinui_copilot_session_consent",
  value: "granted",
} as const;

/** The key src/hooks/useCoPilotPreference.ts reads in the preferences body. */
export const PREFERENCE_KEY = "ui_bridge_co_pilot_enabled";

/** The relay lists a tab well under a second after it loads; this is slack. */
export const RELAY_WAIT_MS = 15_000;
const RELAY_POLL_INTERVAL_MS = 250;

/** Does this spec have transitions, and so need the relay? */
export function needsRelay(doc: unknown): boolean {
  const transitions = (doc as { transitions?: unknown } | null)?.transitions;
  return Array.isArray(transitions) && transitions.length > 0;
}

/**
 * A tab heartbeat with the registration the relay requires, or null when it
 * already carries one or is not a heartbeat this can read.
 *
 * The app names the tab from the bearer token a sign-in leaves in the tab. Spec
 * CI signs in with a cookie, so there is no such token, the heartbeat goes out
 * unnamed, and the relay refuses it with a critical console error. Where the
 * relay checks identity, the route puts the verified user in place of this one.
 */
export function withRegistration(heartbeat: string | null): string | null {
  let body: unknown;
  try {
    body = JSON.parse(heartbeat ?? "");
  } catch {
    return null;
  }
  if (typeof body !== "object" || body === null || Array.isArray(body)) {
    return null;
  }
  if ("registrationMetadata" in body) return null;
  return JSON.stringify({
    ...body,
    registrationMetadata: { userId: "spec-ci", sessionId: "spec-ci" },
  });
}

/**
 * Ready a browser context for the opt-in. This alone opens nothing: the relay
 * listener also asks for the preference (`PREFERENCE_KEY`). Every context that
 * runs specs needs it, or its transitions never reach the page.
 */
export async function prepareRelayConsent(
  context: Pick<BrowserContext, "addInitScript" | "route">
): Promise<void> {
  await context.addInitScript(({ key, value }) => {
    try {
      window.sessionStorage.setItem(key, value);
    } catch {
      /* sessionStorage unavailable: the relay wait reports it */
    }
  }, SESSION_CONSENT);
  await context.route("**/api/ui-bridge/heartbeat", (route) => {
    const postData = withRegistration(route.request().postData());
    return route.continue(postData === null ? {} : { postData });
  });
}

/**
 * Did the tab answer this snapshot request just now? The request names the tab,
 * so without its answer the relay reports a failure. A fallback to the relay's
 * cache is still `success: true`, says so in `_meta`, and does not count.
 */
export function isLiveAnswer(ok: boolean, body: unknown): boolean {
  const answer = body as {
    success?: unknown;
    _meta?: { fallback?: unknown };
    data?: { _meta?: { fallback?: unknown } };
  } | null;
  return (
    ok &&
    answer?.success === true &&
    answer._meta?.fallback !== true &&
    answer.data?._meta?.fallback !== true
  );
}

/** What one look at the relay from inside the page found. */
export interface RelayReading {
  /** This tab's own id, or null when the bridge has not set one. */
  tabId: string | null;
  /** The id of the relay's primary tab, or null when it lists none. */
  primaryTabId: string | null;
  /** The relay's answer to a snapshot request, or null when none was sent. */
  snapshot: { ok: boolean; body: unknown } | null;
}

/** Why the relay cannot drive this tab yet, or null when it can. */
export function relayGap(reading: RelayReading): string | null {
  if (reading.primaryTabId === null) return "the relay lists no tab";
  if (reading.primaryTabId !== reading.tabId) {
    return "the relay sends commands to another tab";
  }
  // The tab id outlives a navigation, so the listing alone can be the last
  // document's.
  const { snapshot } = reading;
  if (snapshot === null || !isLiveAnswer(snapshot.ok, snapshot.body)) {
    return "the tab is listed but does not answer";
  }
  return null;
}

/** Poll until the relay can drive this tab; the last gap when it never can. */
export async function waitForRelay(
  io: {
    read: () => Promise<RelayReading>;
    sleep: (ms: number) => Promise<void>;
    now: () => number;
  },
  boundMs: number = RELAY_WAIT_MS
): Promise<string | null> {
  const deadline = io.now() + boundMs;
  for (;;) {
    let gap: string | null;
    try {
      gap = relayGap(await io.read());
    } catch (e) {
      gap = `the page could not read the relay (${e instanceof Error ? e.message : String(e)})`;
    }
    if (gap === null || io.now() >= deadline) return gap;
    await io.sleep(RELAY_POLL_INTERVAL_MS);
  }
}

/**
 * One reading of the relay. Runs INSIDE the page (`page.evaluate`), so it may
 * use nothing from this module, nor name an inner function: the loader wraps
 * those in a helper the page does not have.
 */
export async function readRelayInPage(): Promise<RelayReading> {
  const tabId = window.sessionStorage.getItem("__uiBridge_tabId");
  const listed = await fetch("/api/ui-bridge/tabs", { credentials: "include" });
  const tabs: Array<{ tabId?: string; isPrimary?: boolean }> =
    (await listed.json())?.data?.tabs ?? [];
  const primaryTabId = tabs.find((t) => t.isPrimary)?.tabId ?? null;
  if (primaryTabId === null || primaryTabId !== tabId) {
    return { tabId, primaryTabId, snapshot: null };
  }
  // Unnamed, the relay could answer for another tab, or from its cache.
  const snapshot = await fetch(
    `/api/ui-bridge/control/snapshot?tabId=${encodeURIComponent(tabId)}`,
    { credentials: "include" }
  );
  const { success, _meta, data } = await snapshot.json();
  return {
    tabId,
    primaryTabId,
    snapshot: {
      ok: snapshot.ok,
      body: { success, _meta, data: { _meta: data?._meta } },
    },
  };
}

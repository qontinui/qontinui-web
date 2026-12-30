/**
 * Lets a signed-in spec's transitions reach the page.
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
 * does for a user who never opted in.
 */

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

/** What one look at the relay from inside the page found. */
export interface RelayReading {
  /** This tab's own id, or null when the bridge has not set one. */
  tabId: string | null;
  /** The id of the tab the relay sends commands to, or null when it has none. */
  primaryTabId: string | null;
  /** Whether a command sent through the relay came back answered by a page. */
  answered: boolean;
}

/** Why the relay cannot drive this tab yet, or null when it can. */
export function relayGap(reading: RelayReading): string | null {
  if (reading.primaryTabId === null) return "the relay lists no tab";
  if (reading.primaryTabId !== reading.tabId) {
    return "the relay sends commands to another tab";
  }
  // The tab id outlives a navigation, so the listing alone can be the last
  // document's.
  if (!reading.answered) return "the tab is listed but does not answer";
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
    return { tabId, primaryTabId, answered: false };
  }
  const snapshot = await fetch("/api/ui-bridge/control/snapshot", {
    credentials: "include",
  });
  const body = await snapshot.json();
  return {
    tabId,
    primaryTabId,
    answered: snapshot.ok && body?.success !== false,
  };
}

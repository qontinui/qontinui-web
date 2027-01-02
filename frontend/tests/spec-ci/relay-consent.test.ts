import { afterEach, describe, expect, it, vi } from "vitest";
import { isCoPilotConsentSatisfied } from "@/lib/ui-bridge/co-pilot-gates";
import { __CO_PILOT_SESSION_CONSENT_KEY__ } from "@/hooks/useCoPilotSessionConsent";
import {
  needsRelay,
  prepareRelayConsent,
  readRelayInPage,
  relayGap,
  SESSION_CONSENT,
  waitForRelay,
  withRegistration,
  type RelayReading,
} from "./relay-consent";

const ready: RelayReading = {
  tabId: "a",
  primaryTabId: "a",
  snapshot: { ok: true, body: { success: true } },
};
const answer = (ok: boolean, body: unknown): RelayReading => ({
  ...ready,
  snapshot: { ok, body },
});

describe("the consent this harness seeds", () => {
  it("is what the app's own gate asks for", () => {
    expect(SESSION_CONSENT.key).toBe(__CO_PILOT_SESSION_CONSENT_KEY__);
    const gate = (preferenceEnabled: boolean) =>
      isCoPilotConsentSatisfied({
        loopbackDev: false,
        preferenceEnabled,
        consentState: SESSION_CONSENT.value,
      });
    expect(gate(true)).toBe(true);
    // Without the preference, which only specs with transitions get, the
    // seeded session value opens nothing.
    expect(gate(false)).toBe(false);
  });
});

describe("needsRelay", () => {
  it("is true only for a spec with transitions", () => {
    expect(needsRelay({ transitions: [{ id: "t" }] })).toBe(true);
    expect(needsRelay({ transitions: [] })).toBe(false);
    expect(needsRelay({})).toBe(false);
    expect(needsRelay(null)).toBe(false);
  });
});

describe("withRegistration", () => {
  it("names a heartbeat that names no user", () => {
    expect(JSON.parse(withRegistration('{"tabId":"a"}')!)).toEqual({
      tabId: "a",
      registrationMetadata: { userId: "spec-ci", sessionId: "spec-ci" },
    });
  });

  it.each([
    '{"tabId":"a","registrationMetadata":{"userId":"u","sessionId":"s"}}',
    "[]",
    "not json",
    null,
  ])("leaves %j alone", (body) => {
    expect(withRegistration(body)).toBeNull();
  });
});

describe("prepareRelayConsent", () => {
  type Context = Parameters<typeof prepareRelayConsent>[0];

  async function prepared() {
    const addInitScript = vi.fn();
    const route = vi.fn();
    await prepareRelayConsent({ addInitScript, route } as unknown as Context);
    return { addInitScript, route };
  }

  it("grants the session consent before any page script runs", async () => {
    const { addInitScript } = await prepared();
    const [script, entry] = addInitScript.mock.calls[0]!;
    window.sessionStorage.clear();
    script(entry);
    expect(window.sessionStorage.getItem(SESSION_CONSENT.key)).toBe(
      SESSION_CONSENT.value
    );
  });

  it("names the heartbeats that name no user, and passes the others on", async () => {
    const { route } = await prepared();
    const [pattern, handler] = route.mock.calls[0]!;
    expect(pattern).toBe("**/api/ui-bridge/heartbeat");
    const sent = async (body: string) => {
      const continued = vi.fn();
      await handler({
        request: () => ({ postData: () => body }),
        continue: continued,
      });
      return continued.mock.calls[0]![0];
    };
    expect(JSON.parse((await sent('{"tabId":"a"}')).postData)).toEqual({
      tabId: "a",
      registrationMetadata: { userId: "spec-ci", sessionId: "spec-ci" },
    });
    expect(await sent('{"registrationMetadata":{"userId":"u"}}')).toEqual({});
  });
});

describe("relayGap", () => {
  it("is null only when this tab is primary and answers", () => {
    expect(relayGap(ready)).toBeNull();
  });

  it.each([
    [{ ...ready, primaryTabId: null }, /lists no tab/],
    [{ ...ready, primaryTabId: "b" }, /another tab/],
    [{ ...ready, tabId: null }, /another tab/],
    [{ ...ready, snapshot: null }, /does not answer/],
    [answer(false, { success: true }), /does not answer/],
    [answer(true, { success: false }), /does not answer/],
    [answer(true, null), /does not answer/],
    [
      answer(true, { success: true, _meta: { fallback: true } }),
      /does not answer/,
    ],
    [
      answer(true, { success: true, data: { _meta: { fallback: true } } }),
      /does not answer/,
    ],
  ])("names the gap in %j", (reading, message) => {
    expect(relayGap(reading)).toMatch(message);
  });
});

describe("readRelayInPage", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    window.sessionStorage.clear();
  });

  it("asks for the snapshot of its own tab by name", async () => {
    window.sessionStorage.setItem("__uiBridge_tabId", "own/tab");
    const tabs = [{ tabId: "other" }, { tabId: "own/tab", isPrimary: true }];
    const fetchStub = vi.fn(async (url: string) =>
      Response.json(
        url === "/api/ui-bridge/tabs" ? { data: { tabs } } : { success: true }
      )
    );
    vi.stubGlobal("fetch", fetchStub);
    expect(relayGap(await readRelayInPage())).toBeNull();
    expect(fetchStub.mock.calls.map(([url]) => url)).toEqual([
      "/api/ui-bridge/tabs",
      "/api/ui-bridge/control/snapshot?tabId=own%2Ftab",
    ]);
  });
});

describe("waitForRelay", () => {
  function io(readings: Array<RelayReading | Error>) {
    let t = 0;
    let reads = 0;
    return {
      reads: () => reads,
      read: async () => {
        const next = readings[Math.min(reads++, readings.length - 1)]!;
        if (next instanceof Error) throw next;
        return next;
      },
      sleep: async (ms: number) => {
        t += ms;
      },
      now: () => t,
    };
  }

  it("waits for the tab to attach", async () => {
    const page = io([
      new Error("navigating"),
      { ...ready, primaryTabId: null },
      ready,
    ]);
    expect(await waitForRelay(page, 5_000)).toBeNull();
    expect(page.reads()).toBe(3);
  });

  it("stops at the bound and says what was missing", async () => {
    const page = io([{ ...ready, primaryTabId: null }]);
    expect(await waitForRelay(page, 1_000)).toBe("the relay lists no tab");
    expect(page.now()).toBe(1_000);
  });

  it("carries the page's own error", async () => {
    expect(await waitForRelay(io([new Error("boom")]), 0)).toBe(
      "the page could not read the relay (boom)"
    );
  });
});

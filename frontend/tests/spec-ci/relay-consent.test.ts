import { describe, expect, it } from "vitest";
import { isCoPilotConsentSatisfied } from "@/lib/ui-bridge/co-pilot-gates";
import { __CO_PILOT_SESSION_CONSENT_KEY__ } from "@/hooks/useCoPilotSessionConsent";
import {
  needsRelay,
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

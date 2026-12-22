/**
 * Arming tests: production installs the beacon through TelemetryBeaconInit in
 * the root layout, so what a page load does is pinned through it: the
 * abort/timeout contract (plan
 * 2026-11-23-an-exec-mode-pass-draws-an-unattributed-load-time-429, Phase 5),
 * and the in-house target with its page signals (plan
 * 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7).
 */
import { render } from "@testing-library/react";
import { useReportWebVitals } from "next/web-vitals";
import { afterEach, beforeEach, expect, it, vi } from "vitest";

import { uninstallBeacon } from "@/lib/telemetry/beacon";

import { TelemetryBeaconInit } from "./telemetry-beacon-init";

// The real hook, observed: jsdom measures no vitals of its own.
vi.mock("next/web-vitals", async (original) => {
  const real = await original<typeof import("next/web-vitals")>();
  return { useReportWebVitals: vi.fn(real.useReportWebVitals) };
});

const DSN = "https://abc123def456@o4509.ingest.de.sentry.io/1234567";
const INGEST_HOST = "https://o4509.ingest.de.sentry.io";

beforeEach(() => {
  uninstallBeacon();
  Object.defineProperty(navigator, "globalPrivacyControl", {
    configurable: true,
    value: undefined,
  });
  Object.defineProperty(navigator, "doNotTrack", {
    configurable: true,
    value: null,
  });
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: undefined,
  });
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH", "");
  vi.mocked(useReportWebVitals).mockClear();
});

afterEach(() => {
  uninstallBeacon();
  vi.unstubAllEnvs();
});

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

it("TelemetryBeaconInit installs a beacon that skips aborts and reports timeouts", async () => {
  const ingest: string[] = [];
  Object.defineProperty(window, "fetch", {
    configurable: true,
    writable: true,
    value: vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      if (url.startsWith(INGEST_HOST)) {
        ingest.push(String(init?.body ?? ""));
        return Promise.resolve(new Response(null, { status: 200 }));
      }
      // Platform behaviour: an aborted request rejects with the signal's reason.
      return new Promise<Response>((_resolve, reject) => {
        const signal = init?.signal;
        if (signal?.aborted) return reject(signal.reason);
        signal?.addEventListener("abort", () => reject(signal.reason));
      });
    }),
  });
  const unwrapped = window.fetch;

  render(<TelemetryBeaconInit />);
  expect(window.fetch).not.toBe(unwrapped); // the beacon wrapped fetch

  // A navigation-aborted request: the default AbortError reason.
  const nav = new AbortController();
  const navigated = window.fetch(
    "https://api.qontinui.example/api/v1/operations/runners",
    { signal: nav.signal }
  );
  nav.abort();
  await expect(navigated).rejects.toMatchObject({ name: "AbortError" });
  await settle();
  expect(ingest).toHaveLength(0);

  // A client timeout: the typed TimeoutError reason.
  const timer = new AbortController();
  const timedOut = window.fetch(
    "https://api.qontinui.example/api/v1/operations/runners",
    { signal: timer.signal }
  );
  timer.abort(new DOMException("Request timed out", "TimeoutError"));
  await expect(timedOut).rejects.toMatchObject({ name: "TimeoutError" });
  await settle();
  expect(ingest).toHaveLength(1);
  expect(ingest[0]).toContain("TimeoutError");
});

it("TelemetryBeaconInit reports the page load, its web vitals and a failed request in-house", async () => {
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", "");
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH", "/ingest");
  const sent: Array<Record<string, unknown>> = [];
  Object.defineProperty(window, "fetch", {
    configurable: true,
    writable: true,
    value: vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      if (String(input) !== "/ingest") {
        return new Response(null, { status: 503 });
      }
      sent.push(JSON.parse(String(init?.body)));
      return new Response(null, { status: 204 });
    }),
  });

  const { rerender } = render(<TelemetryBeaconInit />);
  rerender(<TelemetryBeaconInit />);
  const callbacks = vi.mocked(useReportWebVitals).mock.calls.map(([f]) => f);
  // A new identity would make the hook register its observers again.
  expect(new Set(callbacks).size).toBe(1);
  const metric = { name: "LCP", rating: "good", value: 1200 };
  callbacks[0]!(metric as unknown as Parameters<(typeof callbacks)[0]>[0]);
  await window.fetch("https://api.qontinui.example/api/v1/operations/runners");
  await settle();

  expect(
    sent.map((e) => [e.kind, e.vital_name ?? e.request_host, e.vital_rating])
  ).toEqual([
    ["page_view", undefined, undefined],
    ["web_vital", "LCP", "good"],
    ["fetch_failure", "api.qontinui.example", undefined],
  ]);
});

it("with the kill switch off, TelemetryBeaconInit observes and sends nothing", async () => {
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "");
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH", "/ingest");
  const fetchBefore = vi.fn();
  Object.defineProperty(window, "fetch", {
    configurable: true,
    writable: true,
    value: fetchBefore,
  });
  render(<TelemetryBeaconInit />);
  await settle();
  expect(window.fetch).toBe(fetchBefore);
  expect(fetchBefore).not.toHaveBeenCalled();
  expect(useReportWebVitals).not.toHaveBeenCalled();
});

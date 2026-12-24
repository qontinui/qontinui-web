/**
 * Arming tests: production installs the beacon through TelemetryBeaconInit in
 * the root layout, so what a page load does is pinned through it: the
 * abort/timeout contract (plan
 * 2026-11-23-an-exec-mode-pass-draws-an-unattributed-load-time-429, Phase 5),
 * the in-house target, its page signals, and the names it leaves out of an
 * address, and an app that stays on the screen whatever the beacon meets (plan
 * 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phases 7 and 17).
 */
import { render, screen } from "@testing-library/react";
import { UNDERSCORE_NOT_FOUND_ROUTE } from "next/dist/shared/lib/constants";
import { useReportWebVitals } from "next/web-vitals";
import { useEffect } from "react";
import { afterEach, beforeEach, expect, it, onTestFinished, vi } from "vitest";

import { uninstallBeacon } from "@/lib/telemetry/beacon";

import { TelemetryBeaconInit } from "./telemetry-beacon-init";

// The real hook, observed: jsdom measures no vitals of its own.
vi.mock("next/web-vitals", async (original) => {
  const real = await original<typeof import("next/web-vitals")>();
  return { useReportWebVitals: vi.fn(real.useReportWebVitals) };
});

// The page the router shows. Outside a router the real hooks answer `null` too.
let page: {
  pathname: string;
  params: Record<string, string>;
  segments: string[];
} | null = null;
vi.mock("next/navigation", () => ({
  usePathname: () => page?.pathname ?? null,
  useParams: () => page?.params ?? null,
  useSelectedLayoutSegments: () => page?.segments ?? null,
}));

/** The beacon of a test's own page load (`freshPageLoad`). */
let freshBeacon: typeof import("@/lib/telemetry/beacon") | null = null;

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
  freshBeacon?.uninstallBeacon();
  freshBeacon = null;
  vi.unstubAllEnvs();
  page = null;
  window.history.replaceState(null, "", "/");
});

const settle = async () => {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
};

/** A site with the in-house target alone: what it is sent, the app's API down. */
function inhouseSite(): Array<Record<string, unknown>> {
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
  return sent;
}

/**
 * The root layout on a page load of its own, with the app beside the beacon. The
 * tests that do not call this share one page load, which sends one page_view.
 */
async function freshPageLoad() {
  vi.resetModules();
  const { TelemetryBeaconInit } = await import("./telemetry-beacon-init");
  const beacon = await import("@/lib/telemetry/beacon");
  freshBeacon = beacon;
  const layout = () => (
    <>
      <TelemetryBeaconInit />
      <main>the app</main>
    </>
  );
  return { beacon, layout };
}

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
  const sent = inhouseSite();
  page = {
    pathname: "/overview/wiki/salary-review",
    params: { slug: "salary-review" },
    segments: ["(app)", "overview", "wiki", "salary-review"],
  };
  const { rerender } = render(<TelemetryBeaconInit />);
  // A client-side navigation. The router percent-encodes `&` in a parameter.
  page = {
    pathname: "/admin/coord/computers/josh&co/logs",
    params: { computerId: "josh%26co" },
    segments: ["(app)", "admin", "coord", "computers", "josh%26co", "logs"],
  };
  rerender(<TelemetryBeaconInit />);
  // Back, which changes the address bar before the router follows.
  window.history.replaceState(null, "", "/overview/wiki/salary-review");

  const callbacks = vi.mocked(useReportWebVitals).mock.calls.map(([f]) => f);
  // A new identity would make the hook register its observers again.
  expect(new Set(callbacks).size).toBe(1);
  const metric = { name: "LCP", rating: "good", value: 1200 };
  callbacks[0]!(metric as unknown as Parameters<(typeof callbacks)[0]>[0]);
  await window.fetch("https://api.qontinui.example/api/v1/operations/runners");
  await settle();

  expect(
    sent.map((e) => [e.kind, e.vital_name ?? e.request_host, e.route_template])
  ).toEqual([
    ["page_view", undefined, "/overview/wiki/:id"],
    ["web_vital", "LCP", "/overview/wiki/:id"],
    [
      "fetch_failure",
      "api.qontinui.example",
      "/admin/coord/computers/:id/logs",
    ],
  ]);
});

it("TelemetryBeaconInit reports every address that matches no page as one route", async () => {
  const { layout } = await freshPageLoad();
  const sent = inhouseSite();
  page = {
    pathname: "/overview/wikis/salary-review",
    params: {},
    segments: [UNDERSCORE_NOT_FOUND_ROUTE],
  };
  render(layout());
  await window.fetch("https://api.qontinui.example/api/v1/operations/runners");
  await settle();

  expect(sent.at(-1)).toMatchObject({
    kind: "fetch_failure",
    route_template: "/_not-found",
  });
});

it("where window.fetch cannot be replaced, TelemetryBeaconInit leaves the app on the screen and reports the page load", async () => {
  const { layout } = await freshPageLoad();
  const sent = inhouseSite();
  const { fetch } = window;
  Object.defineProperty(window, "fetch", {
    configurable: true, // the next test puts its own there
    get: () => fetch,
  });

  render(layout());
  await settle();

  expect(screen.getByText("the app")).toBeInTheDocument();
  expect(sent.map((e) => e.kind)).toEqual(["page_view"]);
});

it("where window.onerror cannot be set, TelemetryBeaconInit leaves the app on the screen and reports the page load", async () => {
  const { layout } = await freshPageLoad();
  const sent = inhouseSite();
  const own = Object.getOwnPropertyDescriptor(window, "onerror")!;
  const setOnError = vi.fn(() => {
    throw new TypeError("onerror is locked");
  });
  Object.defineProperty(window, "onerror", {
    configurable: true,
    get: () => null,
    set: setOnError,
  });
  onTestFinished(() => {
    Object.defineProperty(window, "onerror", own);
  });

  render(layout());
  await settle();

  expect(setOnError).toHaveBeenCalled();
  expect(screen.getByText("the app")).toBeInTheDocument();
  expect(sent.map((e) => e.kind)).toEqual(["page_view"]);
});

it("when part of it throws, TelemetryBeaconInit leaves the app on the screen and later reports name their page", async () => {
  const { beacon, layout } = await freshPageLoad();
  const sent = inhouseSite();
  const logged = vi.spyOn(console, "error").mockImplementation(() => {});
  onTestFinished(() => logged.mockRestore());
  vi.mocked(useReportWebVitals).mockImplementationOnce(function useBroken() {
    useEffect(() => {
      throw new Error("no web vitals");
    }, []);
  });

  const { rerender } = render(layout());
  await settle();
  expect(logged).toHaveBeenCalled(); // the boundary logs what it catches
  expect(document.body.textContent).toBe("the app"); // and shows no error card

  page = {
    pathname: "/overview/wiki/salary-review",
    params: { slug: "salary-review" },
    segments: ["(app)", "overview", "wiki", "salary-review"],
  };
  rerender(layout());
  beacon.captureReactError(new Error("on the new page"));
  await settle();
  expect(sent.at(-1)).toMatchObject({
    kind: "react_error",
    route_template: "/overview/wiki/:id",
  });
});

it("when no report can be built, TelemetryBeaconInit leaves the app on the screen", async () => {
  const { layout } = await freshPageLoad();
  const uuid = vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
    throw new Error("no random numbers");
  });
  const logged = vi.spyOn(console, "error");
  onTestFinished(() => {
    uuid.mockRestore();
    logged.mockRestore();
  });
  const sent = inhouseSite();

  render(layout());
  await settle();

  expect(uuid).toHaveBeenCalled(); // the page_view was tried
  expect(screen.getByText("the app")).toBeInTheDocument();
  expect(sent).toEqual([]);
  // The beacon's error boundary logs what it catches, so it caught nothing.
  expect(logged).not.toHaveBeenCalled();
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

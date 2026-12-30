/**
 * The beacon's in-house target, its page signals and the opt-out setting.
 *
 * Plan 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7 (tests 1-5 and 10).
 *
 * A page load is a fresh module graph here (`pageLoad`): the sampling decision,
 * the one `page_view` and the session hash all live in module memory, so each
 * test starts the way a browser does.
 */

import { readFileSync } from "fs";
import { NEXT_RSC_UNION_QUERY } from "next/dist/client/components/app-router-headers";
import { join } from "path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

/** What the build puts in the variable once the upstream resolves. */
const PATH = "/api/v1/client-telemetry/events";

/** The backend's published rule for a host: anything else is a 422. */
const INGEST_HOST = new RegExp(
  JSON.parse(
    readFileSync(join(__dirname, "../api-client/openapi-schema.json"), "utf8")
  ).paths[PATH].post.requestBody.content["application/json"].schema.properties
    .request_host.anyOf[0].pattern
);
const DSN = "https://abc123def456@o4509.ingest.de.sentry.io/1234567";
const SENTRY = "https://o4509.ingest.de.sentry.io";
const OPT_OUT_KEY = "qontinui.telemetry.optOut";

/** All the fields an in-house event may carry. */
const ALLOWED_FIELDS = [
  "count",
  "failure_class",
  "kind",
  "origin",
  "release",
  "request_host",
  "route_template",
  "sample_rate",
  "session_hash",
  "surface",
  "vital_name",
  "vital_rating",
];

type Beacon = typeof import("./beacon");
type PageSignals = typeof import("./page-signals");

interface Sent {
  url: string;
  init: RequestInit;
  event: Record<string, unknown>;
}

/** The network as the page sees it, and everything that left through it. */
interface Network {
  inhouse: Sent[];
  sentry: string[];
  sendBeaconCalls: number;
  inhouseAnswer: () => Response;
  /** May reject, as a blocked request does, or throw at once. */
  sentryAnswer: () => Response | Promise<Response>;
  appAnswer: () => Response | Promise<Response>;
}

let net: Network;
let beacon: Beacon | null = null;

/**
 * A fresh page load, with the beacon module loaded, told the page as the root
 * layout tells it, and nothing installed.
 */
async function pageLoad(
  pathname = "/projects/42",
  params: Record<string, string> = { projectId: "42" }
): Promise<Beacon> {
  beacon?.uninstallBeacon();
  vi.resetModules();
  beacon = await import("./beacon");
  beacon.setPage(pathname, params);
  return beacon;
}

/** The page-signal module of the current page load. */
function pageSignals(): Promise<PageSignals> {
  return import("./page-signals");
}

/** Let un-awaited sends and their answers settle. */
async function settle(): Promise<void> {
  for (let i = 0; i < 5; i++) await new Promise((r) => setTimeout(r, 0));
}

/** A request of the app's own, through whatever wraps `window.fetch` now. */
async function appRequest(url: string): Promise<void> {
  await window.fetch(url);
  await settle();
}

function kinds(sent: Sent[] = net.inhouse): unknown[] {
  return sent.map((s) => s.event.kind);
}

function browserSignal(
  name: "globalPrivacyControl" | "doNotTrack",
  v: unknown
) {
  Object.defineProperty(navigator, name, { configurable: true, value: v });
}

beforeEach(() => {
  browserSignal("globalPrivacyControl", undefined);
  browserSignal("doNotTrack", null);
  window.localStorage.clear();
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", "");
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH", PATH);

  net = {
    inhouse: [],
    sentry: [],
    sendBeaconCalls: 0,
    inhouseAnswer: () => new Response(null, { status: 204 }),
    sentryAnswer: () => new Response(null, { status: 200 }),
    appAnswer: () => new Response("{}", { status: 504 }),
  };
  Object.defineProperty(navigator, "sendBeacon", {
    configurable: true,
    value: () => {
      net.sendBeaconCalls += 1;
      return true;
    },
  });
  Object.defineProperty(window, "fetch", {
    configurable: true,
    writable: true,
    value: (input: RequestInfo | URL, init: RequestInit = {}) => {
      const url = String(input);
      if (url === PATH) {
        const event = JSON.parse(String(init.body ?? "{}"));
        net.inhouse.push({ url, init, event });
        return Promise.resolve(net.inhouseAnswer());
      }
      if (url.startsWith(SENTRY)) {
        net.sentry.push(String(init.body ?? ""));
        return Promise.resolve(net.sentryAnswer());
      }
      return Promise.resolve(net.appAnswer());
    },
  });
});

afterEach(() => {
  vi.restoreAllMocks(); // first: a test may have made storage throw
  beacon?.uninstallBeacon();
  beacon = null;
  window.onerror = null;
  window.localStorage.clear();
  vi.unstubAllEnvs();
});

describe("the in-house target", () => {
  it("installs on its own path alone, sends one page_view there and nothing elsewhere", async () => {
    const { installBeacon } = await pageLoad();
    expect(installBeacon()).toBe(true);
    await settle();

    expect(net.inhouse).toHaveLength(1);
    expect(net.inhouse[0]!.event).toMatchObject({
      kind: "page_view",
      surface: "web",
      origin: window.location.origin,
      route_template: "/projects/:id",
      count: 1,
      sample_rate: 1,
    });
    expect(net.sentry).toEqual([]);
    expect(net.sendBeaconCalls).toBe(0);
  });

  it("installs nothing when neither target has an address", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH", "");
    const before = window.fetch;
    const { installBeacon } = await pageLoad();
    expect(installBeacon()).toBe(false);
    expect(window.fetch).toBe(before);
  });

  it("posts JSON with keepalive and no credentials, and carries only allowed fields", async () => {
    const { installBeacon, captureReactError } = await pageLoad();
    installBeacon();
    const secret = "alice@example.test could not load invoice 991";
    captureReactError(new Error(secret), `at Invoice (${secret}.js:1:1)`);
    await appRequest("/api/v1/customers/alice"); // a kind with a path

    expect(kinds()).toEqual(["page_view", "react_error", "fetch_failure"]);
    for (const { init, event } of net.inhouse) {
      expect(init).toMatchObject({
        method: "POST",
        keepalive: true,
        credentials: "omit",
        headers: { "Content-Type": "application/json" },
      });
      expect(event).not.toHaveProperty("error_message_norm");
      expect(event).not.toHaveProperty("stack_top");
      const extra = Object.keys(event).filter(
        (k) => !ALLOWED_FIELDS.includes(k)
      );
      expect(extra).toEqual([]);
      expect(String(init.body)).not.toContain("alice");
    }
  });

  it("keeps using fetch while the page is hiding, never sendBeacon", async () => {
    const { installBeacon } = await pageLoad();
    installBeacon();
    window.dispatchEvent(new Event("pagehide"));
    await appRequest("https://api.qontinui.example/v1/x");

    expect(kinds()).toEqual(["page_view", "fetch_failure"]);
    expect(net.sendBeaconCalls).toBe(0);
  });

  it("captures a failing request to this site's own origin", async () => {
    const { installBeacon } = await pageLoad();
    installBeacon();
    await appRequest("/api/v1/projects");

    expect(net.inhouse.at(-1)!.event).toMatchObject({
      kind: "fetch_failure",
      request_host: window.location.host,
      failure_class: "http_5xx",
    });
  });

  it.each([
    // [the address the app called, the host the event carries]
    ["https://${API_HOST}/v1/x", "__api_host_"],
    ["https://{{api_host}}:8443/v1/x", "__api_host__:8443"],
    ['https://"api.example.test"/v1/x', "_api.example.test_"],
    ["https://backend_api:8000/v1/x", "backend_api:8000"],
    ["https://[::1]:3001/v1/x", "[::1]:3001"],
    [`https://${"a".repeat(254)}/v1/x`, undefined],
  ])(
    "a failed request to %s is reported with a host the ingest takes",
    async (url, host) => {
      const { installBeacon } = await pageLoad();
      installBeacon();
      await appRequest(url);

      expect(kinds()).toEqual(["page_view", "fetch_failure"]);
      expect(net.inhouse[1]!.event.request_host).toBe(host);
      if (host !== undefined) expect(host).toMatch(INGEST_HOST);
    }
  );

  it("never observes its own posts, even one that fails", async () => {
    const { installBeacon } = await pageLoad();
    installBeacon();
    await settle();
    net.inhouseAnswer = () => new Response(null, { status: 500 });
    // Through the wrapped fetch, as a retry by other code would be.
    await window.fetch(PATH, { method: "POST", body: "{}" });
    await settle();

    // The page_view and the post just made; no fetch_failure about it.
    expect(net.inhouse).toHaveLength(2);
    expect(kinds()).toEqual(["page_view", undefined]);
  });

  it("names in the page's address reach neither target, in its route or a request", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    const { installBeacon } = await pageLoad("/overview/wiki/salary-review", {
      slug: "salary-review",
    });
    installBeacon();
    await appRequest("/api/v1/wiki/pages/salary-review");

    expect(net.inhouse.map((s) => s.event.route_template)).toEqual([
      "/overview/wiki/:id",
      "/overview/wiki/:id",
    ]);
    expect(net.sentry).toHaveLength(1);
    expect(net.sentry[0]).toContain("/api/v1/wiki/pages/:id");
    expect(net.sentry[0]).not.toContain("salary");
  });

  it.each<[string, () => Response | Promise<Response>]>([
    ["is answered with a 504", () => new Response("{}", { status: 504 })],
    ["is never answered", () => Promise.reject(new TypeError("no network"))],
    [
      "has an answer the page may not read",
      () =>
        Object.defineProperties(new Response(), {
          ok: { value: false },
          status: { value: 0 },
          type: { value: "opaque" },
        }),
    ],
  ])(
    "nor when a request %s, or tried again, after the visitor has left",
    async (_how, fail) => {
      vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
      const { installBeacon, setPage } = await pageLoad(
        "/overview/wiki/salary-review",
        { slug: "salary-review" }
      );
      installBeacon();
      let end!: () => void;
      net.appAnswer = () =>
        new Promise((resolve) => (end = () => resolve(fail())));
      const ask = () =>
        window.fetch("/api/v1/wiki/pages/salary-review").catch(() => {});
      const asked = ask();
      setPage("/settings", {});
      end();
      await asked;
      net.appAnswer = fail;
      await ask();
      await settle();

      // The first failure belongs to the page that asked.
      expect(net.inhouse.map((s) => s.event.route_template)).toEqual([
        "/overview/wiki/:id",
        "/overview/wiki/:id",
        "/settings",
      ]);
      expect(net.sentry).toHaveLength(2);
      for (const envelope of net.sentry) {
        expect(envelope).toContain("/api/v1/wiki/pages/:id");
        expect(envelope).not.toContain("salary");
      }
    }
  );

  it("nor when the router's own request for a page fails", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    const { installBeacon } = await pageLoad("/overview", {});
    installBeacon();
    const query = `theme=dark&${NEXT_RSC_UNION_QUERY}=1a2b3`;
    await appRequest(`/overview/wiki/salary-review?${query}`);

    expect(net.sentry).toHaveLength(1);
    expect(net.sentry[0]).toContain('"/:page"');
    expect(net.sentry[0]).not.toContain("salary");
  });

  it("a route keeps a word that was the name of an earlier page", async () => {
    const { installBeacon, setPage } = await pageLoad(
      "/overview/wiki/settings",
      { slug: "settings" }
    );
    setPage("/settings", {});
    installBeacon();
    await settle();
    expect(net.inhouse[0]!.event.route_template).toBe("/settings");
  });

  it("cuts a route to the 200 characters the ingest accepts", async () => {
    const { installBeacon } = await pageLoad("/a%20b".repeat(60));
    installBeacon();
    await settle();
    expect(net.inhouse[0]!.event.route_template).toHaveLength(200);
  });
});

describe("each target keeps its own limits", () => {
  beforeEach(() => vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN));

  it("Sentry answering 429 does not stop an incident reaching the in-house path", async () => {
    net.sentryAnswer = () =>
      new Response(null, { status: 429, headers: { "Retry-After": "3600" } });
    const { installBeacon } = await pageLoad();
    installBeacon();
    await appRequest("https://api.qontinui.example/v1/first");
    await appRequest("https://web.qontinui.example/v1/second");

    // Sentry's window is open after the first; the in-house target has none.
    expect(net.sentry).toHaveLength(1);
    expect(net.inhouse.slice(1).map((s) => s.event.request_host)).toEqual([
      "api.qontinui.example",
      "web.qontinui.example",
    ]);
  });

  it.each([
    ["rejects", () => Promise.reject(new TypeError("Failed to fetch"))],
    [
      "throws",
      () => {
        throw new TypeError("blocked");
      },
    ],
  ])(
    "a blocked Sentry send that %s does not stop an incident reaching the in-house path",
    async (_how, answer) => {
      net.sentryAnswer = answer;
      const { installBeacon } = await pageLoad();
      installBeacon();
      await appRequest("https://api.qontinui.example/v1/first");
      await appRequest("https://web.qontinui.example/v1/second");

      expect(net.sentry).toHaveLength(1);
      expect(net.inhouse.slice(1).map((s) => s.event.request_host)).toEqual([
        "api.qontinui.example",
        "web.qontinui.example",
      ]);
    }
  );

  it("the in-house breaker opening does not stop Sentry", async () => {
    net.inhouseAnswer = () => new Response(null, { status: 503 });
    const { installBeacon } = await pageLoad();
    installBeacon();
    for (let i = 0; i < 7; i++) {
      await appRequest(`https://h${i}.qontinui.example/v1/x`);
    }

    // The page_view and four incidents are the five refusals that open it.
    expect(net.inhouse).toHaveLength(5);
    expect(net.sentry).toHaveLength(7);
  });

  it("the in-house rate window filling does not stop Sentry", async () => {
    const { installBeacon } = await pageLoad();
    installBeacon();
    for (let i = 0; i < 30; i++) {
      await window.fetch(`https://h${i}.qontinui.example/v1/x`);
    }
    await settle();

    // The page_view took one of the in-house target's thirty.
    expect(net.inhouse).toHaveLength(30);
    expect(net.sentry).toHaveLength(30);
  });

  it.each([
    // [configured, draw, incidents that Sentry is sent]
    ["0", 0, 0],
    ["0.5", 0.4, 1],
    ["0.5", 0.6, 0],
    ["not a number", 0.99, 1],
  ])(
    "at a Sentry sample rate of %s, a draw of %s sends it %s",
    async (raw, draw, sent) => {
      vi.stubEnv("NEXT_PUBLIC_TELEMETRY_SAMPLE_RATE", raw);
      const { installBeacon } = await pageLoad();
      installBeacon();
      vi.spyOn(Math, "random").mockReturnValue(draw);
      await appRequest("https://api.qontinui.example/v1/x");

      expect(net.sentry).toHaveLength(sent);
      expect(kinds()).toEqual(["page_view", "fetch_failure"]);
    }
  );

  it("page signals never reach Sentry", async () => {
    const { installBeacon } = await pageLoad();
    installBeacon();
    const { reportWebVital } = await pageSignals();
    reportWebVital({ name: "LCP", rating: "poor" });
    await settle();

    expect(kinds()).toEqual(["page_view", "web_vital"]);
    expect(net.sentry).toEqual([]);
  });
});

describe("sampling is decided once per page load", () => {
  it("sends one page_view per page load, however often the beacon installs", async () => {
    const { installBeacon, uninstallBeacon } = await pageLoad();
    installBeacon();
    installBeacon();
    uninstallBeacon();
    installBeacon();
    await settle();
    expect(kinds()).toEqual(["page_view"]);

    (await pageLoad()).installBeacon();
    await settle();
    expect(kinds()).toEqual(["page_view", "page_view"]);
    const [first, second] = net.inhouse.map((s) => s.event.session_hash);
    expect(first).not.toBe(second);
  });

  it("an unsampled page load sends no in-house event at all", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_PAGEVIEW_SAMPLE_RATE", "0.25");
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    vi.spyOn(Math, "random").mockReturnValue(0.5);
    const { installBeacon, uninstallBeacon } = await pageLoad();
    expect(installBeacon()).toBe(true);
    // A later draw that would have sampled it changes nothing, even when the
    // opt-out control has switched the beacon off and on again.
    vi.mocked(Math.random).mockReturnValue(0.1);
    uninstallBeacon();
    installBeacon();
    await appRequest("https://api.qontinui.example/v1/x");

    expect(net.inhouse).toEqual([]);
    expect(net.sentry).toHaveLength(1); // the control: the incident was real
  });

  it("every event of a sampled page load is sent and carries its rate", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_PAGEVIEW_SAMPLE_RATE", "0.25");
    vi.spyOn(Math, "random").mockReturnValue(0.1);
    const { installBeacon } = await pageLoad();
    installBeacon();
    // A later draw that would not have sampled it changes nothing.
    vi.mocked(Math.random).mockReturnValue(0.9);
    await appRequest("https://api.qontinui.example/v1/x");

    expect(kinds()).toEqual(["page_view", "fetch_failure"]);
    expect(net.inhouse.map((s) => s.event.sample_rate)).toEqual([0.25, 0.25]);
  });

  it.each([
    // [configured, draw, the rate the event carries]
    ["0.001", 0.005, 0.01],
    ["0", 0.005, 0.01],
    ["7", 0.99, 1],
    ["not a number", 0.99, 1],
  ])(
    "a configured rate of %s is held to [0.01, 1]",
    async (raw, draw, rate) => {
      vi.stubEnv("NEXT_PUBLIC_TELEMETRY_PAGEVIEW_SAMPLE_RATE", raw);
      vi.spyOn(Math, "random").mockReturnValue(draw);
      const { installBeacon } = await pageLoad();
      expect(installBeacon()).toBe(true);
      await settle();
      expect(net.inhouse.map((s) => s.event.sample_rate)).toEqual([rate]);
    }
  );
});

describe("web vitals", () => {
  it("sends LCP, INP and CLS as ratings, on the route of the page_view", async () => {
    const { installBeacon, setPage } = await pageLoad();
    installBeacon();
    // A client-side navigation: the vitals are still about the first document.
    setPage("/settings", {});
    const { reportWebVital } = await pageSignals();
    for (const [name, value, rating] of [
      ["LCP", 3000, "needs-improvement"],
      ["INP", 90, "good"],
      ["CLS", 0.01, "good"],
      ["FID", 1, "good"],
      ["FCP", 1, "good"],
      ["TTFB", 1, "good"],
    ] as const) {
      const metric = { name, value, rating, id: "v4-1", entries: [] };
      reportWebVital(metric);
    }
    await settle();

    const vitals = net.inhouse.slice(1).map((s) => s.event);
    expect(vitals.map((e) => [e.vital_name, e.vital_rating])).toEqual([
      ["LCP", "needs-improvement"],
      ["INP", "good"],
      ["CLS", "good"],
    ]);
    for (const event of vitals) {
      expect(event.kind).toBe("web_vital");
      expect(event.route_template).toBe("/projects/:id");
      expect(event).not.toHaveProperty("value");
    }
  });

  it("sends each rating a vital reaches once", async () => {
    const { installBeacon } = await pageLoad();
    installBeacon();
    const { reportWebVital } = await pageSignals();
    // CLS reports each time the page is hidden.
    let now = Date.now();
    vi.spyOn(Date, "now").mockImplementation(() => now);
    for (const [msLater, rating] of [
      [0, "good"],
      // A new rating goes out within the burst throttle's minute...
      [1_000, "poor"],
      // ...and past it, a rating already sent does not.
      [61_000, "poor"],
      [61_000, "good"],
    ] as const) {
      now += msLater;
      reportWebVital({ name: "CLS", rating });
    }
    await settle();
    expect(net.inhouse.slice(1).map((s) => s.event.vital_rating)).toEqual([
      "good",
      "poor",
    ]);
  });

  it("sends nothing for a rating the ingest does not know, or once uninstalled", async () => {
    const { installBeacon, uninstallBeacon } = await pageLoad();
    installBeacon();
    const { reportWebVital } = await pageSignals();
    reportWebVital({ name: "LCP" });
    reportWebVital({ name: "LCP", rating: "excellent" });
    uninstallBeacon();
    reportWebVital({ name: "LCP", rating: "good" });
    await settle();
    expect(kinds()).toEqual(["page_view"]);

    // Nor is it remembered as sent: installed again, the same rating goes out.
    installBeacon();
    reportWebVital({ name: "LCP", rating: "good" });
    await settle();
    expect(kinds()).toEqual(["page_view", "web_vital"]);
  });
});

describe("the opt-out setting", () => {
  it("present, the beacon installs nothing and sends nothing", async () => {
    window.localStorage.setItem(OPT_OUT_KEY, "1");
    const before = window.fetch;
    const { installBeacon, isOptedOut, optOutReason } = await pageLoad();
    expect(isOptedOut()).toBe(true);
    expect(optOutReason()).toBe("local_setting");
    expect(installBeacon()).toBe(false);
    await settle();
    expect(window.fetch).toBe(before);
    expect(net.inhouse).toEqual([]);
  });

  it("names which arm holds: the browser's signal before the local setting", async () => {
    const { isOptedOut, optOutReason } = await pageLoad();
    expect([isOptedOut(), optOutReason()]).toEqual([false, null]);

    window.localStorage.setItem(OPT_OUT_KEY, "0"); // only "1" is an opt-out
    expect(optOutReason()).toBeNull();

    window.localStorage.setItem(OPT_OUT_KEY, "1");
    browserSignal("doNotTrack", "1");
    expect(optOutReason()).toBe("browser_signal");
    browserSignal("doNotTrack", null);
    browserSignal("globalPrivacyControl", true);
    expect(optOutReason()).toBe("browser_signal");
  });

  it("written by another tab, it stops this page's incidents and vitals", async () => {
    const { installBeacon } = await pageLoad();
    installBeacon();
    const { reportWebVital } = await pageSignals();
    window.localStorage.setItem(OPT_OUT_KEY, "1");
    await appRequest("https://api.qontinui.example/v1/x");
    reportWebVital({ name: "LCP", rating: "good" });
    await settle();
    expect(kinds()).toEqual(["page_view"]);
  });

  it("a browser that refuses storage reads as not opted out", async () => {
    const { installBeacon, optOutReason } = await pageLoad();
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });
    expect(optOutReason()).toBeNull();
    expect(installBeacon()).toBe(true);
  });
});

describe("captureAuthCallbackFailure", () => {
  it("reports to both targets, and does nothing when nothing is installed", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    window.history.replaceState(null, "", "/auth/callback?error=server_error");
    const { captureAuthCallbackFailure, installBeacon } =
      await pageLoad("/auth/callback");
    captureAuthCallbackFailure("idp_error");
    await settle();
    expect([net.inhouse, net.sentry]).toEqual([[], []]);

    installBeacon();
    captureAuthCallbackFailure("idp_error");
    await settle();
    expect(net.inhouse.at(-1)!.event).toMatchObject({
      kind: "auth_callback_failure",
      route_template: "/auth/callback",
    });
    expect(net.sentry).toHaveLength(1);
    expect(net.sentry[0]).toContain("idp_error");
    expect(net.sentry[0]).not.toContain("server_error");
  });

  it("does not count a visitor who leaves while the exchange is running", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    const { captureAuthCallbackFailure, installBeacon } =
      await pageLoad("/auth/callback");
    installBeacon();
    await settle();

    // Leaving rejects the page's request, and the page reads that as a failure.
    window.dispatchEvent(new Event("pagehide"));
    captureAuthCallbackFailure("exchange_failed");
    await settle();
    expect(kinds()).toEqual(["page_view"]);
    expect([net.sentry, net.sendBeaconCalls]).toEqual([[], 0]);

    // Shown again from the back-forward cache, it can fail like any other.
    window.dispatchEvent(new Event("pageshow"));
    captureAuthCallbackFailure("exchange_failed");
    await settle();
    expect(kinds()).toEqual(["page_view", "auth_callback_failure"]);
    expect(net.sentry).toHaveLength(1);
  });
});

describe("a report that cannot be built", () => {
  it("costs the app nothing, and the next one is sent", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    const uuid = vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
      throw new Error("no random numbers");
    });
    const { captureAuthCallbackFailure, captureReactError, installBeacon } =
      await pageLoad();
    expect(installBeacon()).toBe(true);

    // The app gets the answer to its request, or the error it failed with.
    const url = "https://api.qontinui.example/v1/x";
    expect((await window.fetch(url)).status).toBe(504);
    const refused = new TypeError("Failed to fetch");
    net.appAnswer = () => Promise.reject(refused);
    await expect(window.fetch(url)).rejects.toBe(refused);
    // Nor do the functions throw that the app itself calls.
    captureAuthCallbackFailure("exchange_failed");
    captureReactError(new Error("boom"));
    (await pageSignals()).reportWebVital({ name: "LCP", rating: "good" });
    await settle();
    expect([net.inhouse, net.sentry]).toEqual([[], []]);

    uuid.mockRestore();
    await expect(window.fetch(url)).rejects.toBe(refused);
    await settle();
    expect(kinds()).toEqual(["cors_failure"]);
    expect(net.sentry).toHaveLength(1);
  });
});

/**
 * Wrap the two globals after the beacon has, as other code may: the UI Bridge
 * SDK and the dev logger do it to `fetch`.
 */
function wrapAfterTheBeacon() {
  const seen: string[] = [];
  const innerFetch = window.fetch;
  const innerOnError = window.onerror;
  window.fetch = (input, init) => {
    seen.push(String(input));
    return innerFetch(input, init);
  };
  window.onerror = (...args) =>
    typeof innerOnError === "function" ? innerOnError(...args) : false;
  return { fetch: window.fetch, onerror: window.onerror, seen };
}

/** An error of this page's own bundle, through whatever holds `onerror` now. */
async function pageError(): Promise<void> {
  window.onerror?.("boom", "/_next/app.js", 1, 1, new Error("boom"));
  await settle();
}

describe("a content-security-policy violation", () => {
  const violation = (
    disposition: "report" | "enforce",
    blockedURI = "https://tracker.example/p.gif?q=secret"
  ) =>
    Object.assign(new Event("securitypolicyviolation"), {
      disposition,
      violatedDirective: "img-src",
      blockedURI,
    });

  it("goes to both when enforced, and never to Sentry when only reported", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    const { installBeacon } = await pageLoad();
    installBeacon();

    document.dispatchEvent(violation("report"));
    await settle();
    expect(kinds()).toEqual(["page_view", "csp_violation"]);
    expect(net.inhouse[1]!.event).toMatchObject({
      request_host: "tracker.example",
      failure_class: "report_only",
    });
    expect(net.inhouse[1]!.init.body).not.toContain("secret");
    expect(net.sentry).toEqual([]);

    // Another host, so the burst throttle does not take it for the same event.
    document.dispatchEvent(violation("enforce", "https://other.example/p.gif"));
    await settle();
    expect(kinds()).toEqual(["page_view", "csp_violation", "csp_violation"]);
    expect(net.inhouse[2]!.event.failure_class).toBe("opaque");
    expect(net.sentry).toHaveLength(1);
  });
});

describe("uninstalling on a live page", () => {
  it("puts back exactly the fetch and onerror it found", async () => {
    const fetchBefore = window.fetch;
    const onErrorBefore = vi.fn();
    window.onerror = onErrorBefore;
    const { installBeacon, uninstallBeacon } = await pageLoad();
    installBeacon();
    expect(window.fetch).not.toBe(fetchBefore);
    await pageError();
    expect(onErrorBefore).toHaveBeenCalledOnce(); // the beacon passes it on
    uninstallBeacon();
    expect(window.fetch).toBe(fetchBefore);
    expect(window.onerror).toBe(onErrorBefore);
  });

  it("leaves a wrapper installed after it in place, and stops observing", async () => {
    const { installBeacon, uninstallBeacon } = await pageLoad();
    installBeacon();
    await settle();
    const later = wrapAfterTheBeacon();

    uninstallBeacon();
    expect(window.fetch).toBe(later.fetch);
    expect(window.onerror).toBe(later.onerror);
    await appRequest("https://api.qontinui.example/v1/x");
    await pageError();
    expect(later.seen).toEqual(["https://api.qontinui.example/v1/x"]);
    expect(kinds()).toEqual(["page_view"]);
  });

  it("installed again under later wrappers, reports each failure once", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_SAMPLE_RATE", "0.5");
    const { installBeacon, uninstallBeacon } = await pageLoad();
    installBeacon();
    wrapAfterTheBeacon();
    uninstallBeacon();
    installBeacon();

    // Sentry draws per incident, so a failure the wrapper left inside reported
    // too would get a second draw. The first drops it; a second would send it.
    const draw = vi.spyOn(Math, "random").mockReturnValue(0.1);
    draw.mockReturnValueOnce(0.9);
    await appRequest("https://api.qontinui.example/v1/x");
    draw.mockReturnValueOnce(0.9);
    await pageError();
    draw.mockReturnValueOnce(0.9);
    window.dispatchEvent(new Event("unhandledrejection"));
    draw.mockReturnValueOnce(0.9);
    document.dispatchEvent(new Event("securitypolicyviolation"));
    await settle();

    expect(kinds()).toEqual([
      "page_view",
      "fetch_failure",
      "window_error",
      "unhandled_rejection",
      "csp_violation",
    ]);
    expect(net.sentry).toEqual([]);
  });
});

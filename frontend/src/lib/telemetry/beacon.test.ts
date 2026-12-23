import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  __isInstalledForTests,
  installBeacon,
  isBeaconEnabled,
  isOptedOut,
  uninstallBeacon,
} from "./beacon";

const INGEST_URL = "https://telemetry.qontinui.example/ingest";

function clearOptOut() {
  // Ensure GPC/DNT are off for the baseline.
  Object.defineProperty(navigator, "globalPrivacyControl", {
    configurable: true,
    value: undefined,
  });
  Object.defineProperty(navigator, "doNotTrack", {
    configurable: true,
    value: null,
  });
}

describe("beacon enable gate (the operator's kill switch)", () => {
  beforeEach(() => {
    uninstallBeacon();
    clearOptOut();
    vi.unstubAllEnvs();
  });

  afterEach(() => {
    uninstallBeacon();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("is DISABLED by default (flag unset)", () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "");
    expect(isBeaconEnabled()).toBe(false);
  });

  it("flag-off → installBeacon is a NO-OP: no listeners, nothing sent", () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "");
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", INGEST_URL);
    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon,
    });
    const originalFetch = window.fetch;

    const onErrorBefore = window.onerror;
    const installed = installBeacon();

    expect(installed).toBe(false);
    expect(__isInstalledForTests()).toBe(false);
    // No listeners installed: fetch NOT wrapped + window.onerror untouched.
    expect(window.fetch).toBe(originalFetch);
    expect(window.onerror).toBe(onErrorBefore);
    // And nothing was transmitted at install time.
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  it("flag-on with NO ingest URL → still installs nothing (never derives from API_URL)", () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", "");
    expect(installBeacon()).toBe(false);
    expect(__isInstalledForTests()).toBe(false);
  });

  it("flag-on + ingest URL → installs + wraps fetch", () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", INGEST_URL);
    const originalFetch = window.fetch;
    expect(installBeacon()).toBe(true);
    expect(__isInstalledForTests()).toBe(true);
    expect(window.fetch).not.toBe(originalFetch);
  });
});

describe("GPC / DNT opt-out (plan §3.6)", () => {
  beforeEach(() => {
    uninstallBeacon();
    clearOptOut();
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", INGEST_URL);
  });

  afterEach(() => {
    uninstallBeacon();
    clearOptOut();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("GPC=true → opted out → installs nothing + sends nothing", () => {
    Object.defineProperty(navigator, "globalPrivacyControl", {
      configurable: true,
      value: true,
    });
    expect(isOptedOut()).toBe(true);

    const sendBeacon = vi.fn(() => true);
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon,
    });

    expect(installBeacon()).toBe(false);
    expect(__isInstalledForTests()).toBe(false);
    expect(sendBeacon).not.toHaveBeenCalled();
  });

  it("DNT=1 → opted out", () => {
    Object.defineProperty(navigator, "doNotTrack", {
      configurable: true,
      value: "1",
    });
    expect(isOptedOut()).toBe(true);
    expect(installBeacon()).toBe(false);
  });
});

describe("scrubbing through the capture path (no raw URL / message body leaks)", () => {
  let sendBeacon: ReturnType<typeof vi.fn>;
  const sentBodies: string[] = [];

  beforeEach(async () => {
    uninstallBeacon();
    clearOptOut();
    sentBodies.length = 0;
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", INGEST_URL);
    // The live-page transport is a keepalive fetch, whose body is a plain JSON
    // string we can capture + inspect for scrubbing. sendBeacon (pagehide only)
    // refuses here, so it can never carry a send in these tests.
    sendBeacon = vi.fn(() => false);
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon,
    });
  });

  afterEach(() => {
    uninstallBeacon();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("a thrown cross-origin fetch is captured + scrubbed (host kept, url/body dropped)", async () => {
    // The underlying fetch: REJECT the app's cross-origin call (the worked
    // example), but ACCEPT + record the beacon's own telemetry POST (so we can
    // inspect the scrubbed body). Give the error an own-bundle stack so the
    // §4.1 carve-out admits it.
    const err = new TypeError("Failed to fetch");
    const own = window.location.origin; // jsdom page origin = own bundle
    err.stack = [
      "TypeError: Failed to fetch",
      `    at getCurrentUser (${own}/_next/app.js:10:5)`,
      `    at fetch (${own}/_next/app.js:20:3)`,
    ].join("\n");
    window.fetch = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.startsWith(INGEST_URL)) {
          if (init?.body) sentBodies.push(String(init.body));
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return Promise.reject(err);
      }
    ) as unknown as typeof fetch;

    installBeacon();

    const wrapped = window.fetch;
    await expect(
      wrapped(
        "https://web.staging.qontinui.io/api/v1/users/12345?token=secret&email=jspinak@gmail.com"
      )
    ).rejects.toBeTruthy();

    // Let the keepalive-fetch transmit microtask resolve.
    await Promise.resolve();
    await Promise.resolve();

    // The cross-origin failure must have been transmitted to the dedicated
    // ingest origin (via the observed keepalive fetch).
    expect(sentBodies.length).toBeGreaterThan(0);
    const body = sentBodies[0];
    expect(body).toContain("web.staging.qontinui.io"); // host kept
    expect(body).not.toContain("token=secret"); // raw query dropped
    expect(body).not.toContain("jspinak@gmail.com"); // PII in query dropped
    expect(body).not.toContain("12345"); // raw id templatized away
    expect(body).toContain("cors_failure"); // classified correctly
    // The path template is host-stripped + param-templatized.
    const parsed = JSON.parse(body);
    expect(parsed.request_host).toBe("web.staging.qontinui.io");
    expect(parsed.request_path_tmpl).toBe("/api/v1/users/:id");
  });
});

describe("whose script an error comes from (§4.1)", () => {
  const OURS = `${window.location.origin}/_next/static/chunks/app.js`;
  const CHROME =
    "chrome-extension://nkbihfbeogaeaoehlefnkodbefgpgknn/inpage.js";
  const FIREFOX =
    "moz-extension://0f8b7c1e-aaaa-4bbb-8ccc-1234567890ab/page.js";
  // How Safari masks the address of an extension's script.
  const SAFARI = "webkit-masked-url://hidden/";
  // How Safari gave it before it masked them.
  const OLD_SAFARI =
    "safari-web-extension://0F8B7C1E-AAAA-4BBB-8CCC-1234567890AB/page.js";
  // How WebKit names a script that an app puts into its web view.
  const IN_APP = "user-script:3";
  const ANOTHER_SITE = "https://widgets.example.com/chat.js";
  let pageFetch: ReturnType<typeof vi.fn>;

  beforeEach(() => {
    uninstallBeacon();
    clearOptOut();
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", INGEST_URL);
    pageFetch = vi.fn(async () => new Response(null, { status: 204 }));
    window.fetch = pageFetch as unknown as typeof fetch;
    expect(installBeacon()).toBe(true);
  });

  afterEach(() => {
    uninstallBeacon();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  /** How many reports have gone to the ingest. */
  const reports = () =>
    pageFetch.mock.calls.filter(([url]) => url === INGEST_URL).length;
  const lastReport = () => JSON.parse(pageFetch.mock.calls.at(-1)![1].body);

  // How Chrome words a frame: of a function, of one without a name that awaits
  // the frame above it, and of eval'd code. Firefox and Safari word it a fourth way,
  // and an old Safari a function without a name in a fifth.
  const at = (file: string) => `    at fn (${file}:1:1)`;
  const atUnnamedAsync = (file: string) => `    at async ${file}:1:1`;
  const atEval = (file: string) =>
    `    at eval (eval at fn (${file}:1:1), <anonymous>:1:1)`;
  const fnAt = (file: string) => `fn@${file}:1:1`;
  const unnamedInOldSafari = (file: string) => `${file}:1:1`;

  /** An error with this stack, innermost frame first. */
  function errorWith(frames: string[]): Error {
    const error = new Error("boom");
    error.stack = ["Error: boom", ...frames].join("\n");
    return error;
  }

  const windowError = (frames: string[]) =>
    window.onerror?.("boom", "", 1, 1, errorWith(frames));
  const rejection = (frames: string[]) =>
    window.dispatchEvent(
      Object.assign(new Event("unhandledrejection"), {
        reason: errorWith(frames),
      })
    );

  it.each([
    ["a Chrome extension", [at(CHROME), at(CHROME)]],
    [
      "a Chrome extension's unnamed async function",
      [at(CHROME), atUnnamedAsync(CHROME)],
    ],
    ["a Chrome extension's eval'd code", [atEval(CHROME), at(CHROME)]],
    ["a Firefox extension", [fnAt(FIREFOX)]],
    ["a Safari extension", [fnAt(SAFARI)]],
    [
      "an old Safari extension's unnamed function",
      [unnamedInOldSafari(OLD_SAFARI)],
    ],
    ["the app that shows the page in a web view", [fnAt(IN_APP)]],
    ["another site's script", [at(ANOTHER_SITE)]],
  ])("drops one that comes from %s alone", (_whose, frames) => {
    windowError(frames);
    rejection(frames);
    expect(reports()).toBe(0);
  });

  it.each([CHROME, FIREFOX, SAFARI, IN_APP, ANOTHER_SITE])(
    "drops one that comes without a stack, from %s",
    (file) => {
      window.onerror?.("boom", file, 1, 1);
      expect(reports()).toBe(0);
    }
  );

  it("drops one the browser will not describe: another site's script", () => {
    window.onerror?.("Script error.", "", 0, 0);
    expect(reports()).toBe(0);
  });

  it.each([
    ["our own script", [at(OURS)]],
    ["someone else's script that ours called", [at(CHROME), at(OURS)]],
    [
      "someone else's script that ours awaited",
      [at(CHROME), atUnnamedAsync(OURS)],
    ],
    [
      "our own script, far down a stack, as Firefox gives it",
      [...Array<string>(20).fill(fnAt(FIREFOX)), fnAt(OURS)],
    ],
    [
      "our own unnamed function in an old Safari",
      [fnAt(OLD_SAFARI), unnamedInOldSafari(OURS)],
    ],
    ["a script it does not name", []],
    ["code with no address", ["    at <anonymous>:1:1"]],
    [
      "our own module on a dev server",
      [at("webpack-internal:///./src/page.tsx")],
    ],
  ])("reports one that comes from %s", (_whose, frames) => {
    windowError(frames);
    expect(reports()).toBe(1);
    rejection(frames);
    expect(reports()).toBe(2);
  });

  describe.each([
    ["a window error", windowError],
    ["a rejection", rejection],
  ])("of the frames of %s", (_what, raise) => {
    it("names only our own files", () => {
      raise([at(CHROME), at(OURS)]);
      const file = "/_next/static/chunks/app.js";
      expect(lastReport().stack_top).toEqual([
        { symbol: "fn", line: 1, column: 1 },
        { symbol: "fn", file, line: 1, column: 1 },
      ]);
    });

    it("sends ten at most", () => {
      raise(Array<string>(20).fill(fnAt(OURS)));
      expect(lastReport().stack_top).toHaveLength(10);
    });
  });

  it("goes by the file the browser names only when the stack has no frame", () => {
    const thrownIn = (file: string, frames: string[]) =>
      window.onerror?.("boom", file, 7, 3, errorWith(frames));
    thrownIn(CHROME, [at(CHROME), at(OURS)]);
    expect(reports()).toBe(1);

    // A script that does not parse.
    thrownIn(ANOTHER_SITE, []);
    expect(reports()).toBe(1);
    thrownIn(OURS, []);
    expect(reports()).toBe(2);
    expect(lastReport().stack_top).toEqual([
      {
        symbol: "<global>",
        file: "/_next/static/chunks/app.js",
        line: 7,
        column: 3,
      },
    ]);
  });

  it("reports a failed request though its stack names only an extension", async () => {
    // An extension that wrapped `fetch` before this page's scripts ran.
    pageFetch.mockRejectedValueOnce(errorWith([at(CHROME)]));
    await expect(window.fetch("/api/v1/projects")).rejects.toThrow("boom");
    expect(reports()).toBe(1);
  });
});

describe("Sentry DSN-mode transport", () => {
  const DSN = "https://abc123def456@o4509.ingest.de.sentry.io/1234567";
  const ENVELOPE_ENDPOINT =
    "https://o4509.ingest.de.sentry.io/api/1234567/envelope/";
  let sentBodies: Array<{ url: string; body: string; contentType?: string }>;

  function installFetchCapture() {
    sentBodies = [];
    // The live-page transport is a keepalive fetch, so we capture the body +
    // content type there. sendBeacon (pagehide only) refuses here.
    const sendBeacon = vi.fn(() => false);
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon,
    });
    const err = new TypeError("Failed to fetch");
    const own = window.location.origin;
    err.stack = [
      "TypeError: Failed to fetch",
      `    at getCurrentUser (${own}/_next/app.js:10:5)`,
      `    at fetch (${own}/_next/app.js:20:3)`,
    ].join("\n");
    window.fetch = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.startsWith("https://o4509.ingest.de.sentry.io")) {
          sentBodies.push({
            url,
            body: String(init?.body ?? ""),
            contentType: (init?.headers as Record<string, string>)?.[
              "Content-Type"
            ],
          });
          return Promise.resolve(new Response(null, { status: 200 }));
        }
        return Promise.reject(err);
      }
    ) as unknown as typeof fetch;
    return err;
  }

  beforeEach(() => {
    uninstallBeacon();
    clearOptOut();
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
  });

  afterEach(() => {
    uninstallBeacon();
    vi.unstubAllEnvs();
    vi.restoreAllMocks();
  });

  it("DSN ingest URL → sends a Sentry envelope as text/plain to the envelope endpoint", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    installFetchCapture();
    expect(installBeacon()).toBe(true);

    await expect(
      window.fetch(
        "https://web.staging.qontinui.io/api/v1/users/88888888?token=secret&email=jspinak@gmail.com"
      )
    ).rejects.toBeTruthy();
    await Promise.resolve();
    await Promise.resolve();

    expect(sentBodies.length).toBeGreaterThan(0);
    const sent = sentBodies[0];
    expect(sent.url).toBe(ENVELOPE_ENDPOINT);
    expect(sent.contentType).toBe("text/plain;charset=UTF-8");

    // Three-line envelope.
    const lines = sent.body.split("\n");
    expect(lines).toHaveLength(3);
    const header = JSON.parse(lines[0]);
    expect(header.dsn).toBe(DSN);
    expect(header.event_id).toMatch(/^[0-9a-f]{32}$/);
    expect(JSON.parse(lines[1])).toEqual({ type: "event" });
    const ev = JSON.parse(lines[2]);
    expect(ev.platform).toBe("javascript");
    expect(ev.tags.request_host).toBe("web.staging.qontinui.io");
    expect(ev.tags.request_path_tmpl).toBe("/api/v1/users/:id");
    // No raw query / id leaks; no identity fields.
    expect(sent.body).not.toContain("token=secret");
    expect(sent.body).not.toContain("jspinak@gmail.com");
    expect(sent.body).not.toContain("88888888"); // raw id templatized away
    expect(sent.body).not.toMatch(/"user"|"ip_address"|"request":/);
  });

  it("non-DSN ingest URL → keeps the generic raw-JSON contract (application/json)", async () => {
    const RAW = "https://telemetry.qontinui.example/ingest";
    sentBodies = [];
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", RAW);
    const sendBeacon = vi.fn(() => false);
    Object.defineProperty(navigator, "sendBeacon", {
      configurable: true,
      value: sendBeacon,
    });
    const err = new TypeError("Failed to fetch");
    const own = window.location.origin;
    err.stack = [
      "TypeError: Failed to fetch",
      `    at getCurrentUser (${own}/_next/app.js:10:5)`,
    ].join("\n");
    window.fetch = vi.fn(
      (input: RequestInfo | URL, init?: RequestInit) => {
        const url = typeof input === "string" ? input : String(input);
        if (url.startsWith(RAW)) {
          sentBodies.push({
            url,
            body: String(init?.body ?? ""),
            contentType: (init?.headers as Record<string, string>)?.[
              "Content-Type"
            ],
          });
          return Promise.resolve(new Response(null, { status: 204 }));
        }
        return Promise.reject(err);
      }
    ) as unknown as typeof fetch;

    expect(installBeacon()).toBe(true);
    await expect(
      window.fetch("https://web.staging.qontinui.io/api/v1/users/1")
    ).rejects.toBeTruthy();
    await Promise.resolve();
    await Promise.resolve();

    expect(sentBodies.length).toBeGreaterThan(0);
    const sent = sentBodies[0];
    expect(sent.url).toBe(RAW); // raw ingest URL, not an envelope endpoint
    expect(sent.contentType).toBe("application/json");
    // The body is the raw scrubbed event JSON (one object, not a 3-line envelope).
    const parsed = JSON.parse(sent.body);
    expect(parsed.kind).toBe("cors_failure");
    expect(parsed.request_host).toBe("web.staging.qontinui.io");
  });

  it("self-observation exclusion uses the envelope endpoint (never observes its own envelope POST)", async () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    installFetchCapture();
    installBeacon();

    // Drive a failing app fetch → one envelope POST is made to the Sentry host.
    await expect(
      window.fetch("https://web.staging.qontinui.io/api/v1/users/1")
    ).rejects.toBeTruthy();
    await Promise.resolve();
    await Promise.resolve();

    // Exactly one POST captured: the beacon's own envelope POST to the Sentry
    // host did NOT re-enter the wrapper to generate a second telemetry event.
    expect(sentBodies.length).toBe(1);
  });
});

/**
 * The reporting opt-out control (plan
 * 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7, test 5): it shows the state that holds, not the last click, and
 * switching it off stops the beacon on this page at once.
 */
import { act, fireEvent, render, screen } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import {
  afterEach,
  beforeEach,
  describe,
  expect,
  it,
  onTestFinished,
  vi,
} from "vitest";

import {
  __isInstalledForTests,
  installBeacon,
  uninstallBeacon,
} from "@/lib/telemetry/beacon";

import { TelemetryOptOutToggle } from "./telemetry-opt-out-toggle";

// The page the router shows, for the component that tells the beacon about it.
vi.mock("next/navigation", () => ({
  usePathname: () => "/overview/wiki/salary-review",
  useParams: () => ({ slug: "salary-review" }),
  useSelectedLayoutSegments: () => ["(app)"],
}));

const OPT_OUT_KEY = "qontinui.telemetry.optOut";
const DSN = "https://abc123def456@o4509.ingest.de.sentry.io/1234567";

const ON = "On";
const LOCAL = "Off: you switched it off in this browser";
const BROWSER =
  "Off: your browser asks sites not to track you (Global Privacy Control or Do Not Track)";
const NOT_SAVED =
  "Off until the page is loaded again: your browser did not save the setting";
const INACTIVE = "Error reporting is not active on this site";

const control = () => screen.getByTestId("privacy-telemetry-opt-out");
const stateText = () =>
  screen.getByTestId("privacy-telemetry-opt-out-state").textContent;

function browserSignal(
  name: "globalPrivacyControl" | "doNotTrack",
  v: unknown
) {
  Object.defineProperty(navigator, name, { configurable: true, value: v });
}

/** What this tab is told when another one writes `key`. */
function anotherTabWrote(key: string) {
  act(() => {
    window.dispatchEvent(new StorageEvent("storage", { key }));
  });
}

beforeEach(() => {
  uninstallBeacon();
  window.localStorage.clear();
  browserSignal("globalPrivacyControl", undefined);
  browserSignal("doNotTrack", null);
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", "");
  vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH", "/ingest");
  Object.defineProperty(window, "fetch", {
    configurable: true,
    writable: true,
    value: vi.fn(async () => new Response(null, { status: 204 })),
  });
});

afterEach(() => {
  vi.restoreAllMocks(); // first: a test may have made storage throw
  uninstallBeacon();
  window.localStorage.clear();
  browserSignal("globalPrivacyControl", undefined);
  vi.unstubAllEnvs();
});

describe("the state it shows", () => {
  it("reads On, and is switched on, when nothing opts this browser out", () => {
    render(<TelemetryOptOutToggle />);
    expect(stateText()).toBe(ON);
    expect(control()).toBeChecked();
    expect(control()).toBeEnabled();
  });

  it("names the local setting when that is what holds", () => {
    window.localStorage.setItem(OPT_OUT_KEY, "1");
    render(<TelemetryOptOutToggle />);
    expect(stateText()).toBe(LOCAL);
    expect(control()).not.toBeChecked();
    expect(control()).toBeEnabled();
  });

  it.each([
    ["globalPrivacyControl", true],
    ["doNotTrack", "1"],
  ] as const)("%s decides, so the control is disabled", (name, value) => {
    browserSignal(name, value);
    window.localStorage.setItem(OPT_OUT_KEY, "1");
    render(<TelemetryOptOutToggle />);
    expect(stateText()).toBe(BROWSER);
    expect(control()).not.toBeChecked();
    expect(control()).toBeDisabled();
  });

  it.each([
    ["the kill switch is off", "NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED"],
    ["no target has an address", "NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH"],
  ])("says reporting is not active when %s", (_why, variable) => {
    vi.stubEnv(variable, "");
    browserSignal("globalPrivacyControl", true);
    render(<TelemetryOptOutToggle />);
    expect(stateText()).toBe(INACTIVE);
    expect(control()).not.toBeChecked();
    expect(control()).toBeDisabled();
  });

  it("offers the choice on a build that reports to Sentry alone", () => {
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INHOUSE_PATH", "");
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_INGEST_URL", DSN);
    render(<TelemetryOptOutToggle />);
    expect(stateText()).toBe(ON);
    expect(control()).toBeEnabled();
  });

  it("claims nothing before the browser is read", () => {
    const html = renderToString(<TelemetryOptOutToggle />);
    expect(html).toContain('data-testid="privacy-telemetry-opt-out-state"');
    for (const text of [ON, LOCAL, BROWSER, INACTIVE]) {
      expect(html).not.toContain(`>${text}<`);
    }
    expect(html).toContain('disabled=""');
  });

  it("has a name a screen reader can say, and never says beacon", () => {
    const { container } = render(<TelemetryOptOutToggle />);
    const named = screen.getByRole("switch", { name: /reports/i });
    expect(named).toBe(control());
    expect(named).toHaveAccessibleDescription(ON);
    expect(container.innerHTML).not.toMatch(/beacon/i);
  });
});

describe("what a click does", () => {
  it("off: writes the setting and uninstalls the beacon at once", () => {
    expect(installBeacon()).toBe(true);
    render(<TelemetryOptOutToggle />);
    expect(window.localStorage.getItem(OPT_OUT_KEY)).toBeNull();

    fireEvent.click(control());
    expect(window.localStorage.getItem(OPT_OUT_KEY)).toBe("1");
    expect(__isInstalledForTests()).toBe(false);
    expect(stateText()).toBe(LOCAL);
    expect(control()).not.toBeChecked();
  });

  it("off, where a script has locked window.fetch and window.onerror since: stops this page and saves the setting", () => {
    render(<TelemetryOptOutToggle />);
    expect(__isInstalledForTests()).toBe(true); // the control did that
    const unlock = (["fetch", "onerror"] as const).map((name) => {
      const own = Object.getOwnPropertyDescriptor(window, name)!;
      Object.defineProperty(window, name, {
        configurable: true,
        writable: false,
        value: window[name],
      });
      return () => Object.defineProperty(window, name, own);
    });

    fireEvent.click(control());
    unlock.forEach((restore) => restore());
    window.onerror = null; // the beacon had to leave its own there
    expect(window.localStorage.getItem(OPT_OUT_KEY)).toBe("1");
    expect(__isInstalledForTests()).toBe(false);
    expect(stateText()).toBe(LOCAL);
  });

  it("on: removes the setting and reports from this page again", () => {
    window.localStorage.setItem(OPT_OUT_KEY, "1");
    expect(installBeacon()).toBe(false);
    render(<TelemetryOptOutToggle />);

    fireEvent.click(control());
    expect(window.localStorage.getItem(OPT_OUT_KEY)).toBeNull();
    expect(__isInstalledForTests()).toBe(true);
    expect(stateText()).toBe(ON);
    expect(control()).toBeChecked();
  });

  it("off, in a browser that refuses storage: stops this page and says it was not saved", () => {
    installBeacon();
    render(<TelemetryOptOutToggle />);
    vi.spyOn(window, "localStorage", "get").mockImplementation(() => {
      throw new DOMException("denied", "SecurityError");
    });

    fireEvent.click(control());
    expect(__isInstalledForTests()).toBe(false);
    expect(control()).not.toBeChecked();
    expect(stateText()).toBe(NOT_SAVED);
    expect(installBeacon()).toBe(false); // as when the root layout mounts again

    fireEvent.click(control());
    expect(__isInstalledForTests()).toBe(true);
    expect(stateText()).toBe(ON);
  });
});

it("when it is what installs the beacon, the page's names are known by then", async () => {
  vi.resetModules(); // a page load of its own: each sends one page_view
  const control = await import("./telemetry-opt-out-toggle");
  const { TelemetryBeaconInit } = await import("./telemetry-beacon-init");
  const beacon = await import("@/lib/telemetry/beacon");
  onTestFinished(() => beacon.uninstallBeacon());
  const network = vi.mocked(window.fetch);

  // The harder order: the control's effects run before the other component's.
  // In the root layout they run after them.
  render(
    <>
      <control.TelemetryOptOutToggle />
      <TelemetryBeaconInit />
    </>
  );
  const sent = network.mock.calls.map(([, init]) =>
    JSON.parse(String(init?.body))
  );
  expect(sent.map((event) => [event.kind, event.route_template])).toEqual([
    ["page_view", "/overview/wiki/:id"],
  ]);
});

describe("the setting changed in another tab", () => {
  it("off: the control follows", () => {
    render(<TelemetryOptOutToggle />);
    window.localStorage.setItem(OPT_OUT_KEY, "1");
    anotherTabWrote(OPT_OUT_KEY);
    expect(stateText()).toBe(LOCAL);
  });

  it.each(["while the control is shown", "before it is shown"])(
    "back on, %s: a page that loaded opted out starts reporting",
    (when) => {
      window.localStorage.setItem(OPT_OUT_KEY, "1");
      expect(installBeacon()).toBe(false);
      const shown = when === "while the control is shown";
      if (shown) render(<TelemetryOptOutToggle />);
      window.localStorage.removeItem(OPT_OUT_KEY);
      anotherTabWrote(OPT_OUT_KEY);
      if (!shown) render(<TelemetryOptOutToggle />);

      expect(stateText()).toBe(ON);
      expect(__isInstalledForTests()).toBe(true);
    }
  );

  it("back on, after the control has gone: nothing here follows", () => {
    window.localStorage.setItem(OPT_OUT_KEY, "1");
    render(<TelemetryOptOutToggle />).unmount();
    window.localStorage.removeItem(OPT_OUT_KEY);
    anotherTabWrote(OPT_OUT_KEY);

    expect(__isInstalledForTests()).toBe(false);
  });

  it("never turns a page back on whose own choice was not saved", () => {
    installBeacon();
    render(<TelemetryOptOutToggle />);
    vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
      throw new DOMException("full", "QuotaExceededError");
    });
    fireEvent.click(control());
    anotherTabWrote("something else");

    expect(__isInstalledForTests()).toBe(false);
    expect(stateText()).toBe(NOT_SAVED);

    fireEvent.click(control()); // the choice is the beacon's memory: undo it
  });
});

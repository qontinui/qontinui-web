/**
 * `/connect-runner` — plan
 * `2026-12-07-residual-defects-found-while-authoring-the-in-house-follow-ups`
 * Phase 4: a pairing link opened while signed out still pairs after sign-in,
 * and every refusal names the next action.
 *
 * Plan
 * `2026-12-29-the-download-pages-carry-a-visitor-to-a-connected-runner`
 * Phase 1: opened without a pairing link, the page says how to connect.
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import ConnectRunnerPage from "./page";

let query = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn() }),
  useSearchParams: () => new URLSearchParams(query),
}));

const STATE = "ab".repeat(32);
const DEVICE_ID = "00000000-0000-0000-0000-deadbeefcafe";
const CANONICAL = "http://127.0.0.1:9876/auth/runner-token-callback";

/** The pairing link's query, with any parameter overridden or dropped. */
function pairingQuery(overrides: Record<string, string | null> = {}): string {
  const params: Record<string, string | null> = {
    state: STATE,
    callback: CANONICAL,
    device_id: DEVICE_ID,
    device_name: "probe",
    ...overrides,
  };
  const q = new URLSearchParams();
  for (const [key, value] of Object.entries(params)) {
    if (value !== null) q.set(key, value);
  }
  return q.toString();
}

function renderWith(overrides: Record<string, string | null> = {}) {
  query = pairingQuery(overrides);
  return render(<ConnectRunnerPage />);
}

afterEach(() => {
  cleanup();
});

describe("ConnectRunnerPage — after the sign-in redirect", () => {
  it("enables Connect for the localhost form and shows the 127.0.0.1 target", () => {
    renderWith({
      callback: "http://localhost:9876/auth/runner-token-callback",
    });

    expect(screen.getByRole("button", { name: "Connect" })).toBeEnabled();
    expect(screen.getByText(CANONICAL)).toBeInTheDocument();
    expect(screen.queryByText(/localhost:9876/)).toBeNull();
  });

  describe("Connect", () => {
    const originalLocation = window.location;
    const fetchMock = vi.fn();

    beforeEach(() => {
      fetchMock.mockReset();
      vi.stubGlobal("fetch", fetchMock);
      Object.defineProperty(window, "location", {
        value: {
          ...originalLocation,
          href: "https://qontinui.io/connect-runner",
        },
        writable: true,
      });
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      Object.defineProperty(window, "location", {
        value: originalLocation,
        writable: true,
      });
    });

    it("sends the browser to the 127.0.0.1 callback when the link carried localhost", async () => {
      fetchMock.mockResolvedValue({
        ok: true,
        status: 200,
        json: async () => ({
          device_id: DEVICE_ID,
          state: STATE,
          collect: true,
        }),
      });
      renderWith({
        callback: "http://localhost:9876/auth/runner-token-callback",
      });

      await userEvent.click(screen.getByRole("button", { name: "Connect" }));

      await waitFor(() =>
        expect(window.location.href).toMatch(/^http:\/\/127\.0\.0\.1:9876\//)
      );
      const target = new URL(window.location.href);
      expect(`${target.origin}${target.pathname}`).toBe(CANONICAL);
      expect(target.searchParams.get("state")).toBe(STATE);
      expect(target.searchParams.get("collect")).toBe("1");
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/v1/devices/pair-confirm",
        expect.objectContaining({ method: "POST" })
      );
    });
  });
});

describe("ConnectRunnerPage — opened without a pairing link", () => {
  it.each([
    ["no parameters", ""],
    ["only an unrelated parameter", "project=p-1"],
  ])(
    "opened without parameters says how to connect a runner (%s)",
    (_label, search) => {
      query = search;
      const { container } = render(<ConnectRunnerPage />);

      expect(
        screen.getByRole("heading", { level: 1, name: "Connect a runner" })
      ).toBeInTheDocument();
      expect(container.textContent).not.toMatch(/missing|invalid/i);
      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();

      const routes = screen.getAllByRole("listitem");
      expect(routes).toHaveLength(2);
      expect(routes[0]).toHaveTextContent(
        /New install.*Open Qontinui Runner and choose “Sign in to Qontinui”/
      );
      expect(routes[1]).toHaveTextContent(
        /Already set up.*Settings → Account and click “Sign in with Qontinui”/
      );

      expect(screen.getByRole("link", { name: "Runners" })).toHaveAttribute(
        "href",
        "/runners"
      );
      expect(
        screen.getByRole("link", { name: "Download the runner" })
      ).toHaveAttribute("href", "/download");
      expect(
        screen.getByRole("button", { name: "Back to Runners" })
      ).toBeInTheDocument();
    }
  );
});

describe("ConnectRunnerPage — refusal states", () => {
  it.each([
    ["state", STATE],
    ["callback", CANONICAL],
    ["device_id", DEVICE_ID],
    ["device_name", "probe"],
    ["runner_name", "probe"],
  ])("a link carrying only %s is a broken pairing link", (name, value) => {
    query = new URLSearchParams({ [name]: value }).toString();
    const { container } = render(<ConnectRunnerPage />);

    expect(
      screen.getByRole("heading", { level: 1, name: "Connect Device" })
    ).toBeInTheDocument();
    expect(screen.getByText(/^Missing .* parameter\.$/)).toBeInTheDocument();
    expect(container.textContent).toContain("“Sign in with Qontinui”");
  });

  const REFUSALS: Array<[string, Record<string, string | null>]> = [
    ["missing state", { state: null }],
    ["invalid state", { state: "not-hex" }],
    ["missing callback", { callback: null }],
    [
      "callback outside the loopback",
      { callback: "http://evil.example:9876/auth/runner-token-callback" },
    ],
    ["missing device_id", { device_id: null }],
    ["missing device_name", { device_name: null }],
  ];

  it.each(REFUSALS)(
    "%s names the next action, not 'nothing to do'",
    (_label, overrides) => {
      const { container } = renderWith(overrides);

      expect(screen.queryByRole("button", { name: "Connect" })).toBeNull();
      expect(
        screen.getByRole("heading", { level: 1, name: "Connect Device" })
      ).toBeInTheDocument();
      expect(container.textContent).not.toMatch(/nothing to do/i);
      expect(container.textContent).not.toMatch(/connect with web login/i);
      expect(container.textContent).toContain(
        "To pair a runner, open its Settings → Account and click “Sign in with Qontinui”."
      );
    }
  );

  it("the callback refusal does not name 127.0.0.1 as the only allowed host", () => {
    renderWith({
      callback: "http://evil.example:9876/auth/runner-token-callback",
    });

    // getByText matches the element's whole text, so this exact string is the
    // assertion: the refusal names the next action and no allowed host.
    expect(
      screen.getByText(
        "This link's callback address is not your runner's. In the runner, open Settings → Account and click “Sign in with Qontinui”."
      )
    ).toBeInTheDocument();
  });
});

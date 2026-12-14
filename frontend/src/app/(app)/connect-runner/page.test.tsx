/**
 * `/connect-runner` — plan
 * `2026-12-07-residual-defects-found-while-authoring-the-in-house-follow-ups`
 * Phase 4: a pairing link opened while signed out still pairs after sign-in,
 * and every refusal names the next action.
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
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
});

describe("ConnectRunnerPage — refusal states", () => {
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
      expect(container.textContent).not.toMatch(/nothing to do/i);
      expect(container.textContent).toContain(
        "To pair a runner, open its Settings and click Connect with web login."
      );
    }
  );

  it("the callback refusal does not name 127.0.0.1 as the only allowed host", () => {
    renderWith({
      callback: "http://evil.example:9876/auth/runner-token-callback",
    });

    const refusal = screen.getByText(
      "This link's callback address is not your runner's. Go back to the runner's Settings and click Connect with web login again."
    );
    expect(refusal.textContent).not.toContain("127.0.0.1");
    expect(refusal.textContent).not.toMatch(/only/i);
  });
});

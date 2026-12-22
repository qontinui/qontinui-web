/**
 * What the OAuth callback page reports as a failed sign-in (plan
 * 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7, test 6). A person who declines at the provider is not a failure.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, vi } from "vitest";

import AuthCallbackPage from "./page";

const captureAuthCallbackFailure = vi.hoisted(() => vi.fn());
vi.mock("@/lib/telemetry/beacon", () => ({ captureAuthCallbackFailure }));

let query = "";
const replace = vi.fn();
vi.mock("next/navigation", () => ({
  useRouter: () => ({ replace }),
  useSearchParams: () => new URLSearchParams(query),
}));

const completeExternalLogin = vi.fn();
vi.mock("@/contexts/auth-context", () => ({
  useAuth: () => ({ completeExternalLogin }),
}));

const exchangeCodeForTokens = vi.hoisted(() => vi.fn());
const isLinkModeState = vi.hoisted(() => vi.fn(() => false));
vi.mock("@/services/auth/cognito-oauth", () => ({
  consumePkceState: vi.fn(),
  exchangeCodeForTokens,
  isLinkModeState,
  verifyStateAndExtractNext: vi.fn(() => null),
}));
vi.mock("@/lib/api/identities", () => ({ linkIdentity: vi.fn() }));

beforeEach(() => {
  vi.clearAllMocks();
  isLinkModeState.mockReturnValue(false);
  vi.spyOn(console, "error").mockImplementation(() => {});
});

describe("auth callback failures", () => {
  it("an error from the identity provider is reported", async () => {
    query = "error=server_error&error_description=upstream+broke";
    render(<AuthCallbackPage />);
    await screen.findByText("Sign-in failed");
    expect(captureAuthCallbackFailure.mock.calls).toEqual([["idp_error"]]);
  });

  it("a person who declined is not", async () => {
    query = "error=access_denied";
    render(<AuthCallbackPage />);
    await screen.findByText("Sign-in failed");
    expect(captureAuthCallbackFailure).not.toHaveBeenCalled();
  });

  it("a failed exchange is reported, when signing in and when linking", async () => {
    query = "code=abc&state=xyz";
    exchangeCodeForTokens.mockRejectedValue(new Error("token endpoint 400"));
    const first = render(<AuthCallbackPage />);
    await screen.findByText("Sign-in failed");
    expect(captureAuthCallbackFailure.mock.calls).toEqual([
      ["exchange_failed"],
    ]);
    first.unmount();

    isLinkModeState.mockReturnValue(true);
    render(<AuthCallbackPage />);
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(captureAuthCallbackFailure).toHaveBeenCalledTimes(2);
    // Before the navigation away, so the event still names this route.
    expect(
      captureAuthCallbackFailure.mock.invocationCallOrder[1]!
    ).toBeLessThan(replace.mock.invocationCallOrder[0]!);
  });

  it("a completed sign-in is not", async () => {
    query = "code=abc&state=xyz";
    exchangeCodeForTokens.mockResolvedValue({ id_token: "t" });
    render(<AuthCallbackPage />);
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(captureAuthCallbackFailure).not.toHaveBeenCalled();
  });
});

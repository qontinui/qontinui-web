/**
 * What the OAuth callback page reports as a failed sign-in (plan
 * 2026-12-07-the-client-telemetry-beacon-reports-to-qontinui-web-not-sentry,
 * Phase 7, test 6). A person who declines at the provider is not a failure.
 */
import { render, screen } from "@testing-library/react";
import { beforeEach, describe, expect, it, onTestFinished, vi } from "vitest";

import { SIGN_IN_UNCHECKED_MESSAGE } from "@/services/auth/user-fetch-error";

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
const verifyStateAndExtractNext = vi.hoisted(() =>
  vi.fn((): string | null => null)
);
const isLinkModeState = vi.hoisted(() => vi.fn(() => false));
const consumePkceState = vi.hoisted(() => vi.fn());
vi.mock("@/services/auth/cognito-oauth", () => ({
  consumePkceState,
  exchangeCodeForTokens,
  isLinkModeState,
  verifyStateAndExtractNext,
}));
vi.mock("@/lib/api/identities", () => ({ linkIdentity: vi.fn() }));
import { linkIdentity } from "@/lib/api/identities";

beforeEach(() => {
  vi.clearAllMocks();
  isLinkModeState.mockReturnValue(false);
  verifyStateAndExtractNext.mockReturnValue(null);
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

  it("a failure that the beacon cannot report still shows the person why", async () => {
    // The real beacon, in a browser where no report can be built.
    const beacon = await vi.importActual<
      typeof import("@/lib/telemetry/beacon")
    >("@/lib/telemetry/beacon");
    vi.stubEnv("NEXT_PUBLIC_TELEMETRY_BEACON_ENABLED", "1");
    vi.stubEnv(
      "NEXT_PUBLIC_TELEMETRY_INGEST_URL",
      "https://abc123def456@o4509.ingest.de.sentry.io/1234567"
    );
    const uuid = vi.spyOn(crypto, "randomUUID").mockImplementation(() => {
      throw new Error("no random numbers");
    });
    onTestFinished(() => {
      uuid.mockRestore();
      beacon.uninstallBeacon();
      captureAuthCallbackFailure.mockReset();
      vi.unstubAllEnvs();
    });
    expect(beacon.installBeacon()).toBe(true);
    captureAuthCallbackFailure.mockImplementation(
      beacon.captureAuthCallbackFailure
    );

    query = "code=abc&state=xyz";
    exchangeCodeForTokens.mockRejectedValue(new Error("token endpoint 400"));
    render(<AuthCallbackPage />);
    await screen.findByText("token endpoint 400");
    expect(uuid).toHaveBeenCalled(); // the report was tried
    expect(consumePkceState).toHaveBeenCalled();
  });

  it("an unchecked sign-in is not called failed, and keeps its destination", async () => {
    query = "code=abc&state=xyz";
    verifyStateAndExtractNext.mockReturnValue("/co-pilot?tab=runs");
    exchangeCodeForTokens.mockResolvedValue({ id_token: "t", expires_in: 60 });
    completeExternalLogin.mockRejectedValueOnce(
      new Error(SIGN_IN_UNCHECKED_MESSAGE)
    );
    render(<AuthCallbackPage />);
    await screen.findByText("Sign-in not checked");
    expect(
      screen.getByRole("link", { name: "Back to sign in" }).getAttribute("href")
    ).toBe("/login?next=%2Fco-pilot%3Ftab%3Druns");
  });

  it("a completed sign-in is not", async () => {
    query = "code=abc&state=xyz";
    exchangeCodeForTokens.mockResolvedValue({ id_token: "t" });
    render(<AuthCallbackPage />);
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(captureAuthCallbackFailure).not.toHaveBeenCalled();
  });

  it("a link that met a 503 asks for a retry instead of showing the answer body", async () => {
    query = "code=abc&state=xyz";
    isLinkModeState.mockReturnValue(true);
    exchangeCodeForTokens.mockResolvedValue({ id_token: "t" });
    vi.mocked(linkIdentity).mockRejectedValueOnce(
      new Error('POST /api/v1/auth/identities/link failed: 503 - {"x":1}')
    );
    render(<AuthCallbackPage />);
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls[0]![0]).toBe(
      `/settings/account?connect=error&reason=${encodeURIComponent(
        "We could not check the account right now. Try again in a few seconds."
      )}`
    );
  });

  it("a refused link shows the answer's message, not the answer", async () => {
    query = "code=abc&state=xyz";
    isLinkModeState.mockReturnValue(true);
    exchangeCodeForTokens.mockResolvedValue({ id_token: "t" });
    vi.mocked(linkIdentity).mockRejectedValueOnce(
      new Error(
        'POST /api/v1/auth/identities/link failed: 502 - {"message":"Could not link the identity."}'
      )
    );
    render(<AuthCallbackPage />);
    await vi.waitFor(() => expect(replace).toHaveBeenCalled());
    expect(replace.mock.calls[0]![0]).toBe(
      `/settings/account?connect=error&reason=${encodeURIComponent(
        "Could not link the identity."
      )}`
    );
  });
});

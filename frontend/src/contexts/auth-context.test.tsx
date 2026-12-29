/**
 * Regression tests for the AuthProvider boot-time user-hydration resilience.
 *
 * BUG (style-gate co-pilot CAPTURE-UNAVAILABLE flake): `checkAuth` awaited a
 * SINGLE bare `getCurrentUser()` fetch with no timeout before flipping
 * `loading` to false. When `/users/me` stalled (a cold Next dev-server route
 * compile racing the first authenticated navigation, or a slow/hung backend in
 * prod), the whole app stayed pinned behind the `(app)` layout's full-screen
 * "Loading..." `AuthLoadingShell` indefinitely — the co-pilot route (first in
 * the style-gate manifest, so it paid the cold compile) never rendered and its
 * snapshot capture timed out.
 *
 * FIX: the bootstrap user-fetch is bounded — each attempt has a timeout and a
 * timed-out/transient attempt is RETRIED (a valid cookie session is still
 * valid; a timeout is "no answer yet", not "unauthenticated"). A 401/403 is
 * authoritative and NOT retried. After the retry budget we give up so `loading`
 * still resolves rather than hanging forever.
 *
 * These tests should FAIL against the pre-fix single-shot await (a first-call
 * rejection would have logged the user out / never recovered) and PASS after.
 */

import { StrictMode, useState } from "react";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  act,
  fireEvent,
  render,
  screen,
  waitFor,
} from "@testing-library/react";

import { installBeacon, uninstallBeacon } from "@/lib/telemetry/beacon";
import {
  SIGN_IN_REFUSED_MESSAGE,
  SIGN_IN_UNCHECKED_MESSAGE,
  UserFetchError,
} from "@/services/auth/user-fetch-error";

import { AuthProvider, useAuth } from "./auth-context";

// --- Mocks: keep the AuthProvider's collaborators inert/controllable. --------
const getCurrentUser = vi.fn();
const isAuthenticated = vi.fn();
const isAccessTokenExpired = vi.fn();
const isRefreshDue = vi.fn(() => false);
const refreshWithOutcome = vi.fn();
const logout = vi.fn();
const setAuthenticated = vi.fn();
const purgeStaleSession = vi.fn();
const clearTokens = vi.fn();
const startProactiveRefresh = vi.fn();
const stopProactiveRefresh = vi.fn();

vi.mock("@/services/service-factory", () => ({
  authService: {
    getCurrentUser: (...a: unknown[]) => getCurrentUser(...a),
    isAuthenticated: () => isAuthenticated(),
    isAccessTokenExpired: () => isAccessTokenExpired(),
    isRefreshDue: () => isRefreshDue(),
    refreshWithOutcome: () => refreshWithOutcome(),
    logout: (...a: unknown[]) => logout(...a),
    setAuthenticated: () => setAuthenticated(),
    startProactiveRefresh: () => startProactiveRefresh(),
    stopProactiveRefresh: () => stopProactiveRefresh(),
    tokenManager: {
      purgeStaleSession: () => purgeStaleSession(),
      setTokens: vi.fn(),
      clearTokens: () => clearTokens(),
    },
  },
}));

vi.mock("@/stores/page-state", () => ({
  pageStateDB: { clearUserData: vi.fn() },
}));

vi.mock("@/hooks/use-extraction-config", () => ({
  clearExtractionConfig: vi.fn(),
}));

interface Settle {
  resolve: (user: unknown) => void;
  reject: (error: Error) => void;
}

function Probe() {
  const {
    user,
    loading,
    signInUnchecked,
    retrySignInCheck,
    completeExternalLogin,
  } = useAuth();
  const [signInError, setSignInError] = useState("");
  return (
    <div>
      <span data-testid="unchecked">{String(signInUnchecked)}</span>
      <span data-testid="sign-in-error">{signInError}</span>
      <button onClick={() => void retrySignInCheck()}>retry</button>
      <button
        onClick={() =>
          completeExternalLogin({ access_token: "t", expires_in: 60 }).catch(
            (e: Error) => setSignInError(e.message)
          )
        }
      >
        sign in
      </button>
      <span data-testid="loading">{String(loading)}</span>
      <span data-testid="user">{user ? user.username : "none"}</span>
    </div>
  );
}

const fakeUser = { id: "u1", username: "ci-bot" };

/** An AbortError-shaped rejection, what `AbortSignal.timeout`/abort produces. */
function abortError(): Error {
  const e = new Error("The operation was aborted.");
  e.name = "AbortError";
  return e;
}

describe("AuthProvider boot-time hydration resilience", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeStaleSession.mockReturnValue(false);
    isAuthenticated.mockReturnValue(true);
    isAccessTokenExpired.mockReturnValue(false);
    isRefreshDue.mockReturnValue(false);
    logout.mockResolvedValue(undefined);
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("recovers the user when the FIRST /users/me attempt stalls, then succeeds (no infinite Loading)", async () => {
    // First attempt rejects (timeout/abort); second resolves the real user.
    getCurrentUser
      .mockRejectedValueOnce(abortError())
      .mockResolvedValueOnce(fakeUser);

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    // The gate must resolve: loading clears AND the user is hydrated via retry.
    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });
    expect(screen.getByTestId("user").textContent).toBe("ci-bot");
    // It retried rather than giving up on the first stall.
    expect(getCurrentUser).toHaveBeenCalledTimes(2);
    // A stall is NOT a logout — the valid session must be preserved.
    expect(logout).not.toHaveBeenCalled();
  });

  it("refreshes at boot inside the clock-skew window, where isAccessTokenExpired() still says false", async () => {
    // The bearer is past `exp` but inside TokenValidator's 5-minute skew grace,
    // so isAccessTokenExpired() reports false while the backend already rejects
    // the token. Booting without a refresh here 401'd /users/me and signed the
    // user out — so isRefreshDue() must drive the refresh too.
    isAccessTokenExpired.mockReturnValue(false);
    isRefreshDue.mockReturnValue(true);
    refreshWithOutcome.mockResolvedValue("refreshed");
    getCurrentUser.mockResolvedValue(fakeUser);

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });
    expect(refreshWithOutcome).toHaveBeenCalledTimes(1);
    expect(screen.getByTestId("user").textContent).toBe("ci-bot");
    expect(logout).not.toHaveBeenCalled();
  });

  it("does NOT retry on an authoritative 401 (unauthenticated is final)", async () => {
    getCurrentUser.mockRejectedValue(new UserFetchError(401, ""));

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });
    expect(screen.getByTestId("user").textContent).toBe("none");
    // 401 is authoritative — exactly one attempt, no retry storm.
    expect(getCurrentUser).toHaveBeenCalledTimes(1);
    expect(logout).toHaveBeenCalledWith(false);
  });

  it.each([
    ["the backend still accepts the bearer", null, "ci-bot", "false"],
    ["the bearer is spent", new UserFetchError(401, ""), "none", "true"],
  ])(
    "keeps the tokens when Cognito could not be asked for new ones and %s",
    async (_case, refusal, shownUser, unchecked) => {
      isRefreshDue.mockReturnValue(true);
      refreshWithOutcome.mockResolvedValue("transient");
      if (refusal) getCurrentUser.mockRejectedValue(refusal);
      else getCurrentUser.mockResolvedValue(fakeUser);

      render(
        <AuthProvider>
          <Probe />
        </AuthProvider>
      );

      await waitFor(() => {
        expect(screen.getByTestId("loading").textContent).toBe("false");
      });
      expect(screen.getByTestId("user").textContent).toBe(shownUser);
      expect(screen.getByTestId("unchecked").textContent).toBe(unchecked);
      expect(logout).not.toHaveBeenCalled();
    }
  );

  it("signs out when Cognito refused the refresh token", async () => {
    isRefreshDue.mockReturnValue(true);
    refreshWithOutcome.mockResolvedValue("expired");

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });
    expect(logout).toHaveBeenCalledWith(false);
    expect(getCurrentUser).not.toHaveBeenCalled();
    expect(screen.getByTestId("unchecked").textContent).toBe("false");
  });

  it("gives up at once when Retry-After would outlast the boot window, and a retry signs in", async () => {
    getCurrentUser.mockRejectedValue(new UserFetchError(503, "", 30_001));

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("unchecked").textContent).toBe("true");
    });
    expect(getCurrentUser).toHaveBeenCalledTimes(1);

    getCurrentUser.mockResolvedValue(fakeUser);
    fireEvent.click(screen.getByText("retry"));
    await waitFor(() => {
      expect(screen.getByTestId("user").textContent).toBe("ci-bot");
    });
    expect(screen.getByTestId("unchecked").textContent).toBe("false");
  });

  it("waits out a 503 after the hosted sign-in", async () => {
    isAuthenticated.mockReturnValue(false);
    getCurrentUser.mockRejectedValue(new UserFetchError(401, ""));
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    vi.useFakeTimers();
    getCurrentUser
      .mockReset()
      .mockRejectedValueOnce(new UserFetchError(503, "", 10_000))
      .mockResolvedValue(fakeUser);
    fireEvent.click(screen.getByText("sign in"));
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(screen.getByTestId("user").textContent).toBe("ci-bot");
  });

  it("says a hosted sign-in was not checked, never the raw answer", async () => {
    isAuthenticated.mockReturnValue(false);
    getCurrentUser.mockRejectedValue(new UserFetchError(503, '{"raw":1}'));
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });
    // A visitor with no tokens has no sign-in to check.
    expect(screen.getByTestId("unchecked").textContent).toBe("false");

    fireEvent.click(screen.getByText("sign in"));
    await waitFor(() => {
      expect(screen.getByTestId("sign-in-error").textContent).toBe(
        SIGN_IN_UNCHECKED_MESSAGE
      );
    });
    expect(screen.getByTestId("unchecked").textContent).toBe("true");
    expect(logout).not.toHaveBeenCalled();
  });

  it("signs out and says so when the backend refuses the hosted sign-in", async () => {
    isAuthenticated.mockReturnValue(false);
    getCurrentUser.mockRejectedValue(new UserFetchError(401, '{"raw":1}'));
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    fireEvent.click(screen.getByText("sign in"));
    await waitFor(() => {
      expect(screen.getByTestId("sign-in-error").textContent).toBe(
        SIGN_IN_REFUSED_MESSAGE
      );
    });
    expect(logout).toHaveBeenCalledWith(false);
  });

  it.each([
    ["refused", (settle: Settle) => settle.reject(new UserFetchError(401, ""))],
    [
      "accepted",
      (settle: Settle) => settle.resolve({ ...fakeUser, username: "old" }),
    ],
  ])(
    "drops a check of the old tokens that is %s after a new sign-in",
    async (_answer, answer) => {
      let settle!: Settle;
      getCurrentUser
        .mockImplementationOnce(
          () =>
            new Promise((resolve, reject) => {
              settle = { resolve, reject };
            })
        )
        .mockResolvedValue(fakeUser);
      render(
        <AuthProvider>
          <Probe />
        </AuthProvider>
      );
      fireEvent.click(screen.getByText("sign in"));
      await waitFor(() => {
        expect(screen.getByTestId("user").textContent).toBe("ci-bot");
      });

      answer(settle);
      await waitFor(() => {
        expect(screen.getByTestId("loading").textContent).toBe("false");
      });
      expect(screen.getByTestId("user").textContent).toBe("ci-bot");
      expect(logout).not.toHaveBeenCalled();
    }
  );

  it.each([
    [401, "false"],
    [503, "true"],
  ])(
    "shows nobody signed in when a new hosted sign-in answers %i over an old session",
    async (status, unchecked) => {
      getCurrentUser.mockResolvedValue(fakeUser);
      render(
        <AuthProvider>
          <Probe />
        </AuthProvider>
      );
      await waitFor(() => {
        expect(screen.getByTestId("user").textContent).toBe("ci-bot");
      });

      getCurrentUser.mockRejectedValue(new UserFetchError(status, ""));
      fireEvent.click(screen.getByText("sign in"));
      await waitFor(() => {
        expect(screen.getByTestId("sign-in-error").textContent).not.toBe("");
      });
      expect(screen.getByTestId("user").textContent).toBe("none");
      expect(screen.getByTestId("unchecked").textContent).toBe(unchecked);
      // A sign-in may bring no refresh token; the old one must not stay.
      expect(clearTokens).toHaveBeenCalledTimes(1);
    }
  );

  it("stops asking once it is unmounted", async () => {
    vi.useFakeTimers();
    getCurrentUser.mockRejectedValue(new UserFetchError(503, "", 10_000));
    const view = render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await act(() => vi.advanceTimersByTimeAsync(1));
    view.unmount();
    await vi.advanceTimersByTimeAsync(60_000);
    expect(getCurrentUser).toHaveBeenCalledTimes(1);
  });

  it("restores a cookie session under StrictMode's double mount", async () => {
    isAuthenticated.mockReturnValue(false);
    getCurrentUser.mockResolvedValue(fakeUser);
    render(
      <StrictMode>
        <AuthProvider>
          <Probe />
        </AuthProvider>
      </StrictMode>
    );
    await waitFor(() => {
      expect(screen.getByTestId("user").textContent).toBe("ci-bot");
    });
    expect(screen.getByTestId("loading").textContent).toBe("false");
  });

  it("keeps the tokens when every attempt answers 503, and waits out each Retry-After", async () => {
    vi.useFakeTimers();
    // The body quotes a 401: only the status may decide.
    getCurrentUser.mockRejectedValue(
      new UserFetchError(503, "upstream said 401", 10_000)
    );

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await act(() => vi.advanceTimersByTimeAsync(9_999));
    expect(getCurrentUser).toHaveBeenCalledTimes(1);
    await act(() => vi.advanceTimersByTimeAsync(1));
    expect(getCurrentUser).toHaveBeenCalledTimes(2);
    await act(() => vi.advanceTimersByTimeAsync(10_000));
    expect(getCurrentUser).toHaveBeenCalledTimes(3);

    // No wait follows the last attempt.
    expect(screen.getByTestId("loading").textContent).toBe("false");
    expect(screen.getByTestId("user").textContent).toBe("none");
    expect(logout).not.toHaveBeenCalled();
  });

  it("resolves loading=false (never hangs) even if every attempt stalls", async () => {
    getCurrentUser.mockRejectedValue(abortError());

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(
      () => {
        expect(screen.getByTestId("loading").textContent).toBe("false");
      },
      { timeout: 5_000 }
    );
    expect(screen.getByTestId("user").textContent).toBe("none");
    // Exhausted the retry budget rather than awaiting one stalled call forever.
    expect(getCurrentUser).toHaveBeenCalledTimes(3);
    // The tokens were never checked, so they are not thrown away.
    expect(logout).not.toHaveBeenCalled();
  });
});

/**
 * The bootstrap /users/me timeout is an incident the telemetry beacon must
 * report (plan 2026-11-23-an-exec-mode-pass-draws-an-unattributed-load-time-429,
 * Phase 5). The beacon drops caller/navigation aborts, so the timeout has to
 * abort with a typed TimeoutError reason or it is silently dropped.
 */
describe("AuthProvider bootstrap timeout reaches the telemetry beacon", () => {
  const DSN = "https://abc123def456@o4509.ingest.de.sentry.io/1234567";
  const INGEST_HOST = "https://o4509.ingest.de.sentry.io";

  beforeEach(() => {
    vi.clearAllMocks();
    uninstallBeacon();
    purgeStaleSession.mockReturnValue(false);
    isAuthenticated.mockReturnValue(true);
    isAccessTokenExpired.mockReturnValue(false);
    isRefreshDue.mockReturnValue(false);
    logout.mockResolvedValue(undefined);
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
  });

  afterEach(() => {
    uninstallBeacon();
    vi.unstubAllEnvs();
    vi.useRealTimers();
  });

  it("the bootstrap /users/me timeout is reported by the beacon", async () => {
    const ingest: string[] = [];
    Object.defineProperty(window, "fetch", {
      configurable: true,
      writable: true,
      value: vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
        if (String(input).startsWith(INGEST_HOST)) {
          ingest.push(String(init?.body ?? ""));
          return Promise.resolve(new Response(null, { status: 200 }));
        }
        // A stalled /users/me: rejects only when aborted, with the reason.
        return new Promise<Response>((_resolve, reject) => {
          const signal = init?.signal;
          signal?.addEventListener("abort", () => reject(signal.reason));
        });
      }),
    });
    expect(installBeacon()).toBe(true);
    // The real auth service sends /users/me through the (wrapped) fetch with
    // the bootstrap's signal; the first attempt stalls, the second succeeds.
    getCurrentUser
      .mockImplementationOnce(async (signal: AbortSignal) => {
        await window.fetch("https://api.qontinui.example/api/v1/users/me", {
          signal,
        });
        return fakeUser;
      })
      .mockResolvedValueOnce(fakeUser);

    vi.useFakeTimers();
    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await vi.advanceTimersByTimeAsync(10_000);
    await vi.advanceTimersByTimeAsync(100);

    expect(ingest).toHaveLength(1);
    expect(ingest[0]).toContain("TimeoutError");
  });
});

/**
 * The proactive-refresh arm/disarm contract.
 *
 * `AuthProvider` is the ONLY thing that arms `TokenRefreshService`'s pre-expiry
 * timer, so if the effect stopped calling it the silent refresh would simply
 * never happen and every user would be back to a hard logout at `exp` — with
 * nothing else in the suite noticing. Previously these spies were wired up but
 * never asserted.
 */
describe("AuthProvider proactive-refresh arming", () => {
  beforeEach(() => {
    vi.clearAllMocks();
    purgeStaleSession.mockReturnValue(false);
    isAuthenticated.mockReturnValue(true);
    isAccessTokenExpired.mockReturnValue(false);
    isRefreshDue.mockReturnValue(false);
    logout.mockResolvedValue(undefined);
  });

  it("arms the proactive refresh once a user is signed in, and disarms on unmount", async () => {
    getCurrentUser.mockResolvedValue(fakeUser);

    const { unmount } = render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("user").textContent).toBe("ci-bot");
    });
    await waitFor(() => {
      expect(startProactiveRefresh).toHaveBeenCalledTimes(1);
    });
    expect(stopProactiveRefresh).not.toHaveBeenCalled();

    unmount();
    expect(stopProactiveRefresh).toHaveBeenCalledTimes(1);
  });

  it("never arms the proactive refresh while signed out", async () => {
    // Anonymous visitor: no marker, and the cookie-restore probe 401s.
    isAuthenticated.mockReturnValue(false);
    getCurrentUser.mockRejectedValue(new UserFetchError(401, ""));

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );

    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });
    expect(screen.getByTestId("user").textContent).toBe("none");
    expect(startProactiveRefresh).not.toHaveBeenCalled();
  });

  it("disarms the proactive refresh when the session expires", async () => {
    getCurrentUser.mockResolvedValue(fakeUser);

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => {
      expect(startProactiveRefresh).toHaveBeenCalledTimes(1);
    });

    // `session-expired` drops the user, which tears the arming effect down —
    // no timer must survive to hammer the token endpoint for a dead session.
    window.dispatchEvent(new Event("session-expired"));
    await waitFor(() => {
      expect(stopProactiveRefresh).toHaveBeenCalledTimes(1);
    });
  });
});

/**
 * Regression tests for the /login session-expired redirect loop
 * (prod outage 2026-06-07).
 *
 * BUG: `handleSessionExpired` did `window.location.href = "/login"`
 * unconditionally. An anonymous visitor on /login whose page fired an
 * authed call got a 401 with an absent token, which HttpClient (#491)
 * treats as session expiry → redirect to /login → HARD RELOAD → fresh
 * HttpClient instance whose fire-once guard is reset → fires again.
 * Observed live at ~15 reloads/sec, making sign-in unusable.
 *
 * FIX: when already on /login, drop the local user state but skip the
 * redirect — the login form is already in front of the user.
 */
describe("session-expired redirect guard", () => {
  const originalLocation = window.location;

  beforeEach(() => {
    vi.clearAllMocks();
    purgeStaleSession.mockReturnValue(false);
    isAuthenticated.mockReturnValue(false);
    isAccessTokenExpired.mockReturnValue(true);
    logout.mockResolvedValue(undefined);
    getCurrentUser.mockRejectedValue(new UserFetchError(401, ""));
  });

  afterEach(() => {
    Object.defineProperty(window, "location", {
      value: originalLocation,
      writable: true,
    });
  });

  function stubLocation(pathname: string) {
    Object.defineProperty(window, "location", {
      value: {
        ...originalLocation,
        pathname,
        href: `https://qontinui.io${pathname}`,
      },
      writable: true,
    });
  }

  it("does NOT redirect (reload-loop) when session-expired fires on /login", async () => {
    stubLocation("/login");

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    window.dispatchEvent(new Event("session-expired"));

    // No navigation: href untouched → no reload → no loop.
    expect(window.location.href).toBe("https://qontinui.io/login");
  });

  it("does NOT redirect when session-expired fires on /auth/callback (would abort the in-flight PKCE token exchange)", async () => {
    stubLocation("/auth/callback");

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    window.dispatchEvent(new Event("session-expired"));

    // No navigation: the Cognito code exchange must be allowed to finish.
    expect(window.location.href).toBe("https://qontinui.io/auth/callback");
  });

  it("still redirects to /login when session-expired fires elsewhere", async () => {
    stubLocation("/dashboard");

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    window.dispatchEvent(new Event("session-expired"));

    expect(window.location.href).toBe("/login");
  });

  it("does NOT redirect when session-expired fires on the public marketing root (/) — an anonymous visitor's bootstrap 401 must not bounce them off the landing page", async () => {
    stubLocation("/");

    render(
      <AuthProvider>
        <Probe />
      </AuthProvider>
    );
    await waitFor(() => {
      expect(screen.getByTestId("loading").textContent).toBe("false");
    });

    window.dispatchEvent(new Event("session-expired"));

    // No navigation: the public landing page stays put for anonymous visitors.
    expect(window.location.href).toBe("https://qontinui.io/");
  });
});

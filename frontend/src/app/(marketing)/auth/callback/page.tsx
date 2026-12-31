"use client";

import { Suspense, useEffect, useRef, useState } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import Link from "next/link";
import { Card } from "@/components/ui/card";
import { Button } from "@/components/ui/button";
import { CheckCircle2, XCircle, Loader2 } from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { SIGN_IN_UNCHECKED_MESSAGE } from "@/services/auth/user-fetch-error";
import {
  consumePkceState,
  exchangeCodeForTokens,
  isLinkModeState,
  verifyStateAndExtractNext,
} from "@/services/auth/cognito-oauth";
import { linkIdentity } from "@/lib/api/identities";
import { createLogger } from "@/lib/logger";
import { captureAuthCallbackFailure } from "@/lib/telemetry/beacon";

const logger = createLogger("AuthCallback");

export const dynamic = "force-dynamic";

/**
 * What to tell the person when a link attempt failed. `linkIdentity`'s HTTP
 * error message carries the whole answer body, which they should not be shown:
 * only the body's own `message` is, and a 503 asks for a retry.
 */
function linkFailureReason(error: unknown): string {
  const fallback = "The account could not be connected.";
  if (!(error instanceof Error)) return fallback;
  const answer = / failed: (\d{3}) - ([\s\S]*)$/.exec(error.message);
  if (!answer) return error.message;
  if (answer[1] === "503") {
    return "We could not check the account right now. Try again in a few seconds.";
  }
  try {
    const { message } = JSON.parse(answer[2]!) as { message?: unknown };
    return typeof message === "string" ? message : fallback;
  } catch {
    return fallback;
  }
}

/**
 * Cognito hosted-UI callback. Completes the Authorization Code + PKCE exchange
 * for any federated provider (Google / Microsoft / GitHub — they all land here
 * identically), establishes the session, and redirects to the post-login
 * destination. Provider-agnostic: nothing here branches on the IdP.
 */
function AuthCallbackContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { completeExternalLogin } = useAuth();
  const [status, setStatus] = useState<"exchanging" | "success" | "error">(
    "exchanging"
  );
  const [errorMessage, setErrorMessage] = useState("");
  const [loginHref, setLoginHref] = useState("/login");
  // The OAuth `code` is single-use; React 18 StrictMode double-invokes effects
  // in dev, so guard against a second exchange that would 400.
  const hasRun = useRef(false);

  useEffect(() => {
    if (hasRun.current) return;
    hasRun.current = true;

    const code = searchParams.get("code");
    const returnedState = searchParams.get("state");
    const oauthError = searchParams.get("error");
    const oauthErrorDescription = searchParams.get("error_description");

    const run = async () => {
      // The hosted UI can redirect back with an error (e.g. user cancelled or
      // an IdP-side failure) instead of a code.
      if (oauthError) {
        // `access_denied` is how a provider says that the person declined:
        // their choice, not a failure to report. It can also be the provider's
        // own refusal (RFC 6749 §4.1.2.1), which looks the same from here.
        if (oauthError !== "access_denied") {
          captureAuthCallbackFailure("idp_error");
        }
        setStatus("error");
        setErrorMessage(
          oauthErrorDescription || `Sign-in was not completed (${oauthError}).`
        );
        return;
      }

      if (!code) {
        // No `code` and no `error` — this isn't a real OAuth return but a
        // bare/direct navigation to /auth/callback (e.g. a person typing the
        // URL, or a crawler). Not an error state; quietly send them to /login.
        router.replace("/login");
        return;
      }

      // Link mode vs login mode is decided BEFORE the CSRF check consumes the
      // state, but `verifyStateAndExtractNext` still validates the full state
      // string (marker included) so a tampered marker fails CSRF.
      const linkMode = isLinkModeState(returnedState);

      try {
        // CSRF / replay guard + recover the optional post-login destination.
        const next = verifyStateAndExtractNext(returnedState);
        if (next) setLoginHref(`/login?next=${encodeURIComponent(next)}`);

        const tokens = await exchangeCodeForTokens(code);

        // Single-use PKCE values are done either way — clear them now.
        consumePkceState();

        if (linkMode) {
          // LINK MODE — connecting an ADDITIONAL IdP to the already signed-in
          // canonical account.
          //
          // SECURITY (the load-bearing part of this whole feature): we must
          // NOT establish a session from `tokens.id_token`. Calling
          // `completeExternalLogin` would store the federated token as the
          // session bearer and effectively log the user in AS the federated
          // identity, clobbering their canonical session. Instead we POST the
          // federated id_token to the link endpoint, which is authenticated by
          // the EXISTING canonical bearer (`httpClient` attaches it). The
          // federated token never touches token storage — it only rides in the
          // request body — so the canonical session survives untouched.
          await linkIdentity(tokens.id_token);

          setStatus("success");
          router.replace("/settings/account?connect=success");
          return;
        }

        // LOGIN MODE — establish the session from the federated identity.
        // Send the ID token, NOT the access token, as the bearer. Only the
        // Cognito ID token carries the identity claims (`email`, `name`, `sub`)
        // the backend provisions the user from; the access token has none, so
        // a federated (e.g. Google) sign-in would provision an email-less user
        // and 500 on /users/me. The backend's verifier dual-accepts ID tokens
        // (aud == client_id). See cognito_provision._extract_email.
        await completeExternalLogin({
          access_token: tokens.id_token,
          refresh_token: tokens.refresh_token,
          expires_in: tokens.expires_in,
        });

        setStatus("success");

        // Coord-centric product: default post-login home is the Coord
        // Console (`/admin/coord` → Fleet tab); honor an explicit `next`.
        // `next` is already a resolved same-origin path, or null.
        const dest = next ?? "/admin/coord";
        router.replace(dest);
      } catch (error: unknown) {
        // First, while the page is still on this route.
        captureAuthCallbackFailure("exchange_failed");
        consumePkceState();
        logger.error("Cognito callback failed:", error);

        if (linkMode) {
          // Surface the failure on the settings page (where the connect button
          // lives) rather than the generic sign-in error card. The canonical
          // session is intact — the user is still signed in — so send them back.
          const reason = linkFailureReason(error);
          router.replace(
            `/settings/account?connect=error&reason=${encodeURIComponent(
              reason
            )}`
          );
          return;
        }

        setStatus("error");
        setErrorMessage(
          error instanceof Error
            ? error.message
            : "Sign-in could not be completed. Please try again."
        );
      }
    };

    void run();
    // searchParams / router / completeExternalLogin are stable for the life of
    // this mount; the hasRun guard makes a single execution explicit.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  return (
    <div className="min-h-screen bg-background flex items-center justify-center p-4">
      <div className="w-full max-w-md">
        <Card className="p-8">
          <div className="text-center space-y-6">
            {status === "exchanging" && (
              <>
                <div className="flex justify-center">
                  <Loader2 className="h-16 w-16 text-primary animate-spin" />
                </div>
                <div>
                  <h2 className="text-2xl font-bold mb-2">Signing you in</h2>
                  <p className="text-muted-foreground">
                    Completing sign-in, just a moment...
                  </p>
                </div>
              </>
            )}

            {status === "success" && (
              <>
                <div className="flex justify-center">
                  <div className="rounded-full bg-green-100 dark:bg-green-900/20 p-4">
                    <CheckCircle2 className="h-16 w-16 text-green-600 dark:text-green-400" />
                  </div>
                </div>
                <div>
                  <h2 className="text-2xl font-bold mb-2">Signed in!</h2>
                  <p className="text-muted-foreground">Redirecting...</p>
                </div>
              </>
            )}

            {status === "error" && (
              <>
                <div className="flex justify-center">
                  <div className="rounded-full bg-red-100 dark:bg-red-900/20 p-4">
                    <XCircle className="h-16 w-16 text-red-600 dark:text-red-400" />
                  </div>
                </div>
                <div>
                  <h2 className="text-2xl font-bold mb-2">
                    {errorMessage === SIGN_IN_UNCHECKED_MESSAGE
                      ? "Sign-in not checked"
                      : "Sign-in failed"}
                  </h2>
                  <p className="text-muted-foreground mb-4">{errorMessage}</p>
                </div>
                <Button asChild className="w-full">
                  <Link href={loginHref}>Back to sign in</Link>
                </Button>
              </>
            )}
          </div>
        </Card>
      </div>
    </div>
  );
}

export default function AuthCallbackPage() {
  return (
    <Suspense fallback={null}>
      <AuthCallbackContent />
    </Suspense>
  );
}

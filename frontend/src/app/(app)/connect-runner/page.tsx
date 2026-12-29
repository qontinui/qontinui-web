"use client";

/**
 * One-click device pairing landing page.
 *
 * The runner's browser pairing (`device pair --browser`) opens this URL with:
 *   ?state=<64-hex>              — random per-flow state, echoed back in redirect
 *   &callback=<runner-url>       — http://127.0.0.1:<port>/auth/runner-token-callback
 *   &device_name=<hostname>      — shown to the user for confirmation
 *
 * On "Connect" click we POST to /api/v1/devices/pair-confirm, then redirect the
 * browser to `<callback>?state=<state>&token=<plain>&token_id=<device_id>`. The
 * runner's local callback handler captures the token, persists it, and
 * opens a persistent WebSocket to /api/v1/devices/ws to register with web.
 *
 * Opened with none of those parameters (from the web app's own links), the page
 * is not a broken pairing link: it says how to connect a runner instead. A link
 * that carries some of them, with one missing or wrong, keeps its warning.
 *
 * Collect mode (multi-tenant pairing): when pair-confirm answers
 * `collect: true`, the redirect is
 * `<callback>?state=<state>&token_id=<device_id>&collect=1` with NO token —
 * the runner fetches every tenant's token itself from coord's pair-collect
 * with its verifier, so no tenant credential ever rides a URL.
 *
 * Security:
 *   - Token creation requires an explicit button click; no GET-triggered
 *     side effects.
 *   - `callback` must be the runner's own loopback callback,
 *     `http://127.0.0.1:<port>/auth/runner-token-callback`
 *     (`canonicalRunnerCallback`). The `localhost` spelling is accepted too,
 *     because Next's `NextURL` rewrites the first loopback literal anywhere
 *     in a URL, the query included: a link opened while signed out comes
 *     back from the sign-in redirect with its callback spelled `localhost`.
 *     The page always shows and redirects to `127.0.0.1`. This blocks an
 *     attacker from crafting a link that would redirect the user's browser
 *     (and token!) to an arbitrary URL.
 *   - The `device_name` is displayed prominently and cannot be forged by a
 *     malicious link without the user noticing.
 *   - The callback URL is shown to the user before redirect.
 */

import { useMemo, useState } from "react";
import {
  buildCallbackRedirect,
  canonicalRunnerCallback,
  pairConfirmErrorMessage,
  type PairConfirmResult,
} from "./callback-redirect";
import Link from "next/link";
import { useRouter, useSearchParams } from "next/navigation";
import { Button } from "@/components/ui/button";
import { AlertTriangle, CheckCircle2, Loader2, Server } from "lucide-react";

/** Every parameter a runner's pairing link can carry. */
const PAIRING_PARAMS = [
  "state",
  "callback",
  "device_id",
  "device_name",
  "runner_name",
];

export default function ConnectRunnerPage() {
  const router = useRouter();
  const searchParams = useSearchParams();

  // Any other parameter (`?project=...`) does not make this a pairing link.
  const isPairingLink = PAIRING_PARAMS.some((name) => searchParams?.has(name));

  const state = searchParams?.get("state") ?? "";
  // Defensive: on Windows, `open::that(url)` → ShellExecuteW can
  // double-encode the query string (%3A → %253A). The browser then
  // decodes ONE level (giving us still-encoded "http%3A%2F%2F...").
  // decodeURIComponent is idempotent on an already-decoded string
  // that contains no % sequences, so this is safe in both cases.
  const rawCallback = searchParams?.get("callback") ?? "";
  const callback = (() => {
    try {
      return decodeURIComponent(rawCallback);
    } catch {
      return rawCallback;
    }
  })();
  // The runner appends its machine.json UUID as `device_id` to the
  // redirect URL so the web page can forward it to coord's pair-complete
  // (which requires it to UPSERT the device row).
  const deviceId = searchParams?.get("device_id") ?? "";
  // Phase 6: prefer `device_name`; accept legacy `runner_name` so a Phase
  // 6-frontend talking to a pre-Phase-6 runner build still labels the
  // device correctly during the cutover window.
  const deviceName =
    searchParams?.get("device_name") ?? searchParams?.get("runner_name") ?? "";

  // The runner's own callback, always spelled `127.0.0.1` (null when
  // `callback` is anything else): what the page shows and redirects to.
  const runnerCallback = useMemo(
    () => canonicalRunnerCallback(callback),
    [callback]
  );

  // Validate inputs. The runner's callback-handler re-checks state on its
  // side, but we validate `callback` here to block open-redirect attacks
  // before we ever POST — if it is not the runner's loopback callback, we
  // don't let the user click Connect.
  const validation = useMemo(() => {
    if (!state || state.length < 8 || !/^[0-9a-f]+$/i.test(state)) {
      return {
        ok: false as const,
        error: "Missing or invalid state parameter.",
      };
    }
    if (!callback) {
      return { ok: false as const, error: "Missing callback parameter." };
    }
    if (!runnerCallback) {
      return {
        ok: false as const,
        error:
          "This link's callback address is not your runner's. In the runner, open Settings → Account and click “Sign in with Qontinui”.",
      };
    }
    if (!deviceId || deviceId.trim().length === 0) {
      return {
        ok: false as const,
        error: "Missing device_id parameter.",
      };
    }
    if (!deviceName || deviceName.trim().length === 0) {
      return {
        ok: false as const,
        error: "Missing device_name parameter.",
      };
    }
    return { ok: true as const };
  }, [state, callback, runnerCallback, deviceId, deviceName]);

  const [submitting, setSubmitting] = useState(false);
  const [errorMessage, setErrorMessage] = useState<string | null>(null);
  const [redirecting, setRedirecting] = useState(false);

  const handleConnect = async () => {
    if (!validation.ok || !runnerCallback || submitting) return;
    setErrorMessage(null);
    setSubmitting(true);
    try {
      // POST to pair-confirm: web backend forwards (state, device_id,
      // device_name) to coord's pair-complete endpoint, which mints the
      // device-token JWT and returns {device_id, token, state}.
      const response = await fetch("/api/v1/devices/pair-confirm", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        credentials: "include",
        body: JSON.stringify({
          state,
          device_id: deviceId,
          device_name: deviceName,
        }),
      });
      if (!response.ok) {
        const body = await response.json().catch(() => ({}));
        throw new Error(pairConfirmErrorMessage(body, response.status));
      }
      const result: PairConfirmResult = await response.json();
      const redirectUrl = buildCallbackRedirect(runnerCallback, state, result);
      setRedirecting(true);
      // Full navigation (not router.push) — the target is a localhost HTTP
      // server, not part of the Next.js app.
      window.location.href = redirectUrl.toString();
    } catch (err) {
      const message =
        err instanceof Error ? err.message : "Failed to create device token.";
      setErrorMessage(message);
      setSubmitting(false);
    }
  };

  const handleCancel = () => {
    router.push("/runners");
  };

  return (
    <div className="min-h-screen bg-gradient-to-br from-surface-canvas via-surface-raised to-surface-canvas text-white">
      <main className="max-w-xl mx-auto px-6 py-16">
        <div className="rounded-lg border border-border-subtle bg-surface-raised/80 backdrop-blur-md p-6 shadow-xl">
          <div className="flex items-center gap-3 mb-4">
            <Server className="w-6 h-6 text-brand-primary" aria-hidden />
            <h1 className="text-2xl font-bold">
              {isPairingLink ? "Connect Device" : "Connect a runner"}
            </h1>
          </div>

          {!isPairingLink ? (
            <>
              <p className="text-text-muted mb-3">
                On the computer you want to connect:
              </p>
              <ul className="space-y-3 mb-4">
                <li className="rounded-md border border-border-subtle bg-surface-canvas/60 p-4 text-sm text-text-muted">
                  <strong className="block text-white mb-1">New install</strong>
                  Open Qontinui Runner and choose &ldquo;Sign in to
                  Qontinui&rdquo; when it asks how you will use it.
                </li>
                <li className="rounded-md border border-border-subtle bg-surface-canvas/60 p-4 text-sm text-text-muted">
                  <strong className="block text-white mb-1">
                    Already set up
                  </strong>
                  Open Settings &rarr; Account and click &ldquo;Sign in with
                  Qontinui&rdquo;.
                </li>
              </ul>
              <p className="text-text-muted text-sm mb-4">
                Your browser opens to sign in; in a new install, during setup or
                right after it. The computer then appears under{" "}
                <Link
                  href="/runners"
                  className="text-brand-primary underline underline-offset-4"
                >
                  Runners
                </Link>
                .
              </p>
              <p className="text-text-muted text-sm mb-4">
                Not installed yet?{" "}
                <Link
                  href="/download"
                  className="text-brand-primary underline underline-offset-4"
                >
                  Download the runner
                </Link>
              </p>
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCancel}
                  className="border-border-default"
                >
                  Back to Runners
                </Button>
              </div>
            </>
          ) : validation.ok ? (
            <>
              <p className="text-text-muted mb-4">
                You&apos;re about to authorize{" "}
                <strong className="text-white">{deviceName}</strong> to connect
                to your account.
              </p>
              <div className="rounded-md border border-border-subtle bg-surface-canvas/60 p-4 mb-4 space-y-2 text-sm text-text-muted">
                <p>Once authorized, this device will:</p>
                <ul className="list-disc pl-5 space-y-1">
                  <li>Connect to qontinui-web over a persistent WebSocket</li>
                  <li>
                    Become available to dispatch from the web and mobile apps
                  </li>
                  <li>
                    Stream execution events, terminals, and chat back here
                  </li>
                </ul>
                <p className="pt-2">
                  You can revoke this authorization anytime from{" "}
                  <em>Devices &rarr; Tokens</em>.
                </p>
              </div>

              <div className="rounded-md border border-border-subtle bg-surface-canvas/40 p-3 mb-6 text-xs text-text-muted">
                <div className="font-semibold text-text-default mb-1">
                  Redirect target
                </div>
                <code className="break-all font-mono text-[11px]">
                  {runnerCallback}
                </code>
                <p className="mt-2 text-[11px]">
                  This must be your runner&apos;s own address on this computer
                  (127.0.0.1). If it isn&apos;t, don&apos;t click Connect.
                </p>
              </div>

              {errorMessage ? (
                <div className="flex items-start gap-2 rounded-md border border-red-500/40 bg-red-500/10 p-3 mb-4 text-sm">
                  <AlertTriangle
                    className="w-4 h-4 text-red-400 shrink-0 mt-0.5"
                    aria-hidden
                  />
                  <span className="text-red-200">{errorMessage}</span>
                </div>
              ) : null}

              <div className="flex justify-end gap-2">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCancel}
                  disabled={submitting || redirecting}
                  className="border-border-default"
                >
                  Cancel
                </Button>
                <Button
                  type="button"
                  onClick={handleConnect}
                  disabled={submitting || redirecting}
                  className="bg-brand-primary hover:bg-brand-primary/80 text-black"
                >
                  {redirecting ? (
                    <>
                      <CheckCircle2 className="w-4 h-4 mr-2" />
                      Redirecting&hellip;
                    </>
                  ) : submitting ? (
                    <>
                      <Loader2 className="w-4 h-4 mr-2 animate-spin" />
                      Creating token&hellip;
                    </>
                  ) : (
                    "Connect"
                  )}
                </Button>
              </div>
            </>
          ) : (
            <>
              <div className="flex items-start gap-2 rounded-md border border-amber-500/40 bg-amber-500/10 p-3 mb-4 text-sm">
                <AlertTriangle
                  className="w-4 h-4 text-amber-400 shrink-0 mt-0.5"
                  aria-hidden
                />
                <span className="text-amber-200">{validation.error}</span>
              </div>
              <p className="text-text-muted text-sm mb-4">
                To pair a runner, open its Settings &rarr; Account and click
                &ldquo;Sign in with Qontinui&rdquo;. That signs you in and
                connects the runner.
              </p>
              <div className="flex justify-end">
                <Button
                  type="button"
                  variant="outline"
                  onClick={handleCancel}
                  className="border-border-default"
                >
                  Back to Runners
                </Button>
              </div>
            </>
          )}
        </div>
      </main>
    </div>
  );
}

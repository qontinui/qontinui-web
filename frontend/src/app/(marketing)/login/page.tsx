"use client";

import { Suspense, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { AuthForm } from "@/components/auth-form";
import { Alert, AlertDescription } from "@/components/ui/alert";
import { Button } from "@/components/ui/button";
import { useAuth } from "@/contexts/auth-context";
import { sameOriginNext } from "@/lib/safe-next";
import { SIGN_IN_UNCHECKED_MESSAGE } from "@/services/auth/user-fetch-error";

export const dynamic = "force-dynamic";

/**
 * Standalone `/login` route. Mirrors the auth dialog's behaviour but is
 * navigable, deep-linkable, and the canonical destination for middleware
 * redirects on protected routes.
 */
function LoginPageContent() {
  const router = useRouter();
  const searchParams = useSearchParams();
  const { user, loading, signInUnchecked, retrySignInCheck } = useAuth();

  // Only a destination that stays on this origin is honoured.
  const next = sameOriginNext(searchParams?.get("next"));

  // If already authenticated, skip the form.
  useEffect(() => {
    if (loading) return;
    if (!user) return;
    if (next) {
      router.replace(next);
    } else {
      // Coord-centric product: the Coord Console is the post-login home.
      // (`/admin/coord` redirects to its Fleet tab.) The console is meant to
      // be viewable by any authenticated user; per-control mutations stay
      // coord-RBAC gated server-side.
      router.replace("/admin/coord");
    }
  }, [loading, user, next, router]);

  return (
    <div className="container mx-auto px-4 py-16 flex items-center justify-center">
      <div className="w-full max-w-md space-y-6 rounded-lg border border-border bg-card p-8 shadow-sm">
        <div className="space-y-2 text-center">
          <h1 className="text-2xl font-bold">Sign in to Qontinui</h1>
          <p className="text-sm text-muted-foreground">
            Use the account we opened for you.
          </p>
        </div>

        {signInUnchecked && !user && (
          <Alert variant="warning">
            <AlertDescription className="space-y-3">
              <p>{SIGN_IN_UNCHECKED_MESSAGE}</p>
              <Button
                variant="outline"
                size="sm"
                disabled={loading}
                onClick={() => void retrySignInCheck()}
              >
                {loading ? "Checking..." : "Try again"}
              </Button>
            </AlertDescription>
          </Alert>
        )}

        <AuthForm next={next ?? undefined} />

        {/*
          Qontinui is invite-only during the beta — self-service registration
          is intentionally disabled on the Cognito user pool (the hosted-UI
          `/signup` endpoint errors out). Rather than route new users into that
          dead end, point them at our own sign-up page, where a project proposal
          is what earns the invitation. A plain link, not `next/link`: that page
          must be loaded as a document of its own, so that no analytics script
          comes along from here.
        */}
        <p className="text-center text-sm text-muted-foreground">
          Don&apos;t have an account? Qontinui is currently invite-only.{" "}
          <a
            href="/signup"
            className="text-primary underline-offset-4 hover:underline"
          >
            Send us a project proposal
          </a>
          , and your invitation comes with our reply.
        </p>
      </div>
    </div>
  );
}

/**
 * `useSearchParams()` above needs a Suspense boundary of its own. It used to
 * inherit one from `(marketing)/layout.tsx`, which wrapped every page's
 * children — a boundary that also let React defer the whole document body
 * out-of-order into a hidden staging container. That boundary is gone; this
 * one sits where the hook actually is.
 */
export default function LoginPage() {
  return (
    <Suspense fallback={null}>
      <LoginPageContent />
    </Suspense>
  );
}

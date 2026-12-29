"use client";

import { useEffect } from "react";
import { useRouter } from "next/navigation";

import { useAuth } from "@/contexts/auth-context";

/** Where an authenticated visitor to `/` is sent. */
export const SIGNED_IN_HOME = "/admin/coord";

/**
 * `/` stays the public landing for anonymous visitors, but an authenticated user who lands on `/`
 * is forwarded to the authenticated home. That home is the Coord Console (`/admin/coord` → Fleet
 * tab) — the same destination `/login` and `/auth/callback` use, so a returning user with a live
 * session sees the coordination dashboard rather than a different surface depending on how they
 * arrived. The co-pilot surface stays available at `/prompt-home` via the sidebar.
 *
 * Moved unchanged from the old landing's `use-landing-page.ts`; the root layout's AuthProvider
 * supplies `useAuth`.
 */
export function SignedInRedirect() {
  const { user } = useAuth();
  const router = useRouter();

  useEffect(() => {
    if (user) {
      router.replace(SIGNED_IN_HOME);
    }
  }, [user, router]);

  return null;
}

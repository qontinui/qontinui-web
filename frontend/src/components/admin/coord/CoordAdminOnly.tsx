"use client";

/**
 * Coord mutation-control gate.
 *
 * Non-administrator tenant members (the "Developer" tier) may VIEW the
 * AI-Dev coordination pages but must NOT see/use mutation controls. Wrap any
 * mutating control (kill-switch, rollout promote, plan transition, gate
 * approve/reject, tenant-config writes) in {@link CoordAdminOnly} so it only
 * renders for administrators of the project on screen
 * ({@link useActiveTenantCoordAdmin}).
 *
 * The backend ALSO enforces admin (403 on the mutating endpoints), so this is
 * a UX layer — it keeps the surface honest by not showing controls a Developer
 * can't use.
 *
 * Usage:
 *   <CoordAdminOnly>
 *     <Button onClick={fire}>Fire kill switch</Button>
 *   </CoordAdminOnly>
 *
 * Optionally render a muted "Administrator only" note in place of the hidden
 * control via `fallback` (e.g. so a Developer understands why an action area
 * is empty):
 *   <CoordAdminOnly fallback={<ReadOnlyNotice />}> … </CoordAdminOnly>
 */

import React from "react";
import { Lock } from "lucide-react";
import { useAuth } from "@/contexts/auth-context";
import { useOptionalTenant } from "@/contexts/tenant-context";
import { isActiveTenantCoordAdmin } from "@/lib/coord-admin";

/**
 * Whether the viewer may change the project on screen: the question the backend's
 * admin gate asks. Null while the viewer or their projects are still being read:
 * show no control then, and do not say that they are no administrator.
 *
 * `useAuth().isCoordAdmin` is no answer to it. Everybody administers their own
 * personal project, so it is true in projects where they are only a member; it
 * counts here only where the projects cannot be read.
 */
export function useActiveTenantCoordAdmin(): boolean | null {
  const { user, isCoordAdmin, loading } = useAuth();
  const projects = useOptionalTenant();
  if (loading) return null;
  if (!projects) return isCoordAdmin;
  if (projects.loading && projects.tenants.length === 0) return null;
  return isActiveTenantCoordAdmin({ user, ...projects });
}

export function CoordAdminOnly({
  children,
  fallback = null,
}: {
  children: React.ReactNode;
  fallback?: React.ReactNode;
}) {
  const mayChange = useActiveTenantCoordAdmin();
  if (mayChange === null) return null;
  return <>{mayChange ? children : fallback}</>;
}

/**
 * Small muted inline note explaining a control is admin-gated. Use as the
 * `fallback` of {@link CoordAdminOnly} where a visible "why is this empty?"
 * cue helps the Developer-tier viewer.
 */
export function ReadOnlyNotice({
  label = "Administrator only",
}: {
  label?: string;
}) {
  return (
    <p
      className="text-xs text-muted-foreground flex items-center gap-1"
      data-testid="coord-admin-only-notice"
    >
      <Lock className="h-3 w-3" />
      {label}
    </p>
  );
}

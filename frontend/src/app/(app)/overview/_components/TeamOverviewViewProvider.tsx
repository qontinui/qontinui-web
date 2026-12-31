"use client";

/**
 * The console's overview: shown to the team, mounted at `/overview`, about the
 * project chosen in the sidebar's selector (`contexts/tenant-context.tsx`).
 * Its requests carry no pin, so `httpClient` sends the selection as it stands
 * when each one goes out.
 */

import { useMemo, type ReactNode } from "react";
import {
  OverviewViewProvider,
  teamOverviewView,
} from "@/components/overview/view-context";
import { useAuth } from "@/contexts/auth-context";
import { useTenant } from "@/contexts/tenant-context";

export function TeamOverviewViewProvider({
  children,
}: {
  children: ReactNode;
}) {
  const { user } = useAuth();
  const viewerId = user?.id != null ? String(user.id) : null;
  const tenant = useTenant();
  const view = useMemo(
    () => teamOverviewView(tenant, viewerId),
    [tenant, viewerId]
  );
  return <OverviewViewProvider view={view}>{children}</OverviewViewProvider>;
}

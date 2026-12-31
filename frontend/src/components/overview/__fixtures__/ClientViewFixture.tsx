/**
 * A customer's view of one project, for tests: what the workspace's own
 * provider supplies, with the project named by the address and pinned on every
 * request (plan `2026-12-09-business-customers-web-views` Phase C10).
 */

import type { ReactNode } from "react";
import {
  CLIENT_FRAME_CLASS,
  OverviewViewProvider,
  type OverviewView,
} from "../view-context";

/** Where a customer's workspace mounts the overview of `tenant`. */
export function clientBasePath(tenant: string): string {
  return `/workspace/${tenant}/overview`;
}

/** The view for `tenant`; null is the mistake the pages must refuse. */
export function clientView(
  tenant: string | null,
  overrides: Partial<OverviewView> = {}
): OverviewView {
  return {
    audience: "client",
    basePath: clientBasePath(tenant ?? "unknown"),
    pin: tenant === null ? null : { tenant },
    projectId: tenant,
    projectName: `Project ${tenant}`,
    loading: false,
    hold: false,
    loadError: null,
    hiddenSections: [],
    viewerId: "customer-1",
    canAct: true,
    frameClassName: CLIENT_FRAME_CLASS,
    ...overrides,
  };
}

export function ClientViewFixture({
  tenant,
  overrides,
  children,
}: {
  tenant: string | null;
  overrides?: Partial<OverviewView>;
  children: ReactNode;
}) {
  return (
    <OverviewViewProvider view={clientView(tenant, overrides)}>
      {children}
    </OverviewViewProvider>
  );
}
